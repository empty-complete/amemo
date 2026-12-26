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


def origin_hash(member, record_id):
    """origin_hash of the current revision (atom_current has no such column)."""
    return member.conn.execute("SELECT r.origin_hash FROM atom_revision r JOIN atom_current c ON c.id = r.id "
                               "WHERE c.atom_id = %s", (record_id,)).fetchone()[0]


def parked(member) -> int:
    return member.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0]


# --- exchange-r4-2: a mention of an own record that is paired later does not park the revision ---

def test_a_revision_that_mentions_a_record_paired_later_still_matches_its_server_copy(two):
    a, b = two["a"], two["b"]
    x = personal(a, doc("Своя заметка X"))
    r = personal(a, doc(f"Упоминает atm:{x} в тексте"))
    publish(a, [r])
    a.exchange()
    assert origin_hash(a, r) is None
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
    assert origin_hash(a, r) == theirs[0]
    a.conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL WHERE name = 'team'")
    a.exchange()
    assert parked(a) == 0
    assert sync.get(a.conn, "team").state == "in_sync"


def _cloud_row_with_wire(a, wire) -> uuid.UUID:
    """A row of the cloud crystal whose wire id is `wire` (written as the exchange writes it)."""
    team = uuid.UUID(str(a.crystal))
    with sync.applying(a.conn, team):
        row = records.commit(a.conn, [records.Item("atom", doc("Строка облачного кристалла"))], agent="person:bob",
                             crystal=team).revisions[0].record_id
        a.conn.execute("UPDATE atom SET origin = %s WHERE id = %s", (wire, row))
    return row


def _pair_of(a, mine):
    return a.conn.execute("SELECT wire, cloud FROM version_pair WHERE mine = %s AND crystal = %s",
                          (mine, a.crystal)).fetchone()


# --- exchange-r4-5: a pair waiting for its cloud row does not take the row of another record ---

def test_a_pair_waiting_for_one_wire_id_does_not_take_the_row_of_another(two):
    a = two["a"]
    team = uuid.UUID(str(a.crystal))
    m = personal(a, doc("Своя M"))
    w1 = uuid.uuid4()
    store.make_pair(a.conn, m, team, w1, None, "equal")          # paired with W1, whose row is gone (sync was off)
    row_m = _cloud_row_with_wire(a, m)                           # the row of M itself comes first
    with sync.applying(a.conn, team):
        sync._Apply(a.conn, sync.get(a.conn, "team"), [])._pair(m, row_m)
    assert _pair_of(a, m) == (w1, None)
    store.make_pair(a.conn, m, team, m, row_m, "id")
    assert _pair_of(a, m) == (w1, None)
    store.discover(a.conn, crystal=team)
    assert _pair_of(a, m) == (w1, None)
    row_w1 = _cloud_row_with_wire(a, w1)                         # W1 arrives: its pair waits for it
    with sync.applying(a.conn, team):
        sync._Apply(a.conn, sync.get(a.conn, "team"), [])._pair(w1, row_w1)
    assert _pair_of(a, m) == (w1, row_w1)


# --- exchange-r4-6: an own side is never a row of another cloud crystal, whatever the order ---

def test_a_waiting_pair_is_not_filled_while_its_own_record_is_in_another_cloud_crystal(two):
    from versions_support import cloud_crystal
    a = two["a"]
    team = uuid.UUID(str(a.crystal))
    m = personal(a, doc("Своя M"))
    store.make_pair(a.conn, m, team, m, None, "id")              # the pair waits: synchronisation of A was off
    other = cloud_crystal(a.conn, "другой")
    a.conn.execute("UPDATE atom SET crystal = %s WHERE id = %s", (other, m))   # M was published to B meanwhile
    row = _cloud_row_with_wire(a, m)
    with sync.applying(a.conn, team):
        sync._Apply(a.conn, sync.get(a.conn, "team"), [])._pair(m, row)
    assert _pair_of(a, m) == (m, None)
    a.conn.execute("UPDATE atom SET crystal = %s WHERE id = %s", (two["a"].personal, m))   # M comes home
    store.discover(a.conn, crystal=team)
    assert _pair_of(a, m) == (m, row)


# --- exchange-r4-4: an imported own record is paired with every cloud crystal that holds it ---

def test_an_imported_record_is_paired_with_every_cloud_crystal_that_holds_it(two, tmp_path):
    from amemo import bundle, crystals
    from amemo.ids import uuid7
    b = two["b"]
    p = rid(b.write(doc("В двух облаках"), crystal=None))
    folder = tmp_path / "own"
    bundle.export(b.conn, store=b.store, folder=folder, selection=bundle.Selection(refs=(f"atm:{p}",)),
                  agent=b.agent)
    publish(b, [p])
    b.exchange()                                                 # C1 holds the record under its own id
    second = uuid.UUID(crystals.create(b.conn, "второй", agent=b.agent)["id"])
    b.conn.execute("INSERT INTO remote (id, name, url, token, crystal, role) VALUES (%s, 'second', "
                   "'https://second.example', 't', %s, 'member')", (uuid7(), second))
    with sync.applying(b.conn, second):                          # C2 holds it under a local id, origin P
        row2 = records.commit(b.conn, [records.Item("atom", doc("В двух облаках"))], agent="person:bob",
                              crystal=second).revisions[0].record_id
        b.conn.execute("UPDATE atom SET origin = %s WHERE id = %s", (p, row2))
    assert bundle.import_(b.conn, b.store, folder, agent=b.agent).counts["created"] == 1
    n = b.conn.execute("SELECT id FROM atom WHERE origin = %s AND crystal::text = %s", (p, b.personal)).fetchone()[0]

    def pairs():
        return {(str(c), w) for c, w in b.conn.execute("SELECT crystal, cloud FROM version_pair WHERE mine = %s",
                                                       (n,)).fetchall()}
    both = {(str(b.crystal), p), (str(second), row2)}
    assert pairs() == both
    # and the same pairs are found again from the data, whatever wrote them first
    b.conn.execute("DELETE FROM version_pair WHERE mine = %s", (n,))
    store.discover(b.conn, record=n)
    assert pairs() == both
    b.conn.execute("DELETE FROM version_pair WHERE mine = %s", (n,))
    store.discover(b.conn)
    assert pairs() == both


# --- exchange-r4-7: the reading progress is shown only while the crystal reads ---

def _reading_at(member, done: int, of: int):
    member.conn.execute("UPDATE remote SET cursor = %s, journal_end = %s WHERE name = 'team'", (done, of))


def test_a_crystal_switched_off_shows_no_reading_and_keeps_no_end(two):
    a = two["a"]
    a.write(doc("Запись"))
    a.exchange()
    _reading_at(a, 1, 10)
    assert sync.summary(a.conn, a.crystal)["reading"] == {"done": 1, "of": 10}
    a.conn.execute("UPDATE remote SET sync = false WHERE name = 'team'")
    assert sync.summary(a.conn, a.crystal)["reading"] is None
    a.conn.execute("UPDATE remote SET sync = true WHERE name = 'team'")
    sync.disable(a.conn, "team", confirm=True, agent=a.agent)
    assert a.conn.execute("SELECT journal_end FROM remote WHERE name = 'team'").fetchone()[0] is None


def test_the_empty_retry_of_parked_documents_keeps_the_end_of_the_read(two):
    a = two["a"]
    a.exchange()
    cursor = a.conn.execute("SELECT cursor FROM remote WHERE name = 'team'").fetchone()[0]
    _reading_at(a, cursor, cursor + 10)
    sync.retry_parked(a.conn, sync.get(a.conn, "team"))
    assert a.conn.execute("SELECT journal_end FROM remote WHERE name = 'team'").fetchone()[0] == cursor + 10
