import json
import subprocess

from amemo import crystals, db
from amemo.ontology import changes, history
from test_crystal_ontology import OWNER, install, local_request


def test_delete_and_edit_conflict():
    base = json.loads(local_request()["artifact"])
    edit = json.loads(local_request(False)["artifact"])
    removed = {**base, "concepts": base["concepts"][1:]}
    _, conflicts = changes.merge(base, edit, removed)
    assert "concept.kind.trial" in conflicts


def test_rebuild_lock_and_git_branch_after_rename(pg, tmp_path):
    db.prepare(pg)
    home = crystals.main_id(pg)
    install(pg, home, local_request())
    root = history.materialize(pg, tmp_path, home)
    head = subprocess.check_output(["git", "rev-parse", "refs/heads/" + str(home)], cwd=root / "ontology.git")
    pin = (root / "crystal.lock").read_bytes()
    (root / "crystal.lock").write_text("interrupted")
    crystals.rename(pg, home, "Renamed", agent=OWNER)
    history.materialize(pg, tmp_path, home)
    assert pin == (root / "crystal.lock").read_bytes()
    assert subprocess.check_output(["git", "rev-parse", "refs/heads/" + str(home)], cwd=root / "ontology.git") == head


def test_explicit_rename_preserves_id_and_old_revision(pg):
    from amemo import records
    from amemo.ontology import registry
    from amemo.ontology.lock import encode, make_lock

    db.prepare(pg)
    home = crystals.main_id(pg)
    old = install(pg, home, local_request(False))
    body = {"kind": "trial", "label": {"ru": "Опыт"}, "summary_plain": {"ru": "Один опыт."}, "basis": "author"}
    rev = records.commit(pg, [records.Item("atom", body)], agent=OWNER).revisions[0]
    doc = registry.document(pg, old["digest"])
    doc["concepts"][0]["code"] = "run"
    doc["templates"][0].update(code="run", applies_to="run")
    raw = encode(doc)
    pin = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
    request = {"lock": encode(pin).decode(), "artifact": raw.decode()}
    assert changes.preview(pg, home, request, owner=OWNER)["preview"] is None
    proposal = changes.preview(pg, home, {**request, "renames": {"trial": "run"}}, owner=OWNER)
    assert proposal["transforms"] == [
        {"record": str(rev.record_id), "revision": str(rev.revision_id), "from": "trial", "to": "run"}
    ]
    new = changes.apply(pg, home, proposal["preview"], owner=OWNER)
    history_rows = pg.execute(
        "SELECT payload->>'kind',snapshot FROM atom_revision r JOIN revision_ontology o "
        "ON o.revision=r.id WHERE atom_id=%s ORDER BY n",
        (rev.record_id,),
    ).fetchall()
    assert history_rows == [("trial", old["digest"]), ("run", new["digest"])]


def test_library_addition_preserves_legacy_body_but_new_field_rule_blocks_it(pg):
    from amemo import mine, records
    from amemo.ontology import registry
    from amemo.ontology.lock import encode, make_lock

    db.prepare(pg)
    home = crystals.main_id(pg)
    legacy = records.commit(pg, [records.Item("atom", {"kind": "note", "label": {"en": "Old note"}})],
                            agent=OWNER).revisions[0]
    mine.put(pg, "log_entry", {"target": "atom", "family": "work", "label": {"en": "Log entry"},
                               "form": [], "body": "wanted", "widgets": []}, agent=OWNER)
    state = install(pg, home, {"library": True})
    assert registry.concept(pg, home, "kind", "log_entry")
    assert pg.execute("SELECT id,content_hash FROM atom_current WHERE atom_id=%s", (legacy.record_id,)).fetchone() == (
        legacy.revision_id, legacy.content_hash)

    doc = registry.document(pg, state["digest"])
    doc["templates"].append({"code": "require_tags", "version": "1.0.0", "target": "atom",
                             "fields": [{"path": "tags", "required": True}]})
    raw = encode(doc)
    pin = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
    proposal = changes.preview(pg, home, {"lock": encode(pin).decode(), "artifact": raw.decode()}, owner=OWNER)
    assert proposal["preview"] is None and "note: tags" in proposal["conflicts"]
    assert registry.state(pg, home) == state


def test_renaming_into_a_new_object_kind_passes_a_restricted_list(pg):
    """Object kinds are always allowed: a rename into one that exists only in the new ontology is not refused by
    the crystal's list of kinds."""
    from amemo import records, team_kinds
    from amemo.ontology import registry
    from amemo.ontology.lock import encode, make_lock

    db.prepare(pg)
    home = crystals.main_id(pg)
    doc = json.loads(local_request(False)["artifact"])
    doc["concepts"][0]["family"] = "object"
    raw = encode(doc)
    old = install(pg, home, {"lock": encode(make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})).decode(),
                             "artifact": raw.decode()})
    body = {"kind": "trial", "label": {"ru": "Стенд"}, "summary_plain": {"ru": "Испытательный стенд."}}
    rev = records.commit(pg, [records.Item("atom", body)], agent=OWNER).revisions[0]
    team_kinds.store(pg, home, ["note", "decision"], [], agent=OWNER)
    doc = registry.document(pg, old["digest"])
    doc["concepts"][0]["code"] = "rig"
    doc["templates"][0].update(code="rig", applies_to="rig")
    raw = encode(doc)
    pin = make_lock(doc, raw, {"kind": "local", "path": "ontology.json"})
    request = {"lock": encode(pin).decode(), "artifact": raw.decode(), "renames": {"trial": "rig"}}
    proposal = changes.preview(pg, home, request, owner=OWNER)
    assert not any(str(c).startswith("kind_not_allowed") for c in proposal["conflicts"]), proposal["conflicts"]
    assert [t["to"] for t in proposal["transforms"]] == ["rig"] and str(rev.record_id) in str(proposal["transforms"])
