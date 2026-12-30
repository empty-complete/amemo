"""The life of a copy around versions of one record (review 2 of parts 2 and 4a, findings life-* and the ones fixed
with them): retrying parked documents, going home through a merged crystal or past a taken key, a former copy that
becomes a cloud copy again only by the person's connection."""
import uuid

import pytest

from amemo import api, crystals, folders, remote, sync, team
from amemo.ontology import exchange as ontology_exchange
from sync_support import doc, personal_rows, publish, upload
from test_versions_safety import _park_like_before, mine

pytest_plugins = ["test_team_service", "sync_support"]

URL = "http://127.0.0.1:8767"


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


def own(member, label, crystal=None, **extra):
    return rid(member.write(doc(label, **extra), crystal=crystal))


def where(conn, record_id) -> str | None:
    row = conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (record_id,)).fetchone()
    return row[0] if row else None


def folder_of(conn, record_id) -> str | None:
    return conn.execute("SELECT folder FROM atom WHERE id = %s", (record_id,)).fetchone()[0]


def pushes(member):
    return [s for s in member.transport.sent if s["path"].endswith("/sync/push")]


# --- life-1: a retry of parked documents does not ask for the ontology again ---

def test_parked_documents_retry_on_a_crystal_with_its_own_ontology(two, tmp_path, monkeypatch):
    b, server = two["b"], two["server"]
    own_ = mine(b, 2)
    _park_like_before(b, server, tmp_path, two["world"]["admin"]["agent"], own_)
    # the crystal's schema is not one of the pins an older server could not send (research, own kinds)
    monkeypatch.setattr(ontology_exchange, "_legacy_pins", lambda: frozenset())
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] > 0
    sync.retry_parked(b.conn, sync.get(b.conn, "team"))
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0
    assert b.conn.execute("SELECT retry FROM remote").fetchone()[0] is False


def test_restart_clears_the_retry_flag(two):
    b = two["b"]
    b.conn.execute("UPDATE remote SET retry = true")
    sync.restart(b.conn, sync.get(b.conn, "team"))
    assert b.conn.execute("SELECT retry FROM remote").fetchone()[0] is False


# --- life-3: home through a merged crystal ---

def test_a_record_from_a_merged_crystal_goes_home_to_the_crystal_it_was_merged_into(two):
    b = two["b"]
    lab = crystals.create(b.conn, "Лаборатория", agent=b.agent)["id"]
    p = own(b, "Из лаборатории", crystal=lab)
    publish(b, [p])
    b.exchange()
    crystals.merge(b.conn, lab, b.personal, agent=b.agent)
    plan = sync.plan(b.conn, "team", "disable")
    assert plan["home"] == 1 and plan["move_required"] is False
    done = sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    assert done["home"] == 1
    assert where(b.conn, p) == b.personal


# --- a20: the own folder comes home with the record ---

@pytest.mark.parametrize(("folder", "by_a19", "home"), [
    ("Мой дневник", False, "Мой дневник"),
    ("Мой дневник", True, "Мой дневник"),        # 0.1.0a19 kept no folder in the move: the journal of folders knows it
    (None, False, "Проекты")])                   # no own folder: the one of the cloud crystal stays
def test_a_record_comes_home_into_its_own_folder(two, folder, by_a19, home):
    b = two["b"]
    p = own(b, "Из дневника")
    if folder is not None:
        api.record_folder(b.conn, f"atm:{p}", folder, agent=b.agent)
    publish(b, [p])
    if by_a19:
        b.conn.execute("INSERT INTO crystal_log (agent, action, crystal, source, atom_id) VALUES (%s, 'move', %s, %s, "
                       "%s)", (b.agent, b.crystal, b.personal, p))
    b.exchange()
    api.record_folder(two["server"], f"atm:{p}", "Проекты", agent=two["world"]["admin"]["agent"])
    b.exchange()
    assert folder_of(b.conn, p) == "Проекты"
    sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    assert (where(b.conn, p), folder_of(b.conn, p)) == (b.personal, home)
    # the return is one honest row of the journal, and no row when nothing changed
    returned = b.conn.execute("SELECT folder_to, agent FROM folder_log WHERE record_id = %s "
                              "AND folder_from = 'Проекты'", (p,)).fetchall()
    assert returned == ([(folder, b.agent)] if folder else [])


def test_a_record_the_server_already_has_goes_home_and_its_gone_folder_is_the_persons(two, tmp_path):
    """The exchange brings the record back (_move_back). Its folder was deleted meanwhile and is made again under the
    name of the person: a folder of the exchange would count as one of the server, and its name could leave."""
    b = two["b"]
    p = own(b, "Опубликована без сети")
    upload(b, two["server"], two["world"]["admin"]["agent"], tmp_path, [p])
    api.record_folder(b.conn, f"atm:{p}", "Мой дневник", agent=b.agent)
    b.transport.cut = True
    publish(b, [p])
    folders.delete(b.conn, "Мой дневник")
    b.transport.cut = False
    b.exchange()
    assert (where(b.conn, p), folder_of(b.conn, p)) == (b.personal, "Мой дневник")
    assert b.conn.execute("SELECT created_by FROM folder WHERE path = 'Мой дневник'").fetchone()[0] == b.agent
    with pytest.raises(folders.FolderError):
        api._cloud_folder_allowed(b.conn, sync.get(b.conn, "team"), "Мой дневник")


@pytest.mark.parametrize("way", ["merge", "rejoin"])
def test_a_published_record_leaves_a_former_copy_into_its_own_folder(two, way):
    b = two["b"]
    p, filed = own(b, "Из дневника"), own(b, "Разложена после отключения")
    # a personal note refers to both, so they stay in the copy when synchronisation is turned off
    b.write(doc("Моя заметка", ref="@n"), links=[{"rel": "see_also", "src": "@n", "dst": f"atm:{record}"}
                                                 for record in (p, filed)], crystal=None)
    for record in (p, filed):
        api.record_folder(b.conn, f"atm:{record}", "Мой дневник", agent=b.agent)
    publish(b, [p, filed])
    b.exchange()
    sync.disable(b.conn, "team", confirm=True, agent=b.agent, home=False)
    b.conn.execute("DELETE FROM remote WHERE name = 'team'")
    api.record_folder(b.conn, f"atm:{filed}", "Новое место", agent=b.agent)
    assert where(b.conn, p) == where(b.conn, filed) == str(b.crystal) and folder_of(b.conn, p) is None
    if way == "merge":
        crystals.merge(b.conn, b.crystal, b.personal, agent=b.agent)
    else:
        remote._rejoin(b.conn, b.crystal, agent=b.agent)
    assert where(b.conn, p) != str(b.crystal) and folder_of(b.conn, p) == "Мой дневник"
    assert folder_of(b.conn, filed) == "Новое место"                   # given after the copy was left: it stays


# --- life-5, exchange-11, exchange-12: a key taken at home is left off ---

def test_disconnect_with_a_key_taken_at_home_brings_the_record_back_without_it(two):
    b = two["b"]
    p = own(b, "Регламент", key="rules_1")
    publish(b, [p])
    b.exchange()
    other = own(b, "Новый регламент", key="rules_1")
    done = sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    assert done["home"] == 1
    assert len(done["notes"]) == 1 and "rules_1" in done["notes"][0]
    assert b.conn.execute("SELECT crystal::text, key FROM atom WHERE id = %s", (p,)).fetchone() == (b.personal, None)
    assert b.conn.execute("SELECT key FROM atom WHERE id = %s", (other,)).fetchone()[0] == "rules_1"
    assert b.conn.execute("SELECT payload->>'key' FROM atom_current WHERE atom_id = %s", (p,)).fetchone()[0] == \
        "rules_1"                                                            # the text keeps it


def test_a_record_going_home_past_a_taken_key_does_not_stop_the_exchange(two, tmp_path):
    b = two["b"]
    p = own(b, "Опубликована без сети", key="rules_2")
    upload(b, two["server"], two["world"]["admin"]["agent"], tmp_path, [p])
    b.transport.cut = True
    publish(b, [p])
    b.transport.cut = False
    own(b, "Заняла ключ", key="rules_2")
    b.exchange()
    assert where(b.conn, p) == b.personal
    assert b.conn.execute("SELECT key FROM atom WHERE id = %s", (p,)).fetchone()[0] is None
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0
    assert sync.get(b.conn, "team").state == "in_sync"


# --- life-13: the plan counts what disable counts ---

def test_the_plan_does_not_ask_for_a_crystal_for_records_that_go_home(two):
    b = two["b"]
    p = own(b, "Ушла без сети")
    b.transport.cut = True
    publish(b, [p])
    plan = sync.plan(b.conn, "team", "disable")
    assert (plan["unsent_count"], plan["move_required"], plan["home"]) == (0, False, 1)


# --- life-7, privacy-5, life-6, life-15: a former copy becomes a copy again only by the person ---

def _leave(member, monkeypatch):
    """A copy left without its connection row: synchronisation off, then the row forgotten (what remote.remove did
    for an empty copy before it kept the row; it still does when the crystal is not on this device). The crystal
    stays with mirror, marked left."""
    sync.disable(member.conn, "team", confirm=True, agent=member.agent)
    monkeypatch.setattr(remote, "_request", lambda *args, **kw: {})
    assert remote.remove(member.conn, "team")["copy_kept"] is False
    member.conn.execute("UPDATE crystal SET mirror = mirror || '{\"left\": true}'::jsonb WHERE id = %s",
                        (member.crystal,))
    member.conn.execute("DELETE FROM remote WHERE name = 'team'")


def test_a_preview_changes_nothing_for_a_disconnected_copy(two, monkeypatch):
    b, server = two["b"], two["server"]
    sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    monkeypatch.setattr(remote, "_request", lambda *args, **kw: {})
    remote.remove(b.conn, "team")
    before = b.conn.execute("SELECT name, sync, sync_state, state FROM remote").fetchall()
    code, _ = _join(b, server, monkeypatch)
    seen = remote.preview(b.conn, URL, code)
    assert seen["detached"] is True and seen["connected"] is False
    assert b.conn.execute("SELECT name, sync, sync_state, state FROM remote").fetchall() == before


def _join(member, server, monkeypatch):
    code = team.invite(server, member=member.uid)["code"]
    joined = {}

    def request(method, url, *, body=None, token=None, opener=None):
        if url.endswith("/join/preview"):
            return team.preview(server, body["code"])
        joined.update(team.join(server, body["code"], name=body["name"], uid=body["uid"], device=body["device"]))
        return joined

    monkeypatch.setattr(remote, "_request", request)
    return code, joined


def test_a_former_copy_stays_personal_after_a_preview_and_a_restore(two, monkeypatch):
    b, server = two["b"], two["server"]
    _leave(b, monkeypatch)
    assert b.conn.execute("SELECT mirror->>'left' FROM crystal WHERE id = %s", (b.crystal,)).fetchone()[0] == "true"
    note = own(b, "Своя заметка в бывшей копии", crystal=b.crystal)
    code, _ = _join(b, server, monkeypatch)
    seen = remote.preview(b.conn, URL, code)
    assert seen["detached"] is True and seen["connected"] is False
    assert remote.adopt(b.conn) == []                                     # what a restore runs
    assert b.conn.execute("SELECT count(*) FROM remote").fetchone()[0] == 0
    b.write(records=[(note, 1, doc("Правка своей заметки"))], crystal=b.crystal)
    assert b.conn.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (note,)).fetchone()[0] == 2


def test_connecting_a_former_copy_again_keeps_own_notes_own(two, monkeypatch):
    b, server = two["b"], two["server"]
    _leave(b, monkeypatch)
    note = own(b, "Написана после отключения", crystal=b.crystal)
    code, joined = _join(b, server, monkeypatch)
    remote.add(b.conn, URL, code, agent=b.agent)
    b.conn.execute("UPDATE remote SET name = 'team' WHERE crystal = %s", (b.crystal,))
    b.transport.token = joined["token"]
    home = where(b.conn, note)
    assert home != str(b.crystal)                                         # a personal crystal of the same name
    assert b.conn.execute("SELECT 1 FROM remote WHERE crystal::text = %s", (home,)).fetchone() is None
    b.transport.sent.clear()
    b.exchange()
    assert sync.get(b.conn, "team").state == "in_sync"
    assert pushes(b) == []
    assert sync.lost_records(b.conn, sync.get(b.conn, "team")) == []
    b.write(records=[(note, 1, doc("Всё ещё своя"))], crystal=home)


def test_a_merged_former_copy_comes_back_active_when_connected_again(two, monkeypatch):
    b, server = two["b"], two["server"]
    _leave(b, monkeypatch)
    crystals.merge(b.conn, b.crystal, b.personal, agent=b.agent)
    code, joined = _join(b, server, monkeypatch)
    remote.add(b.conn, URL, code, agent=b.agent)
    b.conn.execute("UPDATE remote SET name = 'team' WHERE crystal = %s", (b.crystal,))
    b.transport.token = joined["token"]
    assert b.conn.execute("SELECT retired_at, merged_into FROM crystal WHERE id = %s",
                          (b.crystal,)).fetchone() == (None, None)
    before = personal_rows(b.conn)
    b.exchange()
    assert sync.get(b.conn, "team").state == "in_sync"
    assert personal_rows(b.conn) == before


def test_a_preview_of_a_copy_with_synchronisation_off_says_detached(two, monkeypatch):
    b, server = two["b"], two["server"]
    sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    code, _ = _join(b, server, monkeypatch)
    seen = remote.preview(b.conn, URL, code)
    assert seen["detached"] is True and seen["connected"] is False


# --- life-8, exchange-9: what the server confirmed is never sent again as new ---

def test_an_anchor_kept_by_turning_off_stays_known_and_is_not_sent_as_new(two):
    a, b = two["a"], two["b"]
    z = rid(a.write(doc("Запись Анны")))
    a.exchange()
    b.exchange()
    b.write(doc("Моя заметка", ref="@n"), links=[{"rel": "see_also", "src": "@n", "dst": f"atm:{z}"}], crystal=None)
    sync.disable(b.conn, "team", confirm=True, agent=b.agent)
    assert where(b.conn, z) == str(b.crystal)                              # an anchor of the personal note
    assert b.conn.execute("SELECT confirmed FROM sync_known WHERE ref = %s", (z,)).fetchone() == (False,)
    r = sync.get(b.conn, "team")
    assert z not in sync._unsent(b.conn, r)[0]
    assert sync.plan(b.conn, "team", "disable")["unsent_count"] == 0
    b.transport.sent.clear()
    sync.enable(b.conn, "team", b.transport)
    b.exchange()
    assert not [s for s in pushes(b) if str(z) in str(s["json"])]
    assert b.conn.execute("SELECT confirmed FROM sync_known WHERE ref = %s", (z,)).fetchone() == (True,)


def test_nothing_counts_as_lost_until_the_full_read_has_reached_the_end(two):
    a, b = two["a"], two["b"]
    for i in range(3):
        a.write(doc(f"Запись {i}"))
    a.exchange()
    b.exchange()
    r = sync.get(b.conn, "team")
    sync.restart(b.conn, r)
    batch = b.transport.request("GET", "/api/v1/sync/changes", params={"after": 0, "limit": 1}).json()
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch)              # one page of the new read
    r = sync.get(b.conn, "team")
    assert r.cursor > 0
    assert sync.lost_records(b.conn, r) == []
    sync.pull(b.conn, "team", b.transport)
    assert b.conn.execute("SELECT complete FROM remote").fetchone()[0] is True
    assert sync.lost_records(b.conn, sync.get(b.conn, "team")) == []


# --- exchange-2, privacy-7, life-14: parked while the unit waited, applied after the answer ---

def test_a_lost_answer_to_a_publishing_leaves_nothing_parked(two):
    b = two["b"]
    p = own(b, "Опубликована, ответ потерялся")
    publish(b, [p])
    b.transport.drop_answer = 1
    with pytest.raises(sync.SyncError):
        b.exchange()
    b.exchange()
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0
    assert sync.get(b.conn, "team").state == "in_sync"
    assert where(b.conn, p) == str(b.crystal)


# --- life-12, exchange-10: a link the server lost is shown and sent again by the click ---

def test_a_link_the_server_lost_is_shown_and_sent_again_only_on_request(two):
    a, server = two["a"], two["server"]
    x = rid(a.write(doc("Икс")))
    y = rid(a.write(doc("Игрек")))
    a.exchange()
    from amemo import records
    # a link made after the server's last backup: its own changeset, which the restored server does not have either;
    # the copy knew it as the server's (unconfirmed, as after a restart of reading)
    with sync.applying(a.conn, a.crystal):
        records.commit(a.conn, [], [{"rel": "see_also", "src": f"atm:{x}", "dst": f"atm:{y}"}], agent=a.agent)
    link = a.conn.execute("SELECT id FROM link WHERE src_atom = %s AND retired_at IS NULL", (x,)).fetchone()[0]
    a.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'link', false FROM remote",
                   (link,))
    a.exchange()
    on_server = "SELECT count(*) FROM link WHERE src_atom = %s AND retired_at IS NULL"
    assert server.execute(on_server, (x,)).fetchone()[0] == 0              # not sent by itself
    r = sync.get(a.conn, "team")
    assert sync.lost_links(a.conn, r) == [link]
    assert sync.summary(a.conn, a.crystal)["lost"] == 1
    assert {s["ref"]: s["state"] for s in sync.record_states(a.conn, a.crystal)}.get(f"atm:{x}") == "lost"
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert done["resent"] == [f"atm:{x}"]
    assert server.execute(on_server, (x,)).fetchone()[0] == 1
    assert sync.lost_links(a.conn, sync.get(a.conn, "team")) == []
    assert sync.get(a.conn, "team").state == "in_sync"


# --- exchange-8, life-10, privacy-6: the files of a copy keep their ids after a restore ---

def test_a_restore_keeps_the_server_ids_of_the_files_of_the_copy(two):
    from amemo.ids import uuid7
    from amemo.sync_ids import Ids

    b = two["b"]
    mine_, cloud = uuid7(), uuid7()
    for object_id, name in ((mine_, "мой.txt"), (cloud, "server.txt")):
        b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', %s, now())",
                       (object_id, name))
    r = sync.get(b.conn, "team")
    # a server file whose id is a personal file here: a separate object with wire = the server's id
    b.conn.execute("INSERT INTO sync_object (object_id, remote, origin, wire) VALUES (%s, %s, 'pulled', %s)",
                   (cloud, r.id, mine_))
    assert b.conn.execute("SELECT wire, origin FROM mirror_object WHERE crystal = %s AND object_id = %s",
                          (b.crystal, cloud)).fetchone() == (mine_, "pulled")
    # a dump: no connection and no exchange tables, mirror_object stays
    b.conn.execute("ALTER TABLE sync_object DISABLE TRIGGER sync_object_mirror")
    b.conn.execute("DELETE FROM sync_object")
    b.conn.execute("ALTER TABLE sync_object ENABLE TRIGGER sync_object_mirror")
    b.conn.execute("DELETE FROM remote")
    [name] = remote.adopt(b.conn)
    r = sync.get(b.conn, name)
    assert Ids(b.conn, r.id, r.crystal).object_wire(cloud) == mine_
    assert Ids(b.conn, r.id, r.crystal).object(mine_) == cloud


# --- exchange-13: a document that fails forgets the local id it chose ---

def test_a_failed_twin_does_not_leave_a_dead_id_in_another_text(two, tmp_path, monkeypatch):
    import psycopg

    a, b = two["a"], two["b"]
    p = own(b, "Своя, потом на сервере")
    upload(b, two["server"], two["world"]["admin"]["agent"], tmp_path, [p])
    r_id = rid(a.write(doc(f"см. atm:{p}")))
    a.exchange()
    original = sync._Apply.record

    def failing(self, d):
        if d.get("id") == str(p):
            self.ids.new_record(p)                                   # the local id is chosen, then it fails
            raise psycopg.errors.DataError("a kind this version does not know")
        return original(self, d)

    monkeypatch.setattr(sync._Apply, "record", failing)
    b.exchange()
    cloud_r = b.conn.execute("SELECT id FROM atom WHERE crystal = %s AND coalesce(origin, id) = %s",
                             (b.crystal, r_id)).fetchone()[0]
    label = b.conn.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                           (cloud_r,)).fetchone()[0]
    assert label == f"см. atm:{p}"


# --- exchange-5: a document is found by its wire id through an index ---

@pytest.mark.parametrize("sql", [
    "SELECT 1 FROM atom_revision r JOIN atom a ON a.id = r.atom_id WHERE a.crystal = %s AND coalesce(r.origin, r.id) = %s",
    "SELECT id FROM link WHERE %s IS NOT NULL AND coalesce(origin, id) = %s",
    "SELECT id FROM review_item WHERE %s IS NOT NULL AND coalesce(origin, id) = %s",
])
def test_wire_id_lookups_use_an_index(two, sql):
    from amemo.ids import uuid7

    b = two["b"]
    with b.conn.transaction():
        b.conn.execute("SET LOCAL enable_seqscan = off")
        plan = "\n".join(r[0] for r in b.conn.execute("EXPLAIN " + sql, (b.crystal, uuid7())).fetchall())
    assert "_wire" in plan, plan


# --- exchange-6: a link that ends on a personal row can be retired by the server ---

def test_the_server_retires_a_link_to_a_record_with_a_version_here(two, tmp_path):
    from amemo import records

    b, server = two["b"], two["server"]
    p = own(b, "Есть и в облаке")
    upload(b, server, two["world"]["admin"]["agent"], tmp_path, [p])
    b.exchange()
    r = rid(b.write(doc("Ссылается на свою", ref="@r"), links=[{"rel": "see_also", "src": "@r", "dst": f"atm:{p}"}],
                    crystal=None))
    publish(b, [r])
    b.exchange()
    link = b.conn.execute("SELECT id FROM link WHERE src_atom = %s", (r,)).fetchone()[0]
    on_server = server.execute("SELECT id FROM link WHERE coalesce(origin, id) = %s OR id = %s",
                               (link, link)).fetchone()[0]
    records.retire_link(server, on_server, agent=two["world"]["admin"]["agent"], reason="не нужна")
    b.exchange()
    assert b.conn.execute("SELECT retired_at IS NOT NULL FROM link WHERE id = %s", (link,)).fetchone()[0] is True
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0
    assert sync.get(b.conn, "team").state == "in_sync"


# --- exchange-7: a server review item names the cloud row, and a pair across crystals is refused ---

def test_a_duplicate_pair_from_the_server_names_the_cloud_row(two, tmp_path):
    from amemo import api

    b = two["b"]
    p = own(b, "Своя и облачная")
    upload(b, two["server"], two["world"]["admin"]["agent"], tmp_path, [p])
    b.exchange()
    t = b.conn.execute("SELECT id FROM atom WHERE crystal = %s AND origin = %s", (b.crystal, p)).fetchone()[0]
    work = sync._Apply(b.conn, sync.get(b.conn, "team"), [])
    got = work._details(t, {"details": {"pair": f"atm:{p}", "score": 0.9}})
    assert got == {"pair": f"atm:{t}", "score": 0.9}
    with pytest.raises(api.Conflict) as e:
        api.mark_distinct(b.conn, a=f"atm:{p}", b=f"atm:{t}", agent=b.agent)
    assert e.value.code == "different_crystals"
    with pytest.raises(api.Conflict):
        api.merge_records(b.conn, survivor=f"atm:{t}", retired=f"atm:{p}", agent=b.agent)


# --- exchange-14: the cached news names the cloud row of a twin ---

def test_cached_news_names_the_cloud_row(two, tmp_path):
    import json

    b = two["b"]
    p = own(b, "Новость о близнеце")
    upload(b, two["server"], two["world"]["admin"]["agent"], tmp_path, [p])
    b.exchange()
    t = b.conn.execute("SELECT id FROM atom WHERE crystal = %s AND origin = %s", (b.crystal, p)).fetchone()[0]

    class News:
        def request(self, method, path, **kw):
            body = {"unread": 1, "events": [{"ref": f"atm:{p}", "kind": "edited"}], "cursor": None}
            return sync.Answer(200, json.dumps(body).encode())

    cached = sync.refresh_news(b.conn, sync.get(b.conn, "team"), News())
    assert cached["events"][0]["ref"] == f"atm:{t}"
    stored = b.conn.execute("SELECT news FROM remote WHERE name = 'team'").fetchone()[0]
    assert stored["events"][0]["ref"] == f"atm:{t}"


# --- privacy-3: the server does not learn which files are here ---

def test_a_file_is_copied_locally_only_from_a_file_this_server_may_know(two):
    from amemo.ids import uuid7

    b = two["b"]
    r = sync.get(b.conn, "team")
    personal, cloud = uuid7(), uuid7()
    digest = "sha256:" + "a" * 64
    for object_id in (personal, cloud):
        b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'f.txt', now())",
                       (object_id,))
    b.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                   "VALUES (%s, 'file', 1, %s, 1, now())", (personal, digest))
    b.conn.execute("INSERT INTO sync_object (object_id, remote, origin) VALUES (%s, %s, 'pulled')", (cloud, r.id))

    # lit-1: fetch_files skips a version whose bytes locate finds among these objects (a copy or the file in place)
    assert sync._kin(b.conn, cloud, digest, r.id) == []                           # a personal file: downloaded
    b.conn.execute("UPDATE sync_object SET wire = %s WHERE object_id = %s", (personal, cloud))
    assert sync._kin(b.conn, cloud, digest, r.id) == [personal]                   # its own pair


# --- privacy-9: a server renames only the people it introduced ---

def test_a_server_names_only_the_people_it_introduced(two):
    from amemo.ids import uuid7

    b = two["b"]
    known, new = uuid7(), uuid7()
    b.conn.execute("INSERT INTO person (uid, name) VALUES (%s, 'Анна')", (known,))     # from the own base
    work = sync._Apply(b.conn, sync.get(b.conn, "team"), [])
    with sync.applying(b.conn, b.crystal):
        work.person({"uid": str(known), "name": "Кто-то другой"})
        work.person({"uid": str(new), "name": "Боря"})
        work.person({"uid": str(new), "name": "Борис"})
    names = dict(b.conn.execute("SELECT uid, name FROM person WHERE uid = ANY(%s)", ([known, new],)).fetchall())
    assert names == {known: "Анна", new: "Борис"}
