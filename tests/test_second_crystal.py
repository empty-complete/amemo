"""A record of one cloud crystal published into a second one (net-2, «Опубликовать»): only its own version goes,
the row of the first crystal is never moved out of it, and the window offers only crystals that do not hold a
version of the record yet (family.holding)."""
import uuid

import pytest

from amemo import sync
from amemo.ids import uuid7
from amemo.versions import family

pytest_plugins = ["test_team_service", "sync_support"]

# --- no database ---


def test_a_record_of_another_cloud_crystal_is_never_moved_by_publishing():
    target, other, personal = uuid7(), uuid7(), uuid7()
    mine, there, cloud, home = uuid7(), uuid7(), uuid7(), uuid7()
    rows = [(mine, personal, False), (there, target, True), (cloud, other, True), (home, personal, False)]
    assert family.other_cloud(rows, target) == [cloud]
    assert family.other_cloud([(mine, personal, False)], target) == []


def test_the_records_already_there_reach_the_window_with_the_refusal():
    from amemo.service import problems

    there = [{"ref": f"atm:{uuid7()}", "label": "Насос"}]
    p = problems.to_problem(sync.SyncError("already there", code="version_there", status=409, extra={"there": there}))
    assert (p.status, p.code, p.extra["there"]) == (409, "version_there", there)


# --- a database (GitHub runs these) ---


def test_holding_names_the_crystal_of_the_cloud_row_for_both_sides(pg, monkeypatch):
    from amemo import db
    from versions_support import cloud_crystal, twin, write

    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    a, b = cloud_crystal(pg, "a"), cloud_crystal(pg, "b")
    mine = write(pg, {"kind": "note", "label": {"ru": "Насос"}})
    row = twin(pg, mine, a)
    assert family.holding(pg, mine) == [a]
    assert family.holding(pg, row) == [a]
    assert b not in family.holding(pg, row)
    pg.execute("UPDATE version_pair SET different = now() WHERE mine = %s", (mine,))
    assert family.holding(pg, mine) == [a]                      # the shared id still holds it there


def _id(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


def test_publishing_the_own_version_into_a_second_crystal_keeps_the_first_row(two):
    from amemo import crystals
    from amemo.versions import actions
    from sync_support import doc, publish
    from versions_support import cloud_crystal

    b = two["b"]
    first = cloud_crystal(b.conn, "first", agent=b.agent)
    c = _id(b.write(doc("Запись первого кристалла"), crystal=None))
    crystals.move(b.conn, first, [f"atm:{c}"], agent=b.agent)
    with pytest.raises(sync.SyncError) as e:
        publish(b, [c])                                         # the row of the first crystal never moves
    assert e.value.code == "cloud_elsewhere"
    assert b.conn.execute("SELECT crystal FROM atom WHERE id = %s", (c,)).fetchone()[0] == first
    m = uuid.UUID(actions.own(b.conn, f"atm:{c}", {}, agent=b.agent)["ref"].split(":", 1)[1])
    y = _id(b.write(doc("Ссылается на запись первого", ref="@y"),
                    links=[{"rel": "see_also", "src": "@y", "dst": f"atm:{c}"}], crystal=None))
    preview = sync.publish_preview(b.conn, b.name, [f"atm:{y}"])
    assert f"atm:{c}" not in {r["ref"] for r in preview["missing"] + preview["chain"]}   # not a chain of B
    publish(b, [m, y], with_links=True)
    assert b.conn.execute("SELECT crystal FROM atom WHERE id = %s", (c,)).fetchone()[0] == first
    assert b.conn.execute("SELECT crystal FROM atom WHERE id = %s", (m,)).fetchone()[0] == b.crystal
    assert set(family.holding(b.conn, c)) == {first, b.crystal}
    # the record taken out of the second crystal leaves the first as it was
    was = b.conn.execute("SELECT status FROM atom WHERE id = %s", (c,)).fetchone()[0]
    with sync.local_writes(b.conn):
        b.conn.execute("UPDATE atom SET status = 'deprecated' WHERE id = %s", (m,))
    assert b.conn.execute("SELECT crystal, status FROM atom WHERE id = %s", (c,)).fetchone() == (first, was)


def test_the_preview_shows_records_already_there_apart_and_takes_the_others(two):
    from amemo.versions import actions
    from sync_support import doc

    a, b = two["a"], two["b"]
    c = _id(a.write(doc("Облачная запись")))
    a.exchange()
    b.exchange()
    m = uuid.UUID(actions.own(b.conn, f"atm:{c}", {}, agent=b.agent)["ref"].split(":", 1)[1])
    n = _id(b.write(doc("Новая своя"), crystal=None))
    preview = sync.publish_preview(b.conn, b.name, [f"atm:{m}", f"atm:{n}"])
    assert [r["ref"] for r in preview["there"]] == [f"atm:{m}"]
    assert [r["ref"] for r in preview["records"]] == [f"atm:{n}"]
    sync.publish(b.conn, b.name, [f"atm:{n}"], with_links=False, agent=b.agent, digest=preview["digest"])
    with pytest.raises(sync.SyncError) as e:
        sync.publish_preview(b.conn, b.name, [f"atm:{m}"])      # every record there: the refusal names them
    assert e.value.code == "version_there" and [r["ref"] for r in e.value.extra["there"]] == [f"atm:{m}"]


def test_the_summary_counts_records_also_in_another_crystal_and_the_different_texts(pg, monkeypatch):
    from amemo import db
    from versions_support import cloud_crystal, write

    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    a, b = cloud_crystal(pg, "a"), cloud_crystal(pg, "b")
    common, other = uuid7(), uuid7()
    rows = []
    for crystal, text, shared in ((a, "Насос", common), (b, "Насос", common), (a, "Кран", other),
                                  (b, "Кран, правка", other)):
        r = write(pg, {"kind": "note", "label": {"ru": text}, "summary_plain": {"ru": text}, "basis": "author"},
                  crystal=crystal, agent="model:server", status="verified")
        pg.execute("UPDATE atom SET origin = %s WHERE id = %s", (shared, r))
        rows.append(r)
    family.settle(pg, rows)
    also = family.crystal_also(pg, a)
    assert also["also"] == [{"crystal": {"id": str(b), "name": "b"}, "count": 2}]
    assert also["also_differ"]["count"] == 1
    assert [r["ref"] for r in also["also_differ"]["records"]] == [f"atm:{rows[2]}"]


def test_a_record_linked_to_a_record_of_another_cloud_crystal_is_published_and_the_link_stays_home(two):
    # read-8 import-second-6: the preview was clean and the click always refused personal_reference
    from amemo import crystals
    from sync_support import doc, publish
    from versions_support import cloud_crystal

    b, server = two["b"], two["server"]
    first = cloud_crystal(b.conn, "first", agent=b.agent)
    c = _id(b.write(doc("Запись первого кристалла"), crystal=None))
    crystals.move(b.conn, first, [f"atm:{c}"], agent=b.agent)
    y = _id(b.write(doc("Ссылается на запись первого", ref="@y"),
                    links=[{"rel": "see_also", "src": "@y", "dst": f"atm:{c}"}], crystal=None))
    publish(b, [y])
    b.exchange()
    assert server.execute("SELECT count(*) FROM atom WHERE id = %s", (y,)).fetchone()[0] == 1
    assert server.execute("SELECT count(*) FROM link WHERE src_atom = %s", (y,)).fetchone()[0] == 0
    assert b.conn.execute("SELECT count(*) FROM link WHERE src_atom = %s AND retired_at IS NULL",
                          (y,)).fetchone()[0] == 1


def test_a_link_left_at_home_by_publishing_never_leaves_later_by_itself(two):
    # read-9 asks-second-0: the window names the link, and when the crystal holds its other end later, the exchange
    # does not send it (its note) without a click
    from amemo import crystals
    from amemo.sync_ids import held
    from sync_support import doc, publish
    from versions_support import cloud_crystal

    b = two["b"]
    first = cloud_crystal(b.conn, "first", agent=b.agent)
    c = _id(b.write(doc("Запись первого кристалла"), crystal=None))
    crystals.move(b.conn, first, [f"atm:{c}"], agent=b.agent)
    y = _id(b.write(doc("Ссылается на запись первого", ref="@y"),
                    links=[{"rel": "see_also", "src": "@y", "dst": f"atm:{c}", "note": {"ru": "только мне"}}], crystal=None))
    preview = sync.publish_preview(b.conn, b.name, [f"atm:{y}"])
    assert [(x["ref"], x["target"], x["chain"]) for x in preview["home_links"]] == [(f"atm:{y}", f"atm:{c}", False)]
    publish(b, [y])
    link = b.conn.execute("SELECT id FROM link WHERE src_atom = %s AND retired_at IS NULL", (y,)).fetchone()[0]
    assert sync.links_home(b.conn, b.crystal) == {link}
    r = _id(b.write(doc("Та же запись в кристалле B")))
    with sync.local_writes(b.conn):
        b.conn.execute("UPDATE atom SET origin = %s WHERE id = %s", (c, r))
    assert c in held(b.conn, b.crystal, [c])                   # the crystal holds the other end now
    sync.queue_units(b.conn, sync.get(b.conn, b.name))
    assert b.conn.execute("SELECT count(*) FROM sync_outbox WHERE %s = ANY(links)", (link,)).fetchone()[0] == 0


def test_after_the_own_version_went_into_a_second_crystal_the_first_row_may_get_one_again(pg, monkeypatch):
    # read-8 import-second-7: the sleeping pair was taken for the own version of the first row
    from amemo import crystals, db
    from amemo.versions import view
    from versions_support import cloud_crystal, twin, write

    monkeypatch.setenv("AMEMO_BACKEND", "none")
    db.prepare(pg)
    a, b = cloud_crystal(pg, "a"), cloud_crystal(pg, "b")
    mine = write(pg, {"kind": "note", "label": {"ru": "Насос"}}, status="verified")
    row = twin(pg, mine, a)
    crystals.move(pg, b, [f"atm:{mine}"], agent="person:ann")
    v = view.record_versions(pg, row, agent="person:ann")
    assert v["other"] is None and v["can"]["own"] is True
    assert set(v["held"]) == {str(a), str(b)}
