"""Migration 0029 and the migration revisions (objects-as-atoms design, sections 3 and 8): objects become atoms with
the same ids, revisions, hashes, sources, review items, links, folders and vectors; ent: keeps resolving."""
import psycopg
import pytest

import legacy_vault as v
from amemo import canon, db, legacy_entities, records

FIRST = "0029_objects_as_atoms.sql"


@pytest.fixture
def old(pg, migrations_before):
    """A vault on 0028: project ⊃ station (part_of), a document with an edition and a source, a note about the
    station, a see_also between the note and the document, an open review item, a folder and a vector."""
    with migrations_before(FIRST):
        db.migrate(pg)
        v.base(pg)
        project, _ = v.record(pg, "entity", "project", {"label": {"ru": "Метеостанция"}}, key="meteo",
                              folder="Проекты")
        station, station_rev = v.record(pg, "entity", "artifact",
                                        {"label": {"ru": "МС-1"}, "description": {"ru": "Площадка у реки"}})
        document, document_rev = v.record(pg, "entity", "document", {"label": {"ru": "СП 20.13330"}},
                                          key="sp20_13330")
        obj = v.web_object(pg)
        doc_body = {"entity_class": "document", "key": "sp20_13330", "label": {"ru": "СП 20.13330"},
                    "sources": [{"object": f"obj:{obj}", "object_version": 1}]}
        document_rev2 = v.revision(pg, "entity", document, 2, doc_body)
        source = v.source(pg, document_rev2, obj)
        edition, _ = v.record(pg, "entity", "edition", {"label": {"ru": "СП 20.13330.2016"},
                                                       "edition_of": f"ent:{document}", "valid_from": "2017-06-04"})
        v.edition(pg, edition, document)
        note, _ = v.record(pg, "atom", "note", {"label": {"ru": "Ветер"}, "summary_plain": {"ru": "Ветер"},
                                                "about": [f"ent:{station}"], "basis": "assumed"})
        part = v.link(pg, "part_of", ("entity", station), ("entity", project))
        see = v.link(pg, "see_also", ("atom", note), ("entity", document))
        item = v.review_item(pg, station, station_rev)
        v.embedding(pg, station_rev)
    return {"project": project, "station": station, "station_rev": station_rev, "document": document,
            "document_rev": document_rev, "document_rev2": document_rev2, "source": source, "edition": edition,
            "note": note, "part": part, "see": see, "item": item}


def test_objects_keep_ids_revisions_and_hashes(pg, old):
    before = pg.execute("SELECT id, payload, content_hash FROM entity_revision ORDER BY id").fetchall()
    counts = pg.execute("SELECT (SELECT count(*) FROM atom) + (SELECT count(*) FROM entity), "
                        "(SELECT count(*) FROM link), (SELECT count(*) FROM review_item)").fetchone()
    sources = {r[0] for r in pg.execute("SELECT id FROM source")}
    db.prepare(pg)
    assert pg.execute("SELECT to_regclass('entity'), to_regclass('entity_revision'), "
                      "to_regclass('entity_current')").fetchone() == (None, None, None)
    for rev, payload, digest in before:
        row = pg.execute("SELECT payload, content_hash, schema_version FROM atom_revision WHERE id = %s",
                         (rev,)).fetchone()
        assert row == (payload, digest, "amem.entity/1")
        assert canon.content_hash(row[0]) == digest
    ids = {r[0] for r in pg.execute("SELECT id FROM atom")}
    assert {old["project"], old["station"], old["document"], old["edition"], old["note"]} <= ids
    assert pg.execute("SELECT (SELECT count(*) FROM atom), (SELECT count(*) FROM link), "
                      "(SELECT count(*) FROM review_item)").fetchone() == counts
    # the old source rows stay; the migration revision of the document cites the same file version once more
    assert sources <= {r[0] for r in pg.execute("SELECT id FROM source")}


def test_current_body_of_an_object_is_an_atom_body(pg, old):
    db.prepare(pg)
    row = pg.execute("SELECT r.payload, r.schema_version, r.n, c.agent, a.kind FROM atom_current r "
                     "JOIN changeset c ON c.id = r.changeset_id JOIN atom a ON a.id = r.atom_id "
                     "WHERE r.atom_id = %s", (old["edition"],)).fetchone()
    payload, schema, n, agent, kind = row
    assert (schema, n, agent, kind) == ("amem.atom/1", 2, legacy_entities.MIGRATION_AGENT, "edition")
    assert payload["kind"] == "edition" and "entity_class" not in payload
    assert payload["edition_of"] == f"atm:{old['document']}"
    assert pg.execute("SELECT status FROM atom WHERE id = %s", (old["edition"],)).fetchone() == ("draft",)
    assert legacy_entities.upgrade(pg) == 0                       # idempotent


def test_references_and_projections_follow(pg, old):
    db.prepare(pg)
    assert records.resolve(pg, f"ent:{old['station']}") == ("atom", old["station"])
    assert records.resolve(pg, "ent:sp20_13330") == ("atom", old["document"])
    assert pg.execute("SELECT src_atom, dst_atom FROM link WHERE id = %s", (old["part"],)).fetchone() == (
        old["station"], old["project"])
    assert pg.execute("SELECT src_atom, dst_atom FROM link WHERE id = %s", (old["see"],)).fetchone() == (
        old["note"], old["document"])
    assert pg.execute("SELECT atom_revision_id FROM source WHERE id = %s", (old["source"],)).fetchone() == (
        old["document_rev2"],)
    assert pg.execute("SELECT target, atom_revision_id, state FROM review_item WHERE id = %s",
                      (old["item"],)).fetchone() == ("atom", old["station_rev"], "queued")
    assert pg.execute("SELECT about_id FROM atom_about ab JOIN atom_revision r ON r.id = ab.revision_id "
                      "WHERE r.atom_id = %s", (old["note"],)).fetchone() == (old["station"],)
    assert pg.execute("SELECT edition_of FROM edition WHERE atom_id = %s", (old["edition"],)).fetchone() == (
        old["document"],)
    assert pg.execute("SELECT folder FROM atom WHERE id = %s", (old["project"],)).fetchone() == ("Проекты",)
    assert pg.execute("SELECT target FROM embedding WHERE revision_id = %s", (old["station_rev"],)).fetchone() == (
        "atom",)
    assert pg.execute("SELECT count(*) FROM status_log WHERE target = 'entity'").fetchone() == (0,)
    columns = {r[0] for r in pg.execute("SELECT column_name FROM information_schema.columns "
                                        "WHERE table_schema = current_schema() AND table_name IN ('link', 'source', "
                                        "'review_item')")}
    assert not columns & {"src_entity", "dst_entity", "entity_revision_id"}


def test_classes_become_kinds_of_family_object(pg, old):
    db.prepare(pg)
    assert pg.execute("SELECT data->>'family' FROM concept WHERE scheme = 'kind' AND code = 'project'").fetchone() == (
        "object",)
    assert pg.execute("SELECT count(*) FROM concept WHERE scheme = 'entity_class'").fetchone() == (0,)


def test_immutability_is_back_after_the_migration(pg, old):
    db.prepare(pg)
    with pytest.raises(psycopg.errors.RaiseException):
        pg.execute("UPDATE link SET note = '{}'::jsonb WHERE id = %s", (old["part"],))
    with pytest.raises(psycopg.errors.RaiseException):
        pg.execute("UPDATE source SET quote = 'x' WHERE id = %s", (old["source"],))
    with pytest.raises(psycopg.errors.RaiseException):
        pg.execute("DELETE FROM review_item WHERE id = %s", (old["item"],))
    with pytest.raises(psycopg.errors.RaiseException):
        pg.execute("DELETE FROM status_log WHERE record_id = %s", (old["project"],))


def test_reading_works_on_the_migrated_vault(pg, old):
    from amemo import profile, recipes
    db.prepare(pg)
    graph = recipes.around_entity(pg, f"ent:{old['station']}", depth=1)
    assert f"atm:{old['project']}" in {n["ref"] for n in graph["nodes"]}
    assert profile.card(pg, f"ent:{old['station']}")["record"]["ref"] == f"atm:{old['station']}"
    found = recipes.exact_fact(pg, "МС-1", agent="person:owner", log=False, usefulness=False)
    assert f"atm:{old['station']}" in {i["ref"] for i in found["items"]}


def test_same_key_on_an_atom_and_an_object_stops_the_migration(pg, migrations_before):
    with migrations_before(FIRST):
        db.migrate(pg)
        v.base(pg)
        v.record(pg, "atom", "note", {"label": {"ru": "a"}}, key="alpha")
        v.record(pg, "entity", "project", {"label": {"ru": "b"}}, key="alpha")
    with pytest.raises(psycopg.errors.RaiseException, match="alpha"):
        db.migrate(pg)


def test_class_code_taken_by_a_kind_stops_the_migration(pg, migrations_before):
    with migrations_before(FIRST):
        db.migrate(pg)
        v.base(pg)
        v.concept(pg, "kind", "project")
    with pytest.raises(psycopg.errors.RaiseException, match="project"):
        db.migrate(pg)
