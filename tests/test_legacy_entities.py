"""Bodies of objects in atom form (objects-as-atoms design, section 3.2)."""
from datetime import datetime

import pytest
from psycopg.types.json import Jsonb

import legacy_vault as v
from amemo import api, authorship, db, ids, legacy_entities, lookup, recipes, records, review, text_signatures
from amemo.catalyst import credits
from amemo.maintenance import scan
from amemo.versions import actions, view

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


def test_the_service_revision_has_the_author_and_the_quote_states_of_the_text_under_it(pg, migrations_before):
    """The upgrade wrote every object once more: its author read as unknown and its quotes as not checked."""
    model = "model:writer"
    with migrations_before(FIRST):
        db.migrate(pg)
        v.base(pg)
        obj = v.web_object(pg)
        cited = {"object": f"obj:{obj}", "object_version": 1, "quote": "Снеговая нагрузка",
                 "selectors": [{"type": "page", "value": "5"}]}
        mine, first = v.record(pg, "entity", "project", {"label": {"ru": "Альфа"}, "sources": [cited]})
        pg.execute("INSERT INTO source (id, entity_revision_id, position, object_id, object_version, selectors, quote, "
                   "verdict, page, checked_at) VALUES (%s, %s, 0, %s, 1, %s, %s, 'moved', 6, %s)",
                   (ids.uuid7(), first, obj, Jsonb(cited["selectors"]), cited["quote"], v.AT))
        drafted, _ = v.record(pg, "entity", "project", {"label": {"ru": "Бета"}}, who=model)
    db.prepare(pg)
    now = dict(pg.execute("SELECT atom_id, id FROM atom_current WHERE n = 2").fetchall())
    writers = {f"atm:{mine}": v.OWNER, f"atm:{drafted}": model}
    assert {ref: credit["writer"] for ref, credit in credits.current(pg, writers).items()} == writers
    assert {ref: credits.current_writer(pg, ref) for ref in writers} == writers
    assert [[item["ref"] for item in api.record_list(pg, author=scope, owner=v.OWNER)["items"]]
            for scope in ("mine", "agents")] == [[f"atm:{mine}"], [f"atm:{drafted}"]]
    assert authorship.text_head(pg, mine) == (first, 1, v.OWNER)
    assert [view._who(pg, *view._author(pg, now[x]))["agent"] for x in (mine, drafted)] == [None, model]
    assert text_signatures.roles(pg, [now[mine], now[drafted]]) == {now[mine]: "sender", now[drafted]: "agent"}

    [quote] = lookup.revision_sources(pg, "atom", now[mine])
    assert (quote["verdict"], quote["page"], datetime.fromisoformat(quote["checked_at"])) == ("moved", 6, v.AT)
    assert review.stats(pg)["sources"]["moved"] == 1 and review.stats(pg)["sources"]["unchecked"] == 0
    assert pg.execute("SELECT verdict FROM source WHERE atom_revision_id = %s", (now[mine],)).fetchone() == (None,)
    # 0.1.0a19 kept «unknown» for a tag renamed over the service revision
    body = pg.execute("SELECT payload FROM atom_revision WHERE id = %s", (now[mine],)).fetchone()[0]
    tagged = records.commit(pg, [records.Item("atom", body | {"tags": ["b"]}, mine)], agent=model,
                            check_report=authorship.tag_report("a", "b")).revisions[0]
    credits.save(pg, tagged.revision_id, {"writer": None})
    assert credits.current_writer(pg, f"atm:{mine}") == v.OWNER
    assert credits.revisions(pg, [tagged.revision_id])[str(tagged.revision_id)]["writer"] == v.OWNER
    # a later revision that nobody checked: the same quote keeps its state, another one has none
    later = records.commit(pg, [records.Item("atom", body | {"sources": [cited | {"quote": "Ветер"}, cited]}, mine)],
                           agent=v.OWNER).revisions[0]
    assert [x.get("verdict") for x in lookup.revision_sources(pg, "atom", later.revision_id)] == [None, "moved"]

    # for a pass of the linker the record begins with the service revision: objects were not among the atoms it reads
    assert pg.execute(f"SELECT {scan.TEXT_TIME} = c.recorded_at FROM atom_current c {scan.TEXT_JOIN} "
                      "WHERE c.atom_id = %s", (drafted,)).fetchone() == (True,)
    # the package of the object can be reverted: only its form changed since
    [package] = pg.execute("SELECT changeset_id FROM atom_revision WHERE atom_id = %s AND n = 1", (drafted,)).fetchone()
    assert records.revert(pg, package, agent=v.OWNER)["retired"] == [f"atm:{drafted}"]


def test_a_text_before_0029_compares_opens_and_comes_back_in_the_form_of_today(pg, migrations_before):
    """The service revision changed only the form: no difference between the two, and the old text can be taken."""
    with migrations_before(FIRST):
        db.migrate(pg)
        v.base(pg)
        rid, old = v.record(pg, "entity", "project", {"label": {"ru": "Альфа"}})
    db.prepare(pg)
    record = f"atm:{rid}"
    service, body = pg.execute("SELECT id, payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()
    compared = view.compare(pg, record, old, service, agent=v.OWNER)
    assert compared["same"] is True and compared["changes"] == []
    assert api.record(pg, record, revision=1)["payload"] == api.record(pg, record)["payload"] == body
    # the service revision is no version for a reader: it is marked, and the record has one version
    nodes = view.graph(pg, record, agent=v.OWNER)["nodes"]
    assert [(n["id"], n.get("technical"), n.get("event")) for n in nodes] == [
        (str(service), True, None), (str(old), None, {"kind": "created"})]
    assert api.record(pg, record)["version_count"] == 1

    later = records.commit(pg, [records.Item("atom", body | {"label": {"ru": "Бета"}}, rid)], agent=v.OWNER)
    taken = actions.take(pg, record, {"revision": str(old), "head": str(later.revisions[0].revision_id)},
                         agent=v.OWNER)
    assert taken["revision"] == 4                                    # it answered 422: the old body has no kind
    assert pg.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone() == (body,)


def test_restoring_a_cloud_text_before_0029_is_refused_because_it_must_be_an_exact_copy(pg, migrations_before):
    """«Вернуть» in a cloud crystal writes the very bytes of the chosen revision, compared by content_hash, so an old
    body is not converted there: the form of today is not that copy. Such rows are rare; nothing is written, and the
    button is not offered."""
    with migrations_before(FIRST):
        db.migrate(pg)
        v.base(pg)
        rid, _ = v.record(pg, "entity", "project", {"label": {"ru": "Альфа"}})
    db.prepare(pg)
    body = pg.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
    records.commit(pg, [records.Item("atom", body | {"label": {"ru": "Бета"}}, rid)], agent=v.OWNER)
    with pytest.raises(records.RecordError, match="exact copy"):
        records.commit(pg, [records.Item("atom", body, rid, restore_revision=1)], agent=v.OWNER)
    assert pg.execute("SELECT max(n) FROM atom_revision WHERE atom_id = %s", (rid,)).fetchone() == (3,)
    nodes = view.graph(pg, f"atm:{rid}", agent=v.OWNER, team=True)["nodes"]
    assert {n["n"]: n["can"] for n in nodes} == {1: [], 2: ["restore"], 3: []}
