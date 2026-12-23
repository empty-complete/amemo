"""Storage and exchange of versions of one record (plan 2026-12-23-amemo-record-versions, part 2): cloud rows beside
own ones with origin, ids translated at the edge, publishing into a crystal that has the record, going home on
disconnect, a reunion after it, restore, a server at a new address."""
import random
import uuid

import pytest

from amemo import canon, crystals, remote, sync
from amemo.ids import uuid7
from amemo.sync_ids import Ids
from sync_support import doc, personal_rows, upload

pytest_plugins = ["test_team_service", "sync_support"]


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


def own(member, label):
    return rid(member.write(doc(label), crystal=None))


def twin(member, record_id):
    row = member.conn.execute("SELECT id FROM atom WHERE crystal = %s AND origin = %s",
                              (member.crystal, record_id)).fetchone()
    return row[0] if row else None


def labels(conn, record_id) -> list[str]:
    return [r[0] for r in conn.execute("SELECT payload->'label'->>'ru' FROM atom_revision WHERE atom_id = %s "
                                       "ORDER BY n", (record_id,)).fetchall()]


@pytest.fixture
def twins(two, tmp_path):
    """b's own record uploaded to the server as a bundle, then exchanged: a cloud row with origin beside it."""
    b = two["b"]
    p = own(b, "Своя запись")
    upload(b, two["server"], two["world"]["admin"]["agent"], tmp_path, [p])
    b.exchange()
    return {**two, "p": p, "t": twin(b, p)}


# --- scenario 1 ---

def test_scenario_1_own_records_uploaded_then_connected_pair_by_id(twins):
    b, p, t = twins["b"], twins["p"], twins["t"]
    assert t is not None and t != p
    assert b.conn.execute("SELECT found, cloud, wire FROM version_pair WHERE mine = %s", (p,)).fetchone() == \
        ("id", t, p)
    assert labels(b.conn, t) == ["Своя запись"]
    assert sync.get(b.conn, "team").state == "in_sync"


def test_the_same_batch_twice_makes_one_cloud_row(twins):
    b, p = twins["b"], twins["p"]
    b.conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL")
    sync.pull(b.conn, "team", b.transport)
    assert b.conn.execute("SELECT count(*) FROM atom WHERE crystal = %s AND origin = %s",
                          (b.crystal, p)).fetchone()[0] == 1
    assert b.conn.execute("SELECT count(*) FROM version_pair").fetchone()[0] == 1


def test_there_and_back_gives_the_server_hash(twins):
    b, p, t = twins["b"], twins["p"], twins["t"]
    remote_ = sync.get(b.conn, "team")
    ids = Ids(b.conn, remote_.id, remote_.crystal)
    rng = random.Random(23)
    for _ in range(50):
        refs = [f"atm:{p}", f"atm:{uuid.uuid4()}", f"ent:{p}"]
        rng.shuffle(refs)
        wire = {"kind": "document", "label": {"ru": f"см. {refs[0]} и {refs[1]}"}, "about": refs[:rng.randint(0, 3)],
                "derived_from": [f"atm:{p}"] if rng.random() < .5 else []}
        local = ids.body_in(wire)
        assert f"atm:{t}" in str(local) and f"atm:{p}" not in str(local)
        assert ids.body_out(local) == wire
        assert canon.content_hash(ids.body_out(local)) == canon.content_hash(wire)
        assert ids.wire_hash(local, canon.content_hash(local), None) == canon.content_hash(wire)


def test_an_edit_of_a_cloud_row_reaches_the_server_record_and_comes_back(twins):
    b, p, t, server = twins["b"], twins["p"], twins["t"], twins["server"]
    before = personal_rows(b.conn)
    b.write(records=[(t, 1, doc("Правка облачной"))])                   # forwarded: t goes out as p
    b.exchange()
    assert [r[0] for r in server.execute("SELECT payload->'label'->>'ru' FROM atom_revision WHERE atom_id = %s "
                                         "ORDER BY n", (p,)).fetchall()][-1] == "Правка облачной"
    assert labels(b.conn, t)[-1] == "Правка облачной"
    assert labels(b.conn, p) == ["Своя запись"]
    assert personal_rows(b.conn) == before


def test_a_cloud_record_about_the_server_record_points_to_the_cloud_row(twins):
    a, b, p, t = twins["a"], twins["b"], twins["p"], twins["t"]
    a.exchange()
    about = rid(a.write({**doc("О записи"), "about": [f"atm:{p}"]}))
    a.exchange()
    b.exchange()
    body = b.conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (about,)).fetchone()
    assert body is not None
    payload = body[0]
    assert payload["about"] == [f"atm:{t}"]
    stored = b.conn.execute("SELECT origin_hash FROM atom_revision WHERE atom_id = %s", (about,)).fetchone()[0]
    assert stored == canon.content_hash({**payload, "about": [f"atm:{p}"]})
    assert b.conn.execute("SELECT 1 FROM atom_about WHERE revision_id = (SELECT id FROM atom_current WHERE "
                          "atom_id = %s) AND about_id = %s", (about, t)).fetchone() is not None


# --- publishing into a crystal that already has the record ---

def test_publish_refuses_a_record_whose_version_is_already_there(twins):
    b, p = twins["b"], twins["p"]
    with pytest.raises(sync.SyncError) as e:
        sync.publish(b.conn, "team", [f"atm:{p}"], with_links=False, agent=b.agent)
    assert e.value.code == "version_there"
    assert b.conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (p,)).fetchone()[0] == b.personal


def test_a_published_row_the_server_already_holds_goes_back_home(two, tmp_path):
    b = two["b"]
    p = own(b, "Опубликована без сети")
    upload(b, two["server"], two["world"]["admin"]["agent"], tmp_path, [p])
    b.transport.cut = True                                             # offline: publishing only moves the row
    sync.publish(b.conn, "team", [f"atm:{p}"], with_links=False, agent=b.agent)
    b.transport.cut = False
    assert b.conn.execute("SELECT crystal FROM atom WHERE id = %s", (p,)).fetchone()[0] == b.crystal
    sync.pull(b.conn, "team", b.transport)
    assert b.conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (p,)).fetchone()[0] == b.personal
    assert labels(b.conn, p) == ["Опубликована без сети"]
    t = twin(b, p)
    assert t is not None
    assert b.conn.execute("SELECT found FROM version_pair WHERE mine = %s", (p,)).fetchone()[0] == "publish"
    b.exchange()
    assert not [s for s in b.transport.sent if s["path"].endswith("/sync/push") and str(p) in str(s["json"])]


def test_crystals_move_refuses_a_second_version(twins):
    b, p = twins["b"], twins["p"]
    with pytest.raises(crystals.CrystalError) as e:
        crystals.move(b.conn, b.crystal, [f"atm:{p}"], agent=b.agent)
    assert e.value.code == "version_there"


# --- disconnecting and meeting again (scenario 3) ---

def test_disconnect_sends_published_records_home_and_a_reunion_pairs_them(two):
    a, b = two["a"], two["b"]
    p = own(b, "Моя ветка")
    sync.publish(b.conn, "team", [f"atm:{p}"], with_links=False, agent=b.agent)
    b.exchange()
    a.exchange()
    a.write(records=[(p, 1, doc("Анна продолжила"))])
    a.exchange()
    b.exchange()
    assert labels(b.conn, p) == ["Моя ветка", "Анна продолжила"]
    done = sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    assert done["home"] == 1
    assert b.conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (p,)).fetchone()[0] == b.personal
    assert labels(b.conn, p) == ["Моя ветка", "Анна продолжила"]             # whole history, same id
    a.write(records=[(p, 2, doc("Анна, месяц спустя"))])
    a.exchange()
    before = personal_rows(b.conn)
    sync.enable(b.conn, "team", b.transport)                                # meet again
    assert personal_rows(b.conn) == before
    t = twin(b, p)
    assert labels(b.conn, t) == ["Моя ветка", "Анна продолжила", "Анна, месяц спустя"]
    assert b.conn.execute("SELECT found, cloud FROM version_pair WHERE mine = %s", (p,)).fetchone() == ("id", t)
    assert [s for s in b.transport.sent if s["path"].endswith("/sync/push")] == [] or \
        all(str(p) not in str(s["json"]) for s in b.transport.sent if s["path"].endswith("/sync/push"))


def test_disconnect_without_home_keeps_todays_behaviour(two):
    b = two["b"]
    p = own(b, "Остаётся якорем")
    sync.publish(b.conn, "team", [f"atm:{p}"], with_links=False, agent=b.agent)
    b.exchange()
    done = sync.disable(b.conn, "team", confirm=True, agent=b.agent, home=False)
    assert done["home"] == 0
    assert b.conn.execute("SELECT 1 FROM atom WHERE id = %s AND crystal::text = %s", (p, b.personal)).fetchone() is None


# --- backup and restore (crystal.mirror) ---

def test_restore_then_connect_keeps_both_versions_and_sends_nothing(twins):
    b, p, t = twins["b"], twins["p"], twins["t"]
    token, token_id, member, crystal_name = b.conn.execute(
        "SELECT token, token_id, member, crystal_name FROM remote WHERE name = 'team'").fetchone()
    assert b.conn.execute("SELECT mirror->>'url' FROM crystal WHERE id = %s", (b.crystal,)).fetchone()[0]
    # a dump has no remote row and no exchange tables (backup.NO_DATA)
    b.conn.execute("DELETE FROM remote WHERE name = 'team'")
    before = personal_rows(b.conn)
    adopted = remote.adopt(b.conn)
    assert len(adopted) == 1
    b.conn.execute("UPDATE remote SET name = 'team' WHERE name = %s", (adopted[0],))
    row = b.conn.execute("SELECT sync, sync_state, token FROM remote WHERE name = 'team'").fetchone()
    assert row == (False, "detached", "")
    with pytest.raises(Exception, match="already on the team server"), sync.local_writes(b.conn):
        b.conn.execute("UPDATE atom SET status = 'rejected' WHERE id = %s", (t,))   # guarded again
    url = b.conn.execute("SELECT url FROM remote WHERE name = 'team'").fetchone()[0]
    assert remote.taken(b.conn, url, b.crystal) is None
    remote._store(b.conn, url, {"token": token, "token_id": token_id,
                                "crystal": {"id": str(b.crystal), "name": crystal_name},
                                "member": {"uid": str(member), "role": "member"}}, None)
    b.transport.sent.clear()
    b.exchange()
    assert [s for s in b.transport.sent if s["path"].endswith("/sync/push")] == []
    assert sync.get(b.conn, "team").state == "in_sync"
    assert b.conn.execute("SELECT count(*) FROM sync_known WHERE NOT confirmed").fetchone()[0] == 0
    assert twin(b, p) == t
    assert personal_rows(b.conn) == before


# --- a server at a new address ---

def test_a_server_at_a_new_address_needs_the_question_and_a_stopped_copy(twins):
    b = twins["b"]
    assert remote.taken(b.conn, "https://moved.example", b.crystal) is not None
    assert remote.taken(b.conn, "https://moved.example", b.crystal, moved=True) is not None   # still exchanging
    b.conn.execute("UPDATE remote SET sync = false, sync_state = 'detached' WHERE name = 'team'")
    assert remote.taken(b.conn, "https://moved.example", b.crystal) is not None
    assert remote.taken(b.conn, "https://moved.example", b.crystal, moved=True) is None


def test_a_records_parked_document_applies_after_the_unit_is_answered(two):
    b = two["b"]
    p = own(b, "Ждёт ответа")
    r = sync.get(b.conn, "team")
    work = sync._Apply(b.conn, r, [])
    with sync.local_writes(b.conn):
        crystals.move(b.conn, b.crystal, [f"atm:{p}"], agent=b.agent)
    b.conn.execute("INSERT INTO sync_outbox (id, remote, changeset, agent, records, revisions, links, state) "
                   "SELECT %s, %s, changeset_id, %s, ARRAY[%s::uuid], ARRAY[id], '{}', 'sent' FROM atom_current "
                   "WHERE atom_id = %s", (uuid7(), r.id, b.agent, p, p))
    with pytest.raises(sync.SyncError, match="has not answered"), sync.applying(b.conn, b.crystal):
        work._move_back(p)
