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
    b.conn.execute("UPDATE atom SET status = 'deprecated' WHERE id = %s", (m,))
    assert b.conn.execute("SELECT crystal, status FROM atom WHERE id = %s", (c,)).fetchone() == (first, was)
