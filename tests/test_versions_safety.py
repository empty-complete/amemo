"""The first promise of versions of one record (plan 2026-12-23-amemo-record-versions, part 2): no own text is ever
lost, changed or sent without a click. Own rows stay byte for byte the same after any exchange, also with forged
documents; nothing is queued after connecting; the recorder of all outgoing requests never sees a personal id or a
secret marker of a personal record."""
import uuid

import psycopg
import pytest

from amemo import canon, records, sync
from amemo.ids import uuid7
from sync_support import doc, outgoing, personal_rows, upload

pytest_plugins = ["test_team_service", "sync_support"]

V1 = "/api/v1"
SECRET = "SECRET-7f3a-personal"


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


def mine(member, n=3, label="Своя"):
    """n own records in the personal crystal, each with a secret marker in its text, and a link between two."""
    made = [rid(member.write(doc(f"{label} {i} {SECRET}"), crystal=None)) for i in range(n)]
    if n > 1:
        records.commit(member.conn, [], [{"rel": "see_also", "src": f"atm:{made[0]}", "dst": f"atm:{made[1]}"}],
                       agent=member.agent)
    return made


def changes(member, after=0, mark=None):
    params = {"after": after}
    if after:
        params["mark"] = str(mark)
    return member.transport.request("GET", f"{V1}/sync/changes", params=params).json()


def pushes(member) -> list:
    return [s for s in member.transport.sent if s["path"].endswith("/sync/push")]


# --- the database itself refuses ---

PERSONAL_WRITES = {
    "atom": "UPDATE atom SET status = 'rejected' WHERE id = %(p)s",
    "atom_move": "UPDATE atom SET crystal = %(team)s WHERE id = %(p)s",
    "atom_revision": "INSERT INTO atom_revision (id, atom_id, n, schema_version, payload, content_hash, changeset_id, "
                     "recorded_at) SELECT %(new)s, atom_id, n + 1, schema_version, payload, content_hash, changeset_id, "
                     "now() FROM atom_current WHERE atom_id = %(p)s",
    "link": "INSERT INTO link (id, rel, src_atom, dst_atom, changeset_id, agent, created_at) SELECT %(new)s, "
            "'see_also', %(p)s, %(q)s, changeset_id, 'model:amemo-sync', now() FROM atom_current WHERE atom_id = %(p)s",
    "link_into_team": "INSERT INTO link (id, rel, src_atom, dst_atom, changeset_id, agent, created_at) SELECT %(new)s, "
                      "'see_also', %(t)s, %(p)s, changeset_id, 'model:amemo-sync', now() FROM atom_current "
                      "WHERE atom_id = %(t)s",
    "status_log": "INSERT INTO status_log (id, target, record_id, status, agent, changed_at) "
                  "VALUES (%(new)s, 'atom', %(p)s, 'rejected', 'model:amemo-sync', now())",
    "folder_log": "INSERT INTO folder_log (id, target, record_id, folder_from, folder_to, agent, changed_at) "
                  "VALUES (%(new)s, 'atom', %(p)s, NULL, NULL, 'model:amemo-sync', now())",
    "review_item": "INSERT INTO review_item (id, target, record_id, atom_revision_id, reason, state, created_at, "
                   "created_by) SELECT %(new)s, 'atom', atom_id, id, 'semantic', 'queued', now(), 'model:amemo-sync' "
                   "FROM atom_current WHERE atom_id = %(p)s",
}


@pytest.mark.parametrize("what", sorted(PERSONAL_WRITES))
def test_apply_mode_cannot_write_a_personal_row(two, what):
    b = two["b"]
    p, q = mine(b, 2)
    t = rid(two["a"].write(doc("Командная")))
    two["a"].exchange()
    b.exchange()
    b.conn.execute("INSERT INTO agent (id) VALUES ('model:amemo-sync') ON CONFLICT DO NOTHING")
    before = personal_rows(b.conn)
    with pytest.raises(psycopg.errors.RaiseException, match="writes only rows of that crystal"), \
            sync.applying(b.conn, b.crystal):
        b.conn.execute(PERSONAL_WRITES[what], {"p": p, "q": q, "t": t, "team": b.crystal, "new": uuid7()})
    assert personal_rows(b.conn) == before


def test_apply_mode_without_a_named_crystal_writes_nothing(two):
    b = two["b"]
    t = rid(two["a"].write(doc("Командная")))
    two["a"].exchange()
    b.exchange()
    with pytest.raises(psycopg.errors.RaiseException), b.conn.transaction():
        b.conn.execute("SELECT set_config('amemo.sync', 'apply', true)")
        b.conn.execute("UPDATE atom SET status = 'rejected' WHERE id = %s", (t,))


# --- whole exchanges ---

def test_a_full_exchange_leaves_personal_rows_byte_identical(two, tmp_path):
    a, b, server = two["a"], two["b"], two["server"]
    own = mine(b, 4)
    b.write(records=[(own[2], 1, doc(f"Своя 2, правка {SECRET}"))], crystal=None)
    before = personal_rows(b.conn)
    upload(b, server, two["world"]["admin"]["agent"], tmp_path, own[:3])     # twins of three own records
    a.write(doc("Командная Алекса"))
    a.exchange()
    # forged documents: the server names own records, links them and queues them for review
    remote = sync.get(b.conn, "team")
    batch = changes(b, remote.cursor, remote.cursor_mark)
    record = next(d for d in batch["documents"] if d["type"] == "record")
    revision = next(d for d in batch["documents"] if d["type"] == "revision")
    forged_body = {**revision["payload"], "label": {"ru": "Подделка"}}
    batch["documents"] += [
        {**record, "id": str(own[3]), "status": "rejected", "status_log": [], "folder_log": []},
        {**revision, "id": str(uuid7()), "record": str(own[3]), "n": 9, "payload": forged_body,
         "content_hash": canon.content_hash(forged_body)},
        {"type": "link", "id": str(uuid7()), "rel": "see_also", "src": str(own[0]), "dst": str(own[3]),
         "changeset": revision["changeset"], "agent": revision.get("reviewed_by") or "person:x",
         "created_at": revision["recorded_at"]},
        {"type": "review", "id": str(uuid7()), "record": str(own[3]), "revision": revision["id"], "state": "queued",
         "reason": "semantic", "created_at": revision["recorded_at"], "created_by": "person:x"},
    ]
    sync.apply_batch(b.conn, remote, batch)
    b.exchange()
    b.exchange()
    assert personal_rows(b.conn) == before
    assert SECRET not in outgoing(b)
    for record_id in own:
        assert str(record_id) not in outgoing(b)


def test_nothing_is_queued_after_connecting_with_twins(two, tmp_path):
    b, server = two["b"], two["server"]
    own = mine(b, 12)
    before = personal_rows(b.conn)
    upload(b, server, two["world"]["admin"]["agent"], tmp_path, own)
    b.exchange()
    assert pushes(b) == []
    assert b.conn.execute("SELECT count(*) FROM sync_outbox").fetchone()[0] == 0
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0
    assert sync.get(b.conn, "team").state == "in_sync"
    # each own record has a cloud row beside it: the server's id is its origin, the pair is found by id
    twins = b.conn.execute("SELECT a.origin, p.mine, p.found FROM atom a JOIN version_pair p ON p.cloud = a.id "
                           "WHERE a.crystal = %s ORDER BY a.origin", (b.crystal,)).fetchall()
    assert [t[0] for t in twins] == sorted(own)
    assert all(t[0] == t[1] and t[2] == "id" for t in twins)
    assert personal_rows(b.conn) == before
    b.exchange()                                              # and again: still nothing
    assert pushes(b) == []


def test_connect_sends_no_personal_id_or_hash(two, tmp_path):
    b, server = two["b"], two["server"]
    own = mine(b, 3)
    hashes = [r[0] for r in b.conn.execute("SELECT content_hash FROM atom_revision WHERE atom_id = ANY(%s)",
                                           (own,)).fetchall()]
    upload(b, server, two["world"]["admin"]["agent"], tmp_path, own)
    b.exchange()
    b.conn.execute("UPDATE sync_known SET confirmed = false")              # reconnect: everything unconfirmed
    b.conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL")
    b.exchange()
    sent = outgoing(b)
    assert SECRET not in sent
    for value in [str(r) for r in own] + hashes:
        assert value not in sent


def test_a_reconnect_pulls_before_it_pushes_and_queues_nothing(two):
    a, b = two["a"], two["b"]
    made = [rid(b.write(doc(f"Командная {i}"))) for i in range(3)]
    b.exchange()
    a.exchange()
    b.conn.execute("UPDATE sync_known SET confirmed = false, seq = NULL")   # remote._store after amemo remote add
    b.conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL")
    b.transport.sent.clear()
    b.exchange()
    assert pushes(b) == []
    assert b.conn.execute("SELECT count(*) FROM sync_known WHERE NOT confirmed").fetchone()[0] == 0
    assert f"{V1}/sync/changes" in [s["path"] for s in b.transport.sent]
    assert sync.summary(b.conn, b.crystal)["lost"] == 0
    assert all(b.conn.execute("SELECT 1 FROM atom WHERE id = %s", (m,)).fetchone() for m in made)


def test_whole_records_the_server_lost_stay_and_go_back_only_on_request(two):
    b, server = two["b"], two["server"]
    b.exchange()
    # a record this copy knew before reconnecting, which the restored server does not have any more
    with sync.applying(b.conn, b.crystal):
        made = records.commit(b.conn, [records.Item("atom", doc(f"Потерял сервер {SECRET}"))], agent=b.agent,
                              crystal=b.crystal)
        gone = made.revisions[0].record_id
        b.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'atom', false FROM remote",
                       (gone,))
        b.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'revision', false "
                       "FROM remote", (made.revisions[0].revision_id,))
    b.transport.sent.clear()
    b.exchange()
    assert pushes(b) == []                                   # nothing goes back by itself
    assert SECRET not in outgoing(b)
    assert sync.summary(b.conn, b.crystal)["lost"] == 1      # «есть только у вас»
    assert sync.get(b.conn, "team").state == "partial"
    sync.resend_lost(b.conn, "team", agent=b.agent, transport=b.transport)
    assert server.execute("SELECT 1 FROM atom WHERE id = %s", (gone,)).fetchone()
    assert sync.summary(b.conn, b.crystal)["lost"] == 0


# --- documents parked by an older version ---

def _park_like_before(b, server, tmp_path, admin, own):
    """What an amemo before 0059 did with twins: it parked their documents and moved on."""
    upload(b, server, admin, tmp_path, own)
    remote = sync.get(b.conn, "team")
    batch = changes(b, remote.cursor, remote.cursor_mark)
    wanted = {str(o) for o in own}
    for d in batch["documents"]:
        if (d["type"] == "record" and d["id"] in wanted) or (d["type"] == "revision" and d["record"] in wanted):
            sync._park(b.conn, remote, d, "the record exists here in another crystal: the batch is not applied",
                       batch["next"])
    rest = {**batch, "documents": [d for d in batch["documents"]
                                   if d.get("id") not in wanted and d.get("record") not in wanted]}
    sync.apply_batch(b.conn, remote, rest)
    b.conn.execute("UPDATE remote SET retry = true")             # what 0059 does for a copy with parked rows


def test_parked_twins_appear_after_upgrade(two, tmp_path):
    b, server = two["b"], two["server"]
    own = mine(b, 3)
    before = personal_rows(b.conn)
    _park_like_before(b, server, tmp_path, two["world"]["admin"]["agent"], own)
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] > 0
    b.exchange()
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0
    assert b.conn.execute("SELECT retry FROM remote").fetchone()[0] is False
    assert sorted(r[0] for r in b.conn.execute("SELECT origin FROM atom WHERE crystal = %s AND origin IS NOT NULL",
                                               (b.crystal,))) == sorted(own)
    assert personal_rows(b.conn) == before
    assert pushes(b) == []


def test_upgrade_at_the_parked_limit_recovers(two, tmp_path, monkeypatch):
    b, server = two["b"], two["server"]
    own = mine(b, 3)
    _park_like_before(b, server, tmp_path, two["world"]["admin"]["agent"], own)
    monkeypatch.setattr(sync, "PARKED_MAX", 1)                  # the copy stopped at the limit
    b.conn.execute("UPDATE remote SET sync_state = 'conflict', sync_error = 'too many parked'")
    b.exchange()
    assert sync.get(b.conn, "team").state == "in_sync"
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0


# --- purge, drop and collisions ---

def test_purge_keeps_my_row_and_every_unconfirmed_text(two, tmp_path):
    b, server = two["b"], two["server"]
    own = mine(b, 3)
    upload(b, server, two["world"]["admin"]["agent"], tmp_path, own)
    b.exchange()
    before = personal_rows(b.conn)
    sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    assert personal_rows(b.conn) == before
    # the pairs stay, without a cloud row: the next meeting finds them again
    assert b.conn.execute("SELECT count(*) FROM version_pair WHERE cloud IS NULL").fetchone()[0] == 3


def test_drop_if_held_never_touches_a_personal_row(two):
    b = two["b"]
    p = mine(b, 1)[0]
    rev = b.conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (p,)).fetchone()[0]
    before = personal_rows(b.conn)
    assert sync._drop_if_held(b.conn, sync.get(b.conn, "team"), p, rev) is False
    assert personal_rows(b.conn) == before


def test_a_server_object_with_the_id_of_a_personal_object_is_a_separate_object(two):
    b = two["b"]
    personal = uuid7()
    b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'мой.txt', now())",
                   (personal,))
    before = personal_rows(b.conn)
    remote = sync.get(b.conn, "team")
    work = sync._Apply(b.conn, remote, [])
    with sync.applying(b.conn, b.crystal):
        work.object({"type": "object", "id": str(personal), "kind": "file", "original_name": "server.txt",
                     "created_at": "2026-12-01T00:00:00+00:00", "versions": []})
        work.object({"type": "object", "id": str(personal), "kind": "file", "original_name": "server.txt",
                     "created_at": "2026-12-01T00:00:00+00:00", "versions": []})      # twice: one object
    rows = b.conn.execute("SELECT object_id, wire FROM sync_object WHERE wire = %s", (personal,)).fetchall()
    assert len(rows) == 1 and rows[0][0] != personal
    assert personal_rows(b.conn) == before


def test_one_file_may_belong_to_two_servers(two):
    b = two["b"]
    other = uuid7()
    b.conn.execute("INSERT INTO remote (id, name, url, token, crystal, state) VALUES (%s, 'second', "
                   "'https://second.example', '', %s, 'removed')", (other, uuid7()))
    obj = uuid7()
    b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'f.txt', now())",
                   (obj,))
    for remote_id in (sync.get(b.conn, "team").id, other):
        b.conn.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'local') "
                       "ON CONFLICT (object_id, remote) DO NOTHING", (obj, remote_id))
    assert b.conn.execute("SELECT count(*) FROM sync_object WHERE object_id = %s", (obj,)).fetchone()[0] == 2
