"""A record moved between crystals raises the epoch of Catalyst only when his right differs there (0097)."""
import uuid

from amemo import crystals, db, records, rights
from amemo.records import Item

OWNER = "person:ann"


def test_only_a_move_that_changes_the_right_ends_what_he_was_given(pg):
    db.prepare(pg)
    pg.execute("INSERT INTO catalyst_policy_epoch(owner) VALUES (%s) ON CONFLICT DO NOTHING", (OWNER,))
    one, two, shut = (uuid.UUID(crystals.create(pg, name, agent=OWNER)["id"]) for name in ("Работа", "Дом", "Врач"))
    rights.choose(pg, OWNER, "catalyst", seen=rights.version(pg, OWNER), crystal=shut, mode="deny")
    note = records.commit(pg, [Item("atom", {"kind": "note", "label": {"ru": "Трос"}})], agent=OWNER, crystal=one)
    ref = f"atm:{note.revisions[0].record_id}"

    def epoch():
        return pg.execute("SELECT epoch FROM catalyst_policy_epoch WHERE owner = %s", (OWNER,)).fetchone()[0]

    before = epoch()
    crystals.move(pg, two, [ref], agent=OWNER)
    assert epoch() == before
    crystals.move(pg, shut, [ref], agent=OWNER)
    assert epoch() == before + 1
    crystals.move(pg, one, [ref], agent=OWNER)
    assert epoch() == before + 2
