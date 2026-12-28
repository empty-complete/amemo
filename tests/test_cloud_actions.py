"""Every action the app offers on a record of a cloud crystal reaches the server or is done at home, never refused by
the guard in silence (audit of 2026-12-25, part «cloud»). Through the person's own service (HTTP), with the guard's
mode never set by hand: a record the server knows goes through sync.forward and the copy catches up, an unsent one
is written at home under sync.local_writes, without a connection nothing changes at home."""
import ast
import re
import uuid
from pathlib import Path

import pytest

from amemo import api, crystals, mine, sync
from sync_support import doc, outgoing, publish
from test_mine import inspection
from test_sync_service import PERSON, V1

pytest_plugins = ["test_team_service", "sync_support", "test_sync_service"]   # the fixture member_app

FOLDER = "Проекты"
DIARY = "Мой дневник"               # a folder of the personal crystal: its name never leaves


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


def folder_of(conn, record_id):
    return conn.execute("SELECT folder FROM atom WHERE id = %s", (record_id,)).fetchone()[0]


def known_record_in_a_folder(two) -> uuid.UUID:
    """A record of the cloud crystal that the server filed into FOLDER, so the crystal has that folder here."""
    a, server, admin = two["a"], two["server"], two["world"]["admin"]["agent"]
    filed = rid(a.write(doc("Уже в папке")))
    a.exchange()
    api.record_folder(server, f"atm:{filed}", FOLDER, agent=admin)
    a.exchange()
    assert folder_of(a.conn, filed) == FOLDER
    return filed


# --- cloud-record-actions-local ---

def test_a_known_cloud_record_is_filed_on_the_server(member_app, two):
    a, server = two["a"], two["server"]
    known_record_in_a_folder(two)
    record = rid(a.write(doc("Знает сервер")))
    a.exchange()
    moved = member_app.patch(f"{V1}/records/atm:{record}/folder", json={"folder": FOLDER}, headers=PERSON)
    assert moved.status_code == 200, moved.text
    assert folder_of(server, record) == FOLDER and folder_of(a.conn, record) == FOLDER


def test_an_unsent_cloud_record_is_filed_at_home(member_app, two):
    a = two["a"]
    known_record_in_a_folder(two)
    a.transport.cut = True
    record = rid(a.write(doc("Не отправлена")))
    moved = member_app.post(f"{V1}/records/move", json={"refs": [f"atm:{record}"], "folder": FOLDER}, headers=PERSON)
    assert moved.status_code == 200, moved.text
    assert moved.json()["moved"][0]["done"] == "here" and folder_of(a.conn, record) == FOLDER


def moves(member) -> list[dict]:
    return [s for s in member.transport.sent if s["path"] == "/api/v1/records/move"]


def filed_before_the_exchange(member_app, a) -> uuid.UUID:
    """A new record of the cloud crystal, written and filed into FOLDER while there is no connection."""
    a.transport.cut = True
    record = rid(a.write(doc("Новая, уже в папке")))
    moved = member_app.post(f"{V1}/records/move", json={"refs": [f"atm:{record}"], "folder": FOLDER}, headers=PERSON)
    assert moved.status_code == 200, moved.text
    a.transport.cut = False
    return record


def test_a_new_record_keeps_its_folder_when_it_is_sent(member_app, two):
    a, b, server = two["a"], two["b"], two["server"]
    known_record_in_a_folder(two)
    record = filed_before_the_exchange(member_app, a)
    a.exchange()
    assert folder_of(a.conn, record) == FOLDER and folder_of(server, record) == FOLDER
    b.exchange()
    assert folder_of(b.conn, record) == FOLDER
    a.exchange()
    assert len(moves(a)) == 1                                        # told once


def test_the_folder_waits_at_home_until_the_server_answers(member_app, two, monkeypatch):
    a, server = two["a"], two["server"]
    known_record_in_a_folder(two)
    record = filed_before_the_exchange(member_app, a)
    real = a.transport.request

    def lost(method, path, **kw):
        if path == "/api/v1/records/move":
            raise sync.TransportError("the test cut the connection")
        return real(method, path, **kw)

    monkeypatch.setattr(a.transport, "request", lost)
    with pytest.raises(sync.SyncError):
        a.exchange()
    assert folder_of(a.conn, record) == FOLDER and folder_of(server, record) is None
    monkeypatch.setattr(a.transport, "request", real)
    a.exchange()
    assert folder_of(a.conn, record) == FOLDER and folder_of(server, record) == FOLDER


def test_a_move_between_the_acceptance_and_the_first_page_is_not_undone(member_app, two, monkeypatch):
    """The record is accepted with its first folder and the page is lost; the person moves it out of all folders. The
    next exchange must not send the first folder again."""
    a, server = two["a"], two["server"]
    known_record_in_a_folder(two)
    record = filed_before_the_exchange(member_app, a)
    real = a.transport.request

    def lost(method, path, **kw):
        if path == "/api/v1/sync/changes":
            raise sync.TransportError("the test cut the connection")
        return real(method, path, **kw)

    monkeypatch.setattr(a.transport, "request", lost)
    with pytest.raises(sync.SyncError):
        a.exchange()
    assert folder_of(server, record) == FOLDER
    monkeypatch.setattr(a.transport, "request", real)
    moved = member_app.post(f"{V1}/records/move", json={"refs": [f"atm:{record}"], "folder": None}, headers=PERSON)
    assert moved.status_code == 200 and moved.json()["moved"][0]["done"] == "server", moved.text
    a.exchange()
    assert folder_of(server, record) is None and folder_of(a.conn, record) is None


def test_a_folder_gone_from_the_server_does_not_stop_the_exchange(member_app, two, monkeypatch):
    a, server = two["a"], two["server"]
    known_record_in_a_folder(two)
    record = filed_before_the_exchange(member_app, a)
    real = a.transport.request

    def gone(method, path, **kw):
        if path == "/api/v1/records/move":
            return sync.Answer(404, b'{"code": "folder_not_found"}', "application/problem+json")
        return real(method, path, **kw)

    monkeypatch.setattr(a.transport, "request", gone)
    a.exchange()
    assert sync.get(a.conn, "team").state == "in_sync"
    assert folder_of(a.conn, record) is None and folder_of(server, record) is None


def test_the_folder_of_the_personal_crystal_does_not_leave_with_a_published_record(two):
    a = two["a"]
    record, plain = rid(a.write(doc("Из дневника"), crystal=None)), rid(a.write(doc("Без папки"), crystal=None))
    unfiled = sync.publish_preview(a.conn, a.name, [f"atm:{record}"])
    api.record_folder(a.conn, f"atm:{record}", DIARY, agent=a.agent)
    # the window names the folder among what stays; the digest is of what leaves, so it is the same
    preview = sync.publish_preview(a.conn, a.name, [f"atm:{record}", f"atm:{plain}"])
    stays = {i["record"]: "folder" in i["removed"] for i in preview["outgoing"]}
    assert stays == {f"atm:{record}": True, f"atm:{plain}": False}
    assert sync.publish_preview(a.conn, a.name, [f"atm:{record}"])["digest"] == unfiled["digest"]
    publish(a, [record])
    assert folder_of(a.conn, record) is None
    assert a.conn.execute("SELECT detail FROM crystal_log WHERE atom_id = %s AND crystal = %s",
                          (record, a.crystal)).fetchall() == [({"folder": DIARY},)]
    a.exchange()
    assert moves(a) == [] and DIARY not in outgoing(a)


def test_a_kind_the_cloud_crystal_lacks_is_named_before_the_click(two):
    """An own kind works in the own crystals at once; the kinds of a cloud crystal are its server's."""
    a = two["a"]
    mine.put(a.conn, "walk", inspection(), agent=a.agent)
    record = rid(a.write({"kind": "walk", "label": {"ru": "Обход мачты"}, "summary_plain": {"ru": "Обход мачты"},
                          "basis": "author"}, crystal=None))
    for send in (lambda: sync.publish_preview(a.conn, a.name, [f"atm:{record}"]),
                 lambda: sync.publish(a.conn, a.name, [f"atm:{record}"], with_links=False, agent=a.agent,
                                      digest="0" * 64)):
        with pytest.raises(crystals.CrystalError) as e:
            send()
        assert e.value.code == "kind_missing" and e.value.extra == {
            "crystal": crystals.get(a.conn, a.crystal)["name"], "kind": "walk", "kind_label": inspection()["label"]}
    [home] = crystals.of_records(a.conn, [f"atm:{record}"]).values()
    assert home["id"] == a.personal


def test_a_published_record_taken_back_by_hand_lies_in_its_own_folder_again(member_app, two):
    a = two["a"]
    record = rid(a.write(doc("Вернётся"), crystal=None))
    api.record_folder(a.conn, f"atm:{record}", DIARY, agent=a.agent)
    a.transport.cut = True
    publish(a, [record])
    moved = member_app.post(f"{V1}/crystals/{a.personal}/atoms", json={"refs": [f"atm:{record}"]}, headers=PERSON)
    assert moved.status_code == 200, moved.text
    assert folder_of(a.conn, record) == DIARY


def test_a_mixed_list_is_split_by_crystal_and_each_record_says_where(member_app, two):
    a, server = two["a"], two["server"]
    known_record_in_a_folder(two)
    on_server = rid(a.write(doc("На сервере")))
    a.exchange()
    personal = rid(a.write(doc("Личная"), crystal=None))
    moved = member_app.post(f"{V1}/records/move", json={"refs": [f"atm:{on_server}", f"atm:{personal}"],
                                                   "folder": FOLDER}, headers=PERSON)
    assert moved.status_code == 200, moved.text
    done = {m["ref"]: m["done"] for m in moved.json()["moved"]}
    assert done == {f"atm:{on_server}": "server", f"atm:{personal}": "here"}
    assert folder_of(server, on_server) == FOLDER and folder_of(a.conn, personal) == FOLDER


def test_without_a_connection_nothing_changes_at_home(member_app, two):
    a = two["a"]
    known_record_in_a_folder(two)
    record = rid(a.write(doc("Без связи")))
    a.exchange()
    personal = rid(a.write(doc("Личная рядом"), crystal=None))
    a.transport.cut = True
    moved = member_app.post(f"{V1}/records/move", json={"refs": [f"atm:{record}", f"atm:{personal}"],
                                                   "folder": FOLDER}, headers=PERSON)
    assert moved.status_code == 409 and moved.json()["code"] == "needs_connection", moved.text
    assert folder_of(a.conn, record) is None and folder_of(a.conn, personal) is None


def test_a_member_files_only_into_folders_the_cloud_crystal_has(member_app, two):
    a = two["a"]
    record = rid(a.write(doc("Новая папка")))
    a.exchange()
    # the exchange of another cloud crystal brought this one: its name does not go to the server of this crystal
    sync._Apply(a.conn, sync.get(a.conn, a.name), []).folder({"path": "Папка другого кристалла",
                                                              "created_at": "2026-12-01T00:00:00+00:00"})
    for folder in ("Новая папка участника", "Папка другого кристалла"):
        moved = member_app.patch(f"{V1}/records/atm:{record}/folder", json={"folder": folder}, headers=PERSON)
        assert moved.status_code == 404 and moved.json()["code"] == "folder_not_found", moved.text
    # an administrator makes a folder there by naming it, never by the setting «Папка для новых записей»
    a.conn.execute("UPDATE remote SET role = 'admin'")
    moved = member_app.post(f"{V1}/records/move", json={"refs": [f"atm:{record}"], "folder": "Мой дневник",
                                                       "create": False}, headers=PERSON)
    assert moved.status_code == 404 and moved.json()["code"] == "folder_not_found", moved.text
    # refused here: the server would answer the same to a member, but the name would have left by then
    assert moves(a) == [] and folder_of(two["server"], record) is None


def test_the_name_of_an_own_folder_does_not_leave_through_another_record(member_app, two, monkeypatch):
    """«Папка для новых записей» is a folder of the personal crystal, and a published record still stands in it, as
    0.1.0a19 left it: not sent yet, then accepted while its page has not come. That makes it no folder of the server."""
    a = two["a"]
    a.conn.execute("UPDATE remote SET role = 'admin'")                  # for an administrator the server would make it
    record = rid(a.write(doc("Из дневника"), crystal=None))
    api.record_folder(a.conn, f"atm:{record}", DIARY, agent=a.agent)
    a.transport.cut = True
    publish(a, [record])
    fresh = rid(a.write(doc("Новая облачная")))

    def refused():
        moved = member_app.post(f"{V1}/records/move", json={"refs": [f"atm:{fresh}"], "folder": DIARY,
                                                            "create": False}, headers=PERSON)
        assert moved.status_code == 404 and moved.json()["code"] == "folder_not_found", moved.text

    refused()
    with sync.local_writes(a.conn):
        a.conn.execute("UPDATE atom SET folder = %s WHERE id = %s", (DIARY, record))
    refused()
    a.transport.cut = False
    real = a.transport.request

    def lost(method, path, **kw):
        if path == "/api/v1/sync/changes":
            raise sync.TransportError("the test cut the connection")
        return real(method, path, **kw)

    monkeypatch.setattr(a.transport, "request", lost)
    with pytest.raises(sync.SyncError):
        a.exchange()
    assert a.conn.execute("SELECT seq FROM sync_known WHERE ref = %s", (record,)).fetchone() == (None,)
    refused()
    monkeypatch.setattr(a.transport, "request", real)
    a.exchange()
    assert moves(a) == [] and DIARY not in outgoing(a)


def test_a_record_goes_back_into_the_folder_of_the_server_it_left_empty(member_app, two):
    record = known_record_in_a_folder(two)
    for folder in (None, FOLDER):                                       # moved out, then «Отменить»
        moved = member_app.post(f"{V1}/records/move", json={"refs": [f"atm:{record}"], "folder": folder},
                                headers=PERSON)
        assert moved.status_code == 200, moved.text
    assert folder_of(two["server"], record) == FOLDER


def test_a_known_cloud_record_goes_to_review_on_the_server(member_app, two):
    a, server = two["a"], two["server"]
    record = rid(a.write(doc("На проверку")))
    a.exchange()
    sent = member_app.post(f"{V1}/review/enqueue", json={"ref": f"atm:{record}", "reason": "audit"}, headers=PERSON)
    assert sent.status_code == 200, sent.text
    assert server.execute("SELECT 1 FROM review_item WHERE record_id = %s AND reason = 'audit'",
                          (record,)).fetchone() is not None


def test_an_unsent_cloud_record_goes_to_review_at_home(member_app, two):
    a = two["a"]
    a.transport.cut = True
    record = rid(a.write(doc("На проверку без связи")))
    sent = member_app.post(f"{V1}/review/enqueue", json={"ref": f"atm:{record}", "reason": "audit"}, headers=PERSON)
    assert sent.status_code == 200, sent.text
    assert a.conn.execute("SELECT 1 FROM review_item WHERE record_id = %s AND reason = 'audit'",
                          (record,)).fetchone() is not None


def test_a_batch_the_server_has_is_reverted_there(member_app, two):
    a, server = two["a"], two["server"]
    made = a.write(doc("Отменить пакет"))
    record, cs = rid(made), made["changeset_id"]
    a.exchange()
    undone = member_app.post(f"{V1}/changesets/{cs}/revert", json={}, headers=PERSON)
    assert undone.status_code == 200, undone.text
    from amemo import records
    assert server.execute("SELECT status FROM atom WHERE id = %s", (record,)).fetchone()[0] == records.REVERTED_STATUS
    assert a.conn.execute("SELECT status FROM atom WHERE id = %s", (record,)).fetchone()[0] == \
        server.execute("SELECT status FROM atom WHERE id = %s", (record,)).fetchone()[0]


def test_an_unsent_batch_is_reverted_at_home(member_app, two):
    a = two["a"]
    a.transport.cut = True
    made = a.write(doc("Отменить без связи"))
    undone = member_app.post(f"{V1}/changesets/{made['changeset_id']}/revert", json={}, headers=PERSON)
    assert undone.status_code == 200, undone.text


def test_the_revert_of_a_batch_there_is_undone_there(member_app, two):
    a, server = two["a"], two["server"]
    made = a.write(doc("Первая", ref="@p"), doc("Вторая", ref="@q"),
                   links=[{"rel": "see_also", "src": "@p", "dst": "@q"}])
    ids = [uuid.UUID(str(r["record_id"])) for r in made["records"]]
    a.exchange()

    def press(path: str, status: int = 200) -> dict:
        response = member_app.post(f"{V1}/changesets/{made['changeset_id']}/{path}", json={}, headers=PERSON)
        assert response.status_code == status, response.text
        return response.json()

    def state(conn) -> tuple:
        return (conn.execute("SELECT status FROM atom WHERE id = ANY(%s)", (ids,)).fetchall(),
                conn.execute("SELECT count(*) FROM link WHERE src_atom = ANY(%s) AND retired_at IS NULL",
                             (ids,)).fetchone())
    before = state(server)
    assert press("revert")["undoable"] is True and state(server) == state(a.conn) != before
    a.transport.cut = True
    assert press("revert/undo", 409)["code"] == "needs_connection"
    a.transport.cut = False
    assert press("revert/undo") == {"undone": 2, "links": 1, "skipped": []}
    assert state(server) == state(a.conn) == before
    assert press("revert/undo", 409)["code"] == "already_undone"


def test_an_unsent_batch_put_back_at_home_leaves_with_the_next_exchange(member_app, two):
    a, server = two["a"], two["server"]
    a.transport.cut = True
    made = a.write(doc("Вернуть без связи"))
    status = "SELECT status FROM atom WHERE id = %s"
    before = a.conn.execute(status, (rid(made),)).fetchone()
    for path in ("revert", "revert/undo"):
        done = member_app.post(f"{V1}/changesets/{made['changeset_id']}/{path}", json={}, headers=PERSON)
        assert done.status_code == 200, done.text
    assert a.conn.execute(status, (rid(made),)).fetchone() == before
    a.transport.cut = False
    a.exchange()
    assert server.execute(status, (rid(made),)).fetchone() == before


def test_an_edit_made_before_the_record_left_is_not_reverted_on_the_server(member_app, two):
    """There the record begins with this edit: the revert would take it away from everybody."""
    a, server = two["a"], two["server"]
    a.transport.cut = True
    ids = [rid(a.write(doc(name))) for name in ("Договор", "Смета")]
    edits = [a.write(records=[(i, 1, doc(name))])["changeset_id"] for i, name in zip(ids, ("Договор 2", "Смета 2"))]

    def press(batch, path: str, status: int) -> dict:
        response = member_app.post(f"{V1}/changesets/{batch}/{path}", json={}, headers=PERSON)
        assert response.status_code == status, response.text
        return response.json()

    def state(conn) -> list:
        return [conn.execute("SELECT a.status, c.payload->'label'->>'ru' FROM atom a JOIN atom_current c "
                             "ON c.atom_id = a.id WHERE a.id = %s", (i,)).fetchone() for i in ids]
    assert press(edits[1], "revert", 200)["undoable"] is True
    a.transport.cut = False
    a.exchange()
    before = state(server)
    assert [name for _, name in before] == ["Договор 2", "Смета"]
    assert press(edits[0], "revert", 409)["code"] == "former_text_here"
    assert press(edits[1], "revert/undo", 409)["code"] == "changed_since"       # it left without the edit meanwhile
    a.exchange()
    assert state(server) == state(a.conn) == before


def test_an_unsent_batch_undone_at_home_never_leaves(member_app, two):
    # review-train-1 [sync]: the next exchange sent the withdrawn records and brought them back live
    from amemo import records
    a, server = two["a"], two["server"]
    a.transport.cut = True
    queued = a.write(doc("Уже в очереди"))
    sync.queue_units(a.conn, sync.get(a.conn, a.name))          # a unit waits before the undo
    fresh = a.write(doc("Ещё не в очереди"))
    for made in (queued, fresh):
        undone = member_app.post(f"{V1}/changesets/{made['changeset_id']}/revert", json={}, headers=PERSON)
        assert undone.status_code == 200, undone.text
    a.transport.cut = False
    a.exchange()
    for made in (queued, fresh):
        record = rid(made)
        assert server.execute("SELECT 1 FROM atom WHERE id = %s", (record,)).fetchone() is None
        assert a.conn.execute("SELECT status FROM atom WHERE id = %s", (record,)).fetchone()[0] == records.REVERTED_STATUS
    assert a.conn.execute("SELECT count(*) FROM sync_outbox WHERE state = 'unsent'").fetchone()[0] == 0


def test_a_batch_partly_in_a_cloud_crystal_is_not_undone_by_half(member_app, two):
    # review-train-1 [sync]: only the published note was withdrawn for the team, the own ones stayed, «done» was shown
    a, server = two["a"], two["server"]
    made = a.write(doc("Своя"), doc("В облако"), crystal=None)
    own, shared = (uuid.UUID(str(r["record_id"])) for r in made["records"])
    publish(a, [shared])
    a.exchange()
    assert server.execute("SELECT 1 FROM atom WHERE id = %s", (shared,)).fetchone()
    undone = member_app.post(f"{V1}/changesets/{made['changeset_id']}/revert", json={}, headers=PERSON)
    assert undone.status_code == 409 and undone.json()["code"] == "batch_mixed", undone.text
    status = "SELECT status FROM atom WHERE id = %s"
    assert server.execute(status, (shared,)).fetchone()[0] != "deprecated"
    assert a.conn.execute(status, (own,)).fetchone()[0] != "deprecated"


def test_a_link_the_server_has_is_not_withdrawn_and_says_why(two):
    a, server = two["a"], two["server"]
    # both records and their link in one batch: the link is made here, and the test fails if it is not
    made = a.write(doc("Первая", ref="@p"), doc("Вторая", ref="@q"),
                   links=[{"rel": "see_also", "src": "@p", "dst": "@q"}])
    first, second = (uuid.UUID(str(r["record_id"])) for r in made["records"])
    a.exchange()
    link = a.conn.execute("SELECT id FROM link WHERE src_atom = %s AND dst_atom = %s AND rel = 'see_also'",
                          (first, second)).fetchone()
    assert link is not None, "the batch did not make the link between the two cloud records"
    assert a.conn.execute("SELECT 1 FROM sync_known WHERE ref = %s", (link[0],)).fetchone(), "the server has no link"
    assert server.execute("SELECT 1 FROM link WHERE src_atom = %s AND dst_atom = %s AND rel = 'see_also'",
                          (first, second)).fetchone()
    with pytest.raises(api.Conflict) as e:
        api.link_withdraw(a.conn, link[0], agent=a.agent, can_write=True, owner=a.agent, reason="не нужна")
    assert e.value.code == "cloud_link"
    assert a.conn.execute("SELECT retired_at FROM link WHERE id = %s", (link[0],)).fetchone()[0] is None
    # so the screen offers no withdrawal of it: from both ends the link says that the server has it
    for end in (first, second):
        assert [x.get("cloud") for x in api.links(a.conn, f"atm:{end}")] == [True]


def test_a_link_not_sent_yet_is_still_offered_for_withdrawal(two):
    a = two["a"]
    a.transport.cut = True
    made = a.write(doc("Третья", ref="@p"), doc("Четвёртая", ref="@q"),
                   links=[{"rel": "see_also", "src": "@p", "dst": "@q"}])
    [link] = api.links(a.conn, made["records"][0]["ref"])
    assert "cloud" not in link


def test_a_withdrawn_link_not_sent_yet_is_brought_back_and_leaves_with_the_exchange(two):
    # «Убрать связь», then «Отменить»: the link comes back alone and names no crystal
    a, server = two["a"], two["server"]
    a.transport.cut = True
    made = a.write(doc("Пятая", ref="@p"), doc("Шестая", ref="@q"),
                   links=[{"rel": "see_also", "src": "@p", "dst": "@q"}])
    src, dst = (f"atm:{r['record_id']}" for r in made["records"])
    [link] = api.links(a.conn, src)
    api.link_withdraw(a.conn, link["id"], agent=a.agent, can_write=True, owner=a.agent, reason="Связь убрана")
    assert api.links(a.conn, src) == []
    api.submit(a.conn, a.store, None, agent=a.agent, proposals=[], links=[{"rel": "see_also", "src": src, "dst": dst}])
    assert [x["rel"] for x in api.links(a.conn, src)] == ["see_also"]
    a.transport.cut = False
    a.exchange()
    ends = [src.removeprefix("atm:"), dst.removeprefix("atm:")]
    assert server.execute("SELECT count(*) FROM link WHERE rel = 'see_also' AND retired_at IS NULL "
                          "AND src_atom::text = ANY(%s) AND dst_atom::text = ANY(%s)", (ends, ends)).fetchone()[0] == 1


def test_a_folder_with_cloud_records_is_renamed_on_the_server_only(member_app, two):
    known_record_in_a_folder(two)
    renamed = member_app.patch(f"{V1}/folders/{FOLDER}", json={"path": "Другие проекты"}, headers=PERSON)
    assert renamed.status_code == 409 and renamed.json()["code"] == "cloud_folder", renamed.text


# --- move-out-of-cloud-rejected ---

def test_a_rejected_cloud_record_moves_to_the_personal_crystal(member_app, two, monkeypatch):
    from amemo import numbering
    a = two["a"]
    monkeypatch.setattr(numbering, "NEW_N_MAX", 1)
    a.transport.cut = True
    record = rid(a.write(doc("Отказ сервера")))
    a.write(records=[(record, 1, doc("Вторая правка до отправки"))])
    a.transport.cut = False
    a.exchange()
    assert a.conn.execute("SELECT state FROM sync_outbox WHERE %s = ANY(records)", (record,)).fetchone()[0] == "rejected"
    moved = member_app.post(f"{V1}/crystals/{a.personal}/atoms", json={"refs": [f"atm:{record}"]}, headers=PERSON)
    assert moved.status_code == 200, moved.text
    assert a.conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (record,)).fetchone()[0] == a.personal


def test_an_unsent_cloud_record_moves_out_after_access_was_revoked(member_app, two):
    a = two["a"]
    a.transport.cut = True
    record = rid(a.write(doc("Доступ отозван")))
    sync.set_state(a.conn, sync.get(a.conn, "team").id, "revoked", "test: the token was revoked")
    moved = member_app.post(f"{V1}/crystals/{a.personal}/atoms", json={"refs": [f"atm:{record}"]}, headers=PERSON)
    assert moved.status_code == 200, moved.text


def test_the_rest_of_a_waiting_unit_leaves_after_one_record_moved_out(member_app, two):
    # review-train-1 [sync]: the moved record stayed in its outgoing unit, and the others of the unit never left
    a, server = two["a"], two["server"]
    a.transport.cut = True
    made = a.write(doc("Уйдёт домой"), doc("Уйдёт на сервер"))
    home, rest = (uuid.UUID(str(r["record_id"])) for r in made["records"])
    sync.queue_units(a.conn, sync.get(a.conn, a.name))          # one unit waits with both
    moved = member_app.post(f"{V1}/crystals/{a.personal}/atoms", json={"refs": [f"atm:{home}"]}, headers=PERSON)
    assert moved.status_code == 200, moved.text
    a.transport.cut = False
    a.exchange()
    assert server.execute("SELECT 1 FROM atom WHERE id = %s", (rest,)).fetchone()
    assert server.execute("SELECT 1 FROM atom WHERE id = %s", (home,)).fetchone() is None


def test_a_record_the_server_has_is_not_moved_out_but_copied(member_app, two):
    a = two["a"]
    record = rid(a.write(doc("Уже на сервере")))
    a.exchange()
    moved = member_app.post(f"{V1}/crystals/{a.personal}/atoms", json={"refs": [f"atm:{record}"]}, headers=PERSON)
    assert moved.status_code == 409 and moved.json()["code"] == "cloud_known", moved.text


def test_a_record_goes_into_a_cloud_crystal_only_by_publishing(member_app, two):
    a = two["a"]
    personal = rid(a.write(doc("Личная"), crystal=None))
    moved = member_app.post(f"{V1}/crystals/{a.crystal}/atoms", json={"refs": [f"atm:{personal}"]}, headers=PERSON)
    assert moved.status_code == 409 and moved.json()["code"] == "publish_instead", moved.text


# --- exchange-after-own-write ---

def test_an_own_write_into_a_cloud_crystal_wakes_the_exchange(two):
    a = two["a"]
    sync.WAKE.clear()
    for event in sync.LOOK.values():
        event.clear()
    a.transport.cut = True
    a.write(doc("Будит обмен"))
    # the task of that connection, or all of them when the write names none (net-7: a task per server)
    assert sync.WAKE.is_set() or any(event.is_set() for event in sync.LOOK.values())


def test_the_pause_ends_early_when_woken_but_not_before_the_gap(monkeypatch):
    import anyio
    from amemo.service import app as service_app
    slept: list[float] = []

    async def sleep(step):
        slept.append(step)

    monkeypatch.setattr(service_app.anyio, "sleep", sleep)
    monkeypatch.setattr(sync, "LOOK", {})          # an event another test left set would wake the pause too
    sync.WAKE.set()
    anyio.run(service_app.sync_pause, 30.0)
    assert sum(slept) == service_app.SYNC_WAKE_GAP
    sync.WAKE.clear()
    slept.clear()
    anyio.run(service_app.sync_pause, 30.0)
    assert sum(slept) == 30.0
    slept.clear()
    sync.look("lab")                               # a look of the channel ends it as an own write does
    anyio.run(service_app.sync_pause, 30.0)
    assert sum(slept) == service_app.SYNC_WAKE_GAP


# --- the table: every function of amemo/api.py that writes records, and what it does for a cloud record ---

# forwarded — a record the server knows: sync.forward, then the copy catches up; here — an unsent record, written at
# home under sync.local_writes; refused — never for a cloud record, with its own code (or the guard's team_remote with
# a text); personal — writes only personal rows (a personal crystal, own settings), a cloud row is not touched
CLOUD = {
    "submit": {"forwarded", "here"},
    "record_folder": {"forwarded", "here"}, "records_folder": {"forwarded", "here"},
    "review_enqueue": {"forwarded", "here"}, "revert_changeset": {"forwarded", "here"},
    "review_resolve": {"forwarded"}, "review_withdraw": {"forwarded"}, "merge_records": {"forwarded"},
    "merge_undo_record": {"forwarded"}, "mark_distinct": {"forwarded"}, "crystal_kinds_set": {"forwarded"},
    "crystal_about_forward": {"forwarded"}, "crystal_about_fresh": {"forwarded"},
    "remote_team": {"forwarded"}, "crystal_read": {"forwarded"}, "crystal_news": {"forwarded"},
    "link_withdraw": {"forwarded", "here", "refused"}, "crystal_move": {"here", "refused"},
    "crystal_publish": {"here"}, "crystal_sync": {"here"},
    "folder_rename": {"refused"}, "crystal_merge": {"refused"}, "merge_undo": {"refused"},
    "duplicates_merge_clear": {"refused"}, "withdraw_distinct": {"refused"}, "link_restore": {"refused"},
    "review_claim": {"refused"}, "review_release": {"refused"},
    "link_propose": {"refused"}, "link_review_claim": {"refused"}, "link_review_resolve": {"refused"},
    "link_review_release": {"refused"}, "enrich_propose": {"refused"}, "enrich_review": {"refused"},
    "enrich_queue": {"refused"}, "duplicate_propose": {"refused"}, "duplicates_scan": {"refused"},
    "record_tidy": {"refused"}, "records_away": {"refused"}, "records_back": {"refused"},
    "tags_rename": {"personal"}, "personal_copy": {"personal"}, "keeper_note": {"personal"},
    "folder_create": {"personal"}, "folder_delete": {"personal"}, "crystal_create": {"personal"},
    "crystal_rename": {"personal"}, "base_rename": {"personal"}, "template_put": {"personal"},
    "template_delete": {"personal"}, "object_mark": {"personal"}, "object_upload": {"personal"},
    "object_upload_begin": {"personal"}, "bundle_import": {"personal"}, "upload_finish": {"personal"},
    "ontology_upload": {"personal"}, "task_create": {"personal"}, "migration_start": {"personal"},
    "migration_run": {"personal"}, "keeper_lesson": {"personal"},
}

WRITES = re.compile(
    r"\b(_move_folder|records\.(commit|set_status|revert)|folders\.(move|move_many|rename|create|delete)|"
    r"review\.(enqueue|resolve|withdraw|claim|release)|link_review\.(propose|withdraw|restore|resolve|claim|release)|"
    r"merges\.(merge|undo)|duplicates\.(mark_distinct|merge_clear|withdraw_distinct|propose|scan)|"
    r"crystals\.(move|merge|create|rename)|check\.submit|_submit|submit|sync\.(forward|publish|exchange|disable)|"
    r"tags\.(rename|tidy)|bundle\.import_|objects\.(ingest|mark|upload|accept)|enrichment\.(propose|review|queue)|"
    r"memory\.write|lessons\.add|tasks\.create|migrate\w*\.(start|run)|mine\.(?!format)\w+|versions_actions\.\w+|"
    r"away\.\w+)\(")


def test_every_function_of_the_api_that_writes_records_is_in_a_column():
    source = Path(api.__file__).read_text(encoding="utf-8")
    tree = ast.parse(source)
    writing = set()
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and not node.name.startswith("_"):
            if WRITES.search(ast.get_source_segment(source, node) or ""):
                writing.add(node.name)
    names = {n.name for n in tree.body if isinstance(n, ast.FunctionDef)}
    assert not (writing - set(CLOUD)), f"say what these do for a record of a cloud crystal: {sorted(writing - set(CLOUD))}"
    assert not (set(CLOUD) - names), f"no such function in amemo/api.py: {sorted(set(CLOUD) - names)}"
