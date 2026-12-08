"""Bodies of objects in atom form (objects-as-atoms design, section 3.2)."""
import legacy_vault as v
from amemo import db, legacy_entities, recipes, records

FIRST = "0029_objects_as_atoms.sql"


def test_as_atom_payload_renames_the_class_and_the_prefixes():
    body = {"entity_class": "edition", "label": {"ru": "СП"}, "edition_of": "ent:0193b7c2-5e1a-7d40-9f2e-000000000003",
            "sources": [{"object": "obj:0193b7c2-5e1a-7d40-9f2e-000000000004", "object_version": 1,
                         "edition": "ent:0193b7c2-5e1a-7d40-9f2e-000000000005"}]}
    out = legacy_entities.as_atom_payload(body)
    assert out["kind"] == "edition" and "entity_class" not in out
    assert out["edition_of"] == "atm:0193b7c2-5e1a-7d40-9f2e-000000000003"
    assert out["sources"][0]["edition"] == "atm:0193b7c2-5e1a-7d40-9f2e-000000000005"
    assert out["sources"][0]["object"] == "obj:0193b7c2-5e1a-7d40-9f2e-000000000004"
    assert body["entity_class"] == "edition"                         # the input is not changed


def test_pending_object_revision_is_upgraded_when_accepted(pg, migrations_before):
    with migrations_before(FIRST):
        db.migrate(pg)
        v.base(pg)
        rid, _ = v.record(pg, "entity", "project", {"label": {"ru": "Альфа"}})
        pending = v.revision(pg, "entity", rid, 2, {"entity_class": "project", "label": {"ru": "Альфа-2"}},
                             review_state="pending")
    db.prepare(pg)
    # a revision a person still decides keeps the record in its old form: no migration revision jumps over it
    assert pg.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (rid,)).fetchone() == (2,)
    records.decide(pg, "atom", pending, True, agent="person:owner")
    row = pg.execute("SELECT payload, schema_version FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()
    assert row[1] == "amem.atom/1" and row[0]["label"] == {"ru": "Альфа-2"} and row[0]["kind"] == "project"


def test_changes_feed_hides_migration_revisions_but_record_history_keeps_them(pg, migrations_before):
    with migrations_before(FIRST):
        db.migrate(pg)
        v.base(pg)
        rid, _ = v.record(pg, "entity", "project", {"label": {"ru": "Альфа"}})
    db.prepare(pg)
    feed = recipes.what_changed(pg)
    assert not [e for e in feed["events"] if e.get("agent") == legacy_entities.MIGRATION_AGENT]
    history = recipes.what_changed(pg, ref=f"ent:{rid}")
    migrated = [e for e in history["events"] if e["type"] == "revision" and e["revision"] == 2]
    assert migrated and migrated[0]["changes"] == []
