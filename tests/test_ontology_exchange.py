import pytest
from amemo import crystals, db, sync_docs
from amemo.ontology import exchange, registry
from test_crystal_ontology import install, local_request
from test_mine import inspection, sent_back


def test_old_peer_and_different_digest():
    assert exchange.transfer("a", None, False) == "blocked"
    assert exchange.transfer("a", "b", False) == "verify_snapshot"
    assert exchange.transfer("a", "a", False) == "ready"


def test_a_client_that_names_no_schema_writes_into_a_new_crystal(pg):
    """0.1.0a19 names none when it sends a lost version again; every new crystal has the kinds out of the box."""
    db.prepare(pg)
    home = crystals.main_id(pg)
    assert registry.concept(pg, home, "kind", "formula") is not None
    exchange.require_match(pg, home, None)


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


def test_a_full_copy_is_read_again_after_a_text_of_a_kind_changed_and_not_after_a_new_demand(pg, store, tmp_path):
    from amemo import bundle, mine, records

    owner = "person:owner"
    db.prepare(pg)
    home = crystals.main_id(pg)
    view = mine.put(pg, "walk", {**inspection(), "start": {"ru": "## Ход"}}, agent=owner)
    records.commit(pg, [records.Item("atom", {"kind": "walk", "label": {"ru": "Обход мачты"}})], agent=owner)
    bundle.export(pg, store=store, folder=tmp_path / "copy", selection=bundle.Selection(), agent=owner, crystal=home,
                  with_files=True)
    then = registry.state(pg, home)["digest"]
    view = mine.put(pg, "walk", sent_back(view, start={"ru": "## Ход осмотра"}, label={"ru": "Осмотр"}), agent=owner)
    mine.put(pg, "round", inspection(), agent=owner)
    assert registry.state(pg, home)["digest"] != then
    again = bundle.import_(pg, store, tmp_path / "copy", crystal=home, agent=owner)
    assert again.complete and again.counts["unchanged"] == 1
    form = [{**f, "required": True} if f["key"] == "about" else f for f in view["form"]]
    mine.put(pg, "walk", sent_back(view, form=form), agent=owner)
    with pytest.raises(bundle.BundleError) as e:
        bundle.import_(pg, store, tmp_path / "copy", crystal=home, agent=owner)
    assert e.value.code == "bundle_ontology_mismatch"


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
    wrapped = tmp_path / "copy-main.zip"          # the full copy zipped again in Finder: one folder and __MACOSX
    with zipfile.ZipFile(full) as source, zipfile.ZipFile(wrapped, "w") as archive:
        for entry in source.infolist():
            archive.writestr("copy-main/" + entry.filename, source.read(entry))
        archive.writestr("__MACOSX/copy-main/._manifest.json", b"\0")
    uploads = tmp_path / "state"
    for path in (template, full, wrapped):
        report = _upload(uploads, path)
        if path is template:
            assert report["report"]["format"] == "ontology"
        if path is wrapped:
            assert report["report"]["ok"] and report["report"].get("format") != "markdown", report
            dry = api.bundle_import(pg, store, uploads, report["upload_id"], agent="person:owner", owner="person:owner")
            assert "collisions" in dry, dry                                    # the bundle way, not notes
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


def _template(pg, tmp_path, top="", extra=()):
    import zipfile

    from amemo.ontology.lock import encode

    db.prepare(pg)
    home = crystals.main_id(pg)
    install(pg, home, local_request())
    pkg = exchange.package(pg, home, history=False)
    path = tmp_path / "ontology.zip"
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(top + "crystal.lock", encode(pkg["lock"]))
        archive.writestr(top + pkg["lock"]["ontology"]["source"].get("path", "ontology.json"),
                         pkg["artifacts"][pkg["digest"]])
        if top:
            archive.writestr(top + "README.md", "# schema")       # a GitHub download has one
        for name, body in extra:
            archive.writestr(name, body)
    return path, pkg


def test_one_top_folder_and_a_windows_like_platform_read_the_same(pg, tmp_path, monkeypatch):
    from amemo import api
    from amemo.ontology import portable

    path, pkg = _template(pg, tmp_path, top="schemas-main/")
    state = tmp_path / "state"
    report = _upload(state, path)
    assert report["report"]["format"] == "ontology"
    monkeypatch.setattr(portable.os, "supports_dir_fd", set())
    monkeypatch.delattr(portable.os, "O_NOFOLLOW", raising=False)
    lock, raw = api.ontology_upload(state, report["upload_id"], "person:owner")
    assert raw == pkg["artifacts"][pkg["digest"]]


def test_a_missing_lock_names_no_server_path(tmp_path):
    from amemo.ontology import portable

    (tmp_path / "x.json").write_text("{}")
    with pytest.raises(ValueError) as exc:
        portable.from_folder(tmp_path)
    assert str(tmp_path) not in str(exc.value) and "crystal.lock" in str(exc.value)


@pytest.mark.parametrize("bad", ["encrypted", "bzip2", "understated"])
def test_encrypted_unknown_or_understated_entries_give_a_reason(tmp_path, bad):
    import zipfile

    from amemo import bundle

    archive = tmp_path / "bad.zip"
    if bad == "bzip2":
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_BZIP2) as z:
            z.writestr("ontology.json", "{}")
    else:
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_STORED) as z:
            z.writestr("ontology.json", "0" * 4096)
        raw = bytearray(archive.read_bytes())
        if bad == "encrypted":
            # general purpose flag bit 0 in the local and the central header
            for sig in (b"PK\x03\x04", b"PK\x01\x02"):
                at = raw.index(sig) + (6 if sig == b"PK\x03\x04" else 8)
                raw[at] |= 1
        else:
            # the central header declares 100 bytes while 4096 are stored
            at = raw.index(b"PK\x01\x02")
            raw[at + 24:at + 28] = (100).to_bytes(4, "little")
        archive.write_bytes(bytes(raw))
    dest = tmp_path / "out"
    with pytest.raises(bundle.BundleError) as exc:
        bundle.unpack(archive, dest)
    assert not dest.exists() and str(tmp_path) not in str(exc.value)


def test_a_finder_zip_is_a_schema_and_notes_beside_a_lock_stay_notes(pg, tmp_path):
    finder, _ = _template(pg, tmp_path, top="schema/", extra=[("__MACOSX/schema/._crystal.lock", b"\0")])
    assert _upload(tmp_path / "a", finder)["report"]["format"] == "ontology"
    notes, _ = _template(pg, tmp_path, extra=[(f"note {i}.md", f"# note {i}") for i in range(5)])
    assert _upload(tmp_path / "b", notes)["report"]["format"] == "markdown"


def test_a_crystal_lock_of_another_program_does_not_hide_notes(tmp_path):
    import zipfile

    archive = tmp_path / "notes.zip"
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("crystal.lock", "hello")
        z.writestr("README.md", "# readme")
    assert _upload(tmp_path / "state", archive)["report"]["format"] == "markdown"


def test_windows_names_are_cleaned_as_extractall_cleans_them():
    from amemo.bundle import member_parts, unique_parts

    assert member_parts("notes/D:/evil/run.bat", windows=True) == ["notes", "D_", "evil", "run.bat"]
    assert member_parts("D:/x", windows=True) == ["x"]
    assert member_parts("C:\\w\\y", windows=True) == ["w", "y"]
    assert member_parts("What is GDP?.md", windows=True) == ["What is GDP_.md"]
    assert member_parts("Meeting 10:30.md", windows=True) == ["Meeting 10_30.md"]
    assert member_parts("a. /b ", windows=True) == ["a", "b"]
    assert member_parts("What is GDP?.md", windows=False) == ["What is GDP?.md"]
    taken = set()
    assert unique_parts(["a.md"], taken, fold=True) == ["a.md"]
    assert unique_parts(["A.md"], taken, fold=True) == ["A (2).md"]
    assert unique_parts(["README"], taken, fold=False) == ["README"]
    assert unique_parts(["README"], taken, fold=False) == ["README (2)"]


def test_a_duplicate_entry_gets_a_suffix_instead_of_refusing_the_archive(tmp_path):
    import warnings
    import zipfile

    from amemo import bundle

    archive = tmp_path / "twice.zip"
    with warnings.catch_warnings(), zipfile.ZipFile(archive, "w") as z:
        warnings.simplefilter("ignore")
        z.writestr("notes/a.md", "first")
        z.writestr("notes/a.md", "second")
    out = bundle.unpack(archive, tmp_path / "out")
    assert sorted(f.read_text() for f in (out / "notes").iterdir()) == ["first", "second"]


def test_no_network_for_a_git_source_says_so(monkeypatch):
    import socket

    from amemo.ontology import artifact

    def offline(*args, **kwargs):
        raise socket.gaierror("no network")

    monkeypatch.setattr(artifact.socket, "getaddrinfo", offline)
    with pytest.raises(ValueError, match="network"):
        artifact.resolve_ref("https://github.com/sample/schemas", "main")
