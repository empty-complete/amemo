"""Record versions, review round 4, the exchange (versions-review-4.md: exchange-r4-2 to -7, loss-r4-9). Each test
fails without its fix."""
import uuid

from amemo import canon, records, sync
from amemo.versions import store
from sync_support import doc, publish

pytest_plugins = ["test_team_service", "sync_support"]


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


def personal(a, payload) -> uuid.UUID:
    """A record of the personal (main) crystal, written past the check."""
    return records.commit(a.conn, [records.Item("atom", payload)], agent=a.agent).revisions[0].record_id


def cloud_row(a, b, label: str) -> tuple[uuid.UUID, uuid.UUID]:
    """(wire id, local row) of a record B writes into the cloud crystal and A receives."""
    wire = rid(b.write(doc(label)))
    b.exchange()
    a.exchange()
    local = a.conn.execute("SELECT id FROM atom WHERE crystal = %s AND coalesce(origin, id) = %s",
                           (a.crystal, wire)).fetchone()[0]
    return wire, local


def parked(member) -> int:
    return member.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0]


# --- exchange-r4-2: a mention of an own record that is paired later does not park the revision ---

def test_a_revision_that_mentions_a_record_paired_later_still_matches_its_server_copy(two):
    a, b = two["a"], two["b"]
    x = personal(a, doc("Своя заметка X"))
    r = personal(a, doc(f"Упоминает atm:{x} в тексте"))
    publish(a, [r])
    a.exchange()
    assert a.conn.execute("SELECT origin_hash FROM atom_current WHERE atom_id = %s", (r,)).fetchone()[0] is None
    wire, local = cloud_row(a, b, "Та же заметка на сервере")
    store.make_pair(a.conn, x, uuid.UUID(str(a.crystal)), wire, local, "equal")   # «Считать одной записью»
    a.conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL WHERE name = 'team'")   # the revision comes again
    a.exchange()
    assert parked(a) == 0
    assert sync.get(a.conn, "team").state == "in_sync"


# --- exchange-r4-3: the hash of what left belongs to the sending, not to the revision for good ---

def test_a_record_sent_before_to_another_cloud_crystal_matches_what_this_one_returns(two):
    a, b = two["a"], two["b"]
    wire, local = cloud_row(a, b, "Облачная W")
    x = personal(a, doc("Своя версия W"))
    store.make_pair(a.conn, x, uuid.UUID(str(a.crystal)), wire, local, "own")       # «Вести свою версию»
    r = personal(a, doc("Опирается на X", about=[f"atm:{x}"]))
    # the hash a sending to another cloud crystal left (the record went there, came home and goes here now)
    a.conn.execute("UPDATE atom_revision SET origin_hash = %s WHERE atom_id = %s",
                   (canon.content_hash(doc("Тело, ушедшее в другой кристалл")), r))
    publish(a, [r])
    a.exchange()
    theirs = two["server"].execute("SELECT content_hash, payload FROM atom_current WHERE atom_id = %s",
                                   (r,)).fetchone()
    assert theirs[1]["about"] == [f"atm:{wire}"]
    assert a.conn.execute("SELECT origin_hash FROM atom_current WHERE atom_id = %s", (r,)).fetchone()[0] == theirs[0]
    a.conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL WHERE name = 'team'")
    a.exchange()
    assert parked(a) == 0
    assert sync.get(a.conn, "team").state == "in_sync"
