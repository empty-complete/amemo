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
