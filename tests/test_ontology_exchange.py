import pytest
from amemo import crystals, db, sync_docs
from amemo.ontology import exchange, registry
from test_crystal_ontology import install, local_request


def test_old_peer_and_different_digest():
    assert exchange.transfer("a", None, False) == "blocked"
    assert exchange.transfer("a", "b", False) == "verify_snapshot"
    assert exchange.transfer("a", "a", False) == "ready"


def test_package_is_closed_and_damaged_bytes_roll_back(pg, pg2):
    db.prepare(pg)
    db.prepare(pg2)
    home = crystals.main_id(pg)
    state = install(pg, home, local_request())
    with pytest.raises(sync_docs.SyncError):
        exchange.require_match(pg, home, None)
    with pytest.raises(sync_docs.SyncError):
        exchange.require_match(pg, home, {"digest": state["digest"], "generation": state["generation"] - 1})
    pkg = exchange.package(pg, home)
    assert set(pkg["artifacts"]) == {state["digest"]}
    with pytest.raises(ValueError), pg2.transaction():
        exchange.verify_package(pg2, {**pkg, "artifacts": {state["digest"]: pkg["artifacts"][state["digest"]] + " "}})
    assert registry.cached(pg2, state["digest"]) is None
    with pg2.transaction():
        exchange.verify_package(pg2, pkg)
    assert registry.cached(pg2, state["digest"]) == registry.cached(pg, state["digest"])


def test_full_copy_preserves_original_revision_and_schema_offline(pg, pg2, store, tmp_path, monkeypatch):
    from amemo import bundle, records
    from amemo.ontology import artifact, portable
    from ontology_support import activate_library

    db.prepare(pg)
    db.prepare(pg2)
    home, dest = crystals.main_id(pg), crystals.main_id(pg2)
    source = install(pg, home, local_request(False))
    body = {
        "kind": "trial",
        "label": {"ru": "Опыт"},
        "summary_plain": {"ru": "Описание опыта."},
        "body": {"ru": "Текст опыта."},
        "basis": "author",
    }
    first = records.commit(pg, [records.Item("atom", body)], agent="person:author").revisions[0]
    from amemo.ontology.lock import encode, make_lock

    doc = registry.document(pg, source["digest"])
    doc["version"] = "1.1.0"
    raw = encode(doc)
    pin = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
    source2 = install(pg, home, {"lock": encode(pin).decode(), "artifact": raw.decode()})
    assert source2["generation"] > source["generation"]
    records.commit(
        pg, [records.Item("atom", {**body, "tags": ["new"]}, record_id=first.record_id)], agent="person:editor"
    )
    output = tmp_path / "copy"
    manifest = bundle.export(
        pg,
        store=store,
        folder=output,
        selection=bundle.Selection(),
        agent="person:owner",
        crystal=home,
        with_files=True,
    )
    assert [n for n in manifest["parts"] if n.endswith(".lock")] == ["crystal.lock"]
    monkeypatch.setattr(artifact, "git_blob", lambda *_: pytest.fail("unexpected network read"))
    activate_library(pg2, source=pg)
    assert not pg2.execute("SELECT id FROM atom").fetchall()
    for _ in range(2):
        bundle.import_(pg2, store, output, crystal=dest, agent="person:owner")
    original = portable.original_revision(pg2, dest, manifest["base_id"], first.revision_id)
    assert original["record"] == str(first.record_id)
    assert (original["n"], original["content_hash"], original["agent"]) == (1, first.content_hash, "person:author")
    assert original["digest"] == source["digest"]
    assert original["definitions"]["id"] == "research"
    assert pg2.execute("SELECT count(*) FROM import_history WHERE record_id=%s", (first.record_id,)).fetchone() == (2,)


def _upload(state, archive, owner="person:owner"):
    from amemo import api

    upload_id, part = api.upload_begin(state)
    part.write_bytes(archive.read_bytes())
    return api.upload_finish(state, upload_id, part, owner=owner, filename=archive.name)


def test_template_and_full_copy_archives_are_read_without_unpacking_by_hand(pg, pg2, store, tmp_path):
    import zipfile

    from amemo import api, bundle
    from amemo.ontology import changes
    from amemo.ontology.lock import encode

    db.prepare(pg)
    db.prepare(pg2)
    home, dest = crystals.main_id(pg), crystals.main_id(pg2)
    state = install(pg, home, local_request())
    pkg = exchange.package(pg, home, history=False)
    template = tmp_path / "ontology.zip"
    with zipfile.ZipFile(template, "w") as archive:
        archive.writestr("crystal.lock", encode(pkg["lock"]))
        archive.writestr(pkg["lock"]["ontology"]["source"].get("path", "ontology.json"), pkg["artifacts"][pkg["digest"]])
    full = tmp_path / "copy.zip"
    bundle.export(pg, store=store, folder=full, selection=bundle.Selection(), agent="person:owner", crystal=home)
    uploads = tmp_path / "state"
    for path in (template, full):
        report = _upload(uploads, path)
        if path is template:
            assert report["report"]["format"] == "ontology"
        with pytest.raises(api.Missing):
            api.ontology_upload(uploads, report["upload_id"], "person:other")
        lock, raw = api.ontology_upload(uploads, report["upload_id"], "person:owner")
        assert not (uploads / "uploads" / report["upload_id"]).exists()
        proposal = changes.preview(pg2, dest, {"lock": lock, "artifact": raw}, owner="person:owner")
        assert proposal["digest"] == state["digest"] and proposal["preview"], proposal


@pytest.mark.parametrize("bad", ["/abs.json", "../up.json", "link", "fifo", "many", "bomb"])
def test_harmful_archives_are_refused_before_anything_is_written(tmp_path, monkeypatch, bad):
    import zipfile

    from amemo import bundle

    archive = tmp_path / "bad.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("crystal.lock", "{}")
        if bad in ("/abs.json", "../up.json"):
            z.writestr(zipfile.ZipInfo(bad), "{}")
        elif bad in ("link", "fifo"):
            entry = zipfile.ZipInfo("ontology.json")
            entry.external_attr = (0o120777 if bad == "link" else 0o010644) << 16
            z.writestr(entry, "target")
        elif bad == "many":
            monkeypatch.setattr(bundle, "MAX_MEMBERS", 3)
            for i in range(3):
                z.writestr(f"f{i}.json", "{}")
        else:
            z.writestr("ontology.json", b"0" * (bundle.RATIO_FROM * 2))
    dest = tmp_path / "out"
    with pytest.raises(bundle.BundleError):
        bundle.unpack(archive, dest)
    assert not dest.exists()
