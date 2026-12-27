"""Находки независимой проверки PR #175 (план 2026-12-14-amemo-crystal-sync, раздел «После проверки»): по тесту на
каждую — он падал на коде до исправления."""
import contextlib
import hashlib
import json
import time
import uuid

import psycopg
import pytest

from amemo import api, canon, crystals, db, objects, records, remote as remote_mod, sync, sync_docs, team
from amemo.ids import uuid7
from sync_support import connect, doc, publish

pytest_plugins = ["test_team_service", "sync_support"]

V1 = "/api/v1"


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


def label_on(conn, record_id) -> str | None:
    row = conn.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()
    return row[0] if row else None


def page(member) -> dict:
    remote = sync.get(member.conn, "team")
    params = {"after": remote.cursor}
    if remote.cursor:
        params["mark"] = str(remote.cursor_mark)
    return member.transport.request("GET", f"{V1}/sync/changes", params=params).json()


def rehash(revision: dict) -> None:
    revision["content_hash"] = canon.content_hash(revision["payload"])


# --- C1: правка неотправленной записи после неудачного обмена ---

def test_an_edit_of_an_unsent_record_after_a_failed_exchange_reaches_the_server(two):
    a, server = two["a"], two["server"]
    a.transport.cut = True
    record_id = rid(a.write(doc("Первый текст")))
    with pytest.raises(sync.SyncError):
        sync.push(a.conn, "team", a.transport)              # единица с ревизией 1 поставлена, связи нет
    assert a.conn.execute("SELECT state FROM sync_outbox").fetchall() == [("unsent",)]
    a.write(records=[(record_id, 1, doc("Исправленный текст"))])
    with pytest.raises(sync.SyncError):
        sync.push(a.conn, "team", a.transport)
    assert a.conn.execute("SELECT count(*) FROM sync_outbox").fetchone()[0] == 1     # одна единица на запись
    a.transport.cut = False
    a.exchange()
    assert label_on(server, record_id) == "Исправленный текст" == label_on(a.conn, record_id)
    done = sync.disable(a.conn, "team", confirm=True, agent=a.agent)
    # последний текст — на сервере; первый (ревизия 1 так и не ушла — её заменила правка) — только на устройстве,
    # поэтому запись осталась в копии целиком, а не удалена
    assert label_on(server, record_id) == "Исправленный текст"
    assert done["kept"] == 1
    texts = [r[0] for r in a.conn.execute("SELECT payload->'label'->>'ru' FROM atom_revision WHERE atom_id = %s "
                                          "ORDER BY n", (record_id,))]
    assert texts == ["Первый текст", "Исправленный текст"]


def test_a_record_in_a_unit_without_an_answer_is_not_edited_until_the_answer(two):
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Ушла без ответа")))
    a.transport.drop_answer = 1

    def no_pull(method, path, answer):                     # и получение в том же обмене не удалось
        if path.endswith("/sync/changes"):
            return sync.Answer(503, json.dumps({"code": "unavailable", "detail": "busy"}).encode())
        return answer

    a.transport.rewrite = no_pull
    with pytest.raises(sync.SyncError):
        a.exchange()
    a.transport.rewrite = None
    assert a.conn.execute("SELECT state FROM sync_outbox").fetchall() == [("sent",)]
    with pytest.raises(psycopg.errors.RaiseException, match="has not answered"):
        a.write(records=[(record_id, 1, doc("Правка в полёте"))])
    a.exchange()
    assert label_on(server, record_id) == "Ушла без ответа"
    a.write(records=[(record_id, 1, doc("Правка после ответа"))])        # теперь — через сервер
    assert label_on(server, record_id) == "Правка после ответа"


def test_a_unit_is_not_accepted_by_the_shortcut_unless_its_revisions_are_on_the_server(two):
    a = two["a"]
    record_id = rid(a.write(doc("Запись")))
    a.exchange()
    # сервер знает запись, но не ревизию единицы — ярлык «принято» не годится
    a.conn.execute("INSERT INTO sync_outbox (id, remote, changeset, agent, records, revisions, links, state) "
                   "SELECT %s, id, %s, %s, ARRAY[%s::uuid], ARRAY[%s::uuid], '{}', 'unsent' FROM remote",
                   (uuid7(), uuid7(), a.agent, record_id, uuid7()))
    with contextlib.suppress(sync.SyncError):
        sync.push(a.conn, "team", a.transport)
    assert a.conn.execute("SELECT count(*) FROM sync_outbox WHERE state = 'accepted'").fetchone()[0] == 1


def test_purge_keeps_a_record_whose_revision_the_server_did_not_confirm(two):
    a = two["a"]
    record_id = rid(a.write(doc("Неподтверждённая")))
    a.exchange()
    a.conn.execute("UPDATE sync_known SET confirmed = false WHERE kind = 'revision'")     # как после переподключения
    done = sync.disable(a.conn, "team", confirm=True, agent=a.agent)
    assert done["kept"] >= 1
    assert label_on(a.conn, record_id) == "Неподтверждённая"


# --- C2: личный файл не уходит с командной записью ---

def _md(text: str) -> str:
    return f"# Договор\n\n## Пункт\n\n{text}\n"


def test_a_team_record_citing_personal_content_gets_its_own_object_and_sends_nothing_personal(two):
    a, server, http = two["a"], two["server"], two["http"]
    personal = a.docs / "договор.md"
    for k in (1, 2, 3):
        personal.write_text(_md(f"Текст версии {k}."), encoding="utf-8")
        objects.ingest(a.conn, a.store, a.docs, "договор.md", agent=a.agent)
    mine = a.conn.execute("SELECT object_id FROM object_path WHERE path = 'договор.md'").fetchone()[0]
    assert a.conn.execute("SELECT count(*) FROM object_version WHERE object_id = %s", (mine,)).fetchone()[0] == 3
    (a.docs / "копия.md").write_text(_md("Текст версии 3."), encoding="utf-8")
    payload = {"kind": "fact", "label": {"ru": "Командная"}, "summary_plain": {"ru": "Командная запись."},
               "sources": [{"path": "копия.md", "selectors": [{"type": "heading", "value": "Пункт"}],
                            "quote": "Текст версии 3."}]}
    record_id = rid(a.write(payload))
    cited = a.conn.execute("SELECT s.object_id FROM source s JOIN atom_current c ON c.id = s.atom_revision_id "
                           "WHERE c.atom_id = %s", (record_id,)).fetchone()[0]
    assert cited != mine
    a.conn.execute("INSERT INTO cloud_file (remote, digest, send) SELECT r.id, v.digest, true FROM remote r, "
                   "object_version v WHERE r.name = %s AND v.object_id = %s", (a.name, cited))     # the tick
    a.exchange()
    on_server = server.execute("SELECT id, original_name FROM object WHERE id = %s", (cited,)).fetchall()
    assert on_server == [(cited, "копия.md")]
    assert server.execute("SELECT count(*) FROM object WHERE original_name = 'договор.md' OR id = %s",
                          (mine,)).fetchone()[0] == 0
    assert server.execute("SELECT n FROM object_version WHERE object_id = %s", (cited,)).fetchall() == [(1,)]
    drafts = {d for (d,) in a.conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n < 3",
                                           (mine,))}
    puts = [path for method, path in a.transport.calls if method == "PUT"]
    assert len(puts) == 1                                       # только процитированная версия
    assert not any(d in p for d in drafts for p in puts)        # черновики v1 и v2 личного объекта не ушли
    from pathlib import Path
    staged = Path(http.app.state.settings.state) / sync_docs.UPLOADS
    assert not staged.exists() or not any(p.is_file() for p in staged.rglob("*"))    # присланное удалено
    assert a.conn.execute("SELECT count(*) FROM object_version WHERE object_id = %s", (mine,)).fetchone()[0] == 3


def test_a_team_record_cannot_cite_a_personal_object_directly(two):
    a = two["a"]
    (a.docs / "личный.md").write_text(_md("Личный текст."), encoding="utf-8")
    version = objects.ingest(a.conn, a.store, a.docs, "личный.md", agent=a.agent)
    payload = {"kind": "fact", "label": {"ru": "Ссылка на личный"}, "summary_plain": {"ru": "Ссылка."},
               "sources": [{"object": f"obj:{version.object_id}", "object_version": 1, "digest": version.digest,
                            "selectors": [{"type": "heading", "value": "Пункт"}], "quote": "Личный текст."}]}
    with pytest.raises(api.CheckRejected) as refused:
        a.write(payload)
    # one short line of its own code, without the file's id
    issue, = refused.value.issues
    assert issue["code"] == "personal_file" and issue["message"] == "The file is not in this crystal."


def test_old_staged_uploads_are_swept(tmp_path):
    folder = tmp_path / sync_docs.UPLOADS
    folder.mkdir()
    old = folder / ("ab" * 32)
    old.write_bytes(b"x")
    fresh = folder / ("cd" * 32)
    fresh.write_bytes(b"y")
    now = time.time()
    import os
    os.utime(old, (now - 2 * sync_docs.STAGED_AGE, now - 2 * sync_docs.STAGED_AGE))
    assert sync_docs.sweep_uploads(tmp_path, now=now) == 1
    assert not old.exists() and fresh.exists()


# --- H1: документ, который нельзя применить, не останавливает копию ---

def test_the_server_refuses_a_team_record_about_a_record_of_another_crystal(two):
    server = two["server"]
    other = crystals.create(server, "Закрытый", agent="person:anna")["id"]
    hidden = records.commit(server, [records.Item("atom", doc("Закрытая"))], agent="person:anna",
                            crystal=other).revisions[0].record_id
    with pytest.raises(records.RecordError, match="cross_crystal"):
        records.commit(server, [records.Item("atom", doc("О закрытой", about=[f"atm:{hidden}"]))],
                       agent="person:anna")


def test_a_document_referring_outside_the_copy_is_parked_and_later_changes_still_arrive(two):
    a, b = two["a"], two["b"]
    a.write(doc("Первая"))
    a.exchange()
    batch = page(b)
    revision = next(d for d in batch["documents"] if d["type"] == "revision")
    revision["payload"] = {**revision["payload"], "about": [f"atm:{uuid7()}"]}
    rehash(revision)
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch)
    assert sync.summary(b.conn, b.crystal)["parked"] == 1
    later = rid(a.write(doc("Позже")))
    a.exchange()
    b.exchange()
    assert b.conn.execute("SELECT 1 FROM atom WHERE id = %s", (later,)).fetchone() is not None


def test_a_hostile_revision_about_a_personal_record_or_citing_a_personal_object_is_parked(two):
    a, b = two["a"], two["b"]
    personal = rid(b.write(doc("Личная"), crystal=None))
    (b.docs / "личный.md").write_text(_md("Личный текст."), encoding="utf-8")
    mine = objects.ingest(b.conn, b.store, b.docs, "личный.md", agent=b.agent)
    a.write(doc("Командная"))
    a.exchange()
    batch = page(b)
    revision = next(d for d in batch["documents"] if d["type"] == "revision")
    about = {**revision, "id": str(uuid7()), "n": 2, "payload": {**revision["payload"], "about": [f"atm:{personal}"]}}
    rehash(about)
    cites = {**revision, "id": str(uuid7()), "n": 3, "sources": [{
        "id": str(uuid7()), "position": 0, "object_id": str(mine.object_id), "object_version": 1}]}
    batch["documents"] += [about, cites]
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch)
    parked = {r[0] for r in b.conn.execute("SELECT doc->>'id' FROM sync_parked")}
    assert {about["id"], cites["id"]} <= parked
    assert b.conn.execute("SELECT count(*) FROM atom_about WHERE about_id = %s", (personal,)).fetchone()[0] == 0
    assert b.conn.execute("SELECT count(*) FROM source WHERE object_id = %s", (mine.object_id,)).fetchone()[0] == 0


def test_a_parked_document_is_applied_once_what_it_needs_arrives(two):
    a, b = two["a"], two["b"]
    a.write(doc("Запись"))
    a.exchange()
    batch = page(b)
    revision = next(d for d in batch["documents"] if d["type"] == "revision")
    batch["documents"] = [d for d in batch["documents"] if d["type"] != "record"]     # запись — позже
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch)
    assert sync.summary(b.conn, b.crystal)["parked"] >= 1
    b.conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL WHERE name = 'team'")
    b.exchange()
    assert b.conn.execute("SELECT 1 FROM atom_revision WHERE id = %s", (revision["id"],)).fetchone() is not None
    assert sync.summary(b.conn, b.crystal)["parked"] == 0


# --- H2: push проверяет ссылки в любой форме, вложения и чужие объекты ---

def _push(two, *units, role="member"):
    from test_sync_server import body
    from test_team_service import auth
    return two["http"].post(f"{V1}/sync/push", json=body(two["server"], *units), headers=auth(two["world"], role))


def _unit(*recs, **extra):
    return {"id": str(uuid7()), "records": list(recs), "links": [], **extra}


def _record(payload):
    return {"id": str(uuid7()), "revision": str(uuid7()), "n": 1, "payload": payload}


def _foreign_file(two, tmp_path):
    """Объект с файлом в хранилище сервера, на который ссылается запись другого кристалла сервера."""
    server = two["server"]
    other = crystals.create(server, "Закрытый", agent="person:anna")["id"]
    secret = tmp_path / "тайна.md"
    secret.write_text(_md("Тайный текст."), encoding="utf-8")
    made = objects.store_file(server, two["http"].app.state.store, secret, "тайна.md", agent="person:anna")
    oid, digest = made.object_id, made.digest
    hidden = records.commit(server, [records.Item("atom", {**doc("Закрытая"), "sources": [
        {"object": f"obj:{oid}", "object_version": 1, "digest": digest, "quote": "Тайный текст."}]})],
        agent="person:anna", crystal=other).revisions[0].record_id
    return hidden, oid, digest


def test_push_refuses_an_ent_reference_outside_the_team_crystal(two, tmp_path):
    hidden, _, _ = _foreign_file(two, tmp_path)
    got = _push(two, _unit(_record({**doc("О закрытой"), "about": [f"ent:{hidden}"]}))).json()["units"][0]
    assert got["state"] == "rejected"


def test_push_refuses_a_source_or_attachment_naming_an_object_of_another_crystal(two, tmp_path):
    _, oid, digest = _foreign_file(two, tmp_path)
    source = _record({**doc("Чужой источник"), "sources": [{"object": f"obj:{oid}", "object_version": 1,
                                                            "digest": digest, "quote": "Тайный текст."}]})
    attached = _record({**doc("Чужое вложение"), "attachments": [{"object": f"obj:{oid}", "object_version": 1,
                                                                 "digest": digest}]})
    for rec in (source, attached):
        got = _push(two, _unit(rec)).json()["units"][0]
        assert got["state"] == "rejected", got
    assert two["server"].execute("SELECT count(*) FROM atom WHERE id IN (%s, %s)",
                                 (source["id"], attached["id"])).fetchone()[0] == 0


def test_push_refuses_a_file_that_a_record_of_another_crystal_only_attaches(two, tmp_path):
    """The guard looked at sources alone: the picture of a closed note could be named and then downloaded."""
    server = two["server"]
    other = crystals.create(server, "Закрытый", agent="person:anna")["id"]
    picture = tmp_path / "схема.png"
    picture.write_bytes(b"\x89PNG closed picture")
    made = objects.store_file(server, two["http"].app.state.store, picture, "схема.png", agent="person:anna")
    named = {"attachments": [{"object": f"obj:{made.object_id}", "object_version": 1, "digest": made.digest}]}
    records.commit(server, [records.Item("atom", {**doc("Закрытая"), **named})], agent="person:anna", crystal=other)
    got = _push(two, _unit(_record({**doc("Чужая картинка"), **named}))).json()["units"][0]
    assert got["state"] == "rejected"
    # a picture that stands in both crystals already does not stop an edit of the note of this one
    both = records.commit(server, [records.Item("atom", doc("Своя"))], agent="person:anna").revisions[0].record_id
    own = tmp_path / "своя.png"
    own.write_bytes(b"\x89PNG own picture")
    mine = objects.store_file(server, two["http"].app.state.store, own, "своя.png", agent="person:anna")
    shared = {"attachments": [{"object": f"obj:{mine.object_id}", "object_version": 1, "digest": mine.digest}]}
    records.commit(server, [records.Item("atom", {**doc("Своя"), **shared}, both)], agent="person:anna")
    records.commit(server, [records.Item("atom", {**doc("И там"), **shared})], agent="person:anna", crystal=other)
    records.commit(server, [records.Item("atom", {**doc("Своя, правка"), **shared}, both)], agent="person:anna")


# --- H3: запись, перенесённая в командный кристалл, и база, ставшая сервером ---

def test_a_record_moved_into_the_team_crystal_arrives_with_its_revisions(two):
    b, server = two["b"], two["server"]
    other = crystals.create(server, "Черновики", agent="person:anna")["id"]
    made = records.commit(server, [records.Item("atom", doc("Перенесённая"))], agent="person:anna",
                          crystal=other).revisions[0]
    crystals.move(server, b.crystal, [f"atm:{made.record_id}"], agent="person:anna")
    b.exchange()
    assert label_on(b.conn, made.record_id) == "Перенесённая"


def test_replica_gets_server_credit_and_push_cannot_override_it(two):
    from amemo.catalyst import credits
    b, server = two["b"], two["server"]
    record = _record(doc("Forged credit"))
    assert _push(two, _unit({**record, "credit": {"writer": "person:anna"}})).status_code == 400
    rev = records.commit(server, [records.Item("atom", doc("Published version"))],
                         agent="model:keeper").revisions[0]
    with server.transaction():
        credits.save(server, rev.revision_id, {"writer": "model:keeper", "role": "catalyst",
                                              "observed_model": "astra-6.3", "effort": "xhigh"})
    b.exchange()
    assert credits.revisions(b.conn, [rev.revision_id]) == credits.revisions(server, [rev.revision_id])


def test_edit_from_older_server_does_not_credit_the_operation_actor(two):
    from amemo.catalyst import credits
    b, server = two["b"], two["server"]
    original = records.commit(server, [records.Item("atom", doc("Original"))], agent="person:anna").revisions[0]
    edit = records.commit(server, [records.Item("atom", doc("Edited"), original.record_id)],
                          agent="model:writer").revisions[0]
    batch = page(b)
    for document in batch["documents"]:
        if document["type"] == "revision":
            document.pop("credit")
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch)
    signatures = credits.revisions(b.conn, [original.revision_id, edit.revision_id])
    assert signatures[str(original.revision_id)]["writer"].startswith("person:")
    assert signatures[str(edit.revision_id)]["writer"] is None


def test_team_init_on_a_base_with_records_logs_them(pg2):
    db.prepare(pg2)
    earlier = records.commit(pg2, [records.Item("atom", doc("Была до сервера"))], agent="person:anna").revisions[0]
    team.init(pg2)
    batch = sync_docs.changes(pg2)
    assert str(earlier.revision_id) in {d["id"] for d in batch["documents"] if d["type"] == "revision"}


def test_migration_0036_on_a_running_team_server_logs_its_records(pg, migrations_before):
    with migrations_before("0036_crystal_sync.sql"):
        db.prepare(pg)
        team.init(pg)
        earlier = records.commit(pg, [records.Item("atom", doc("До 0036"))], agent="person:anna").revisions[0]
    db.prepare(pg)
    batch = sync_docs.changes(pg)
    assert str(earlier.revision_id) in {d["id"] for d in batch["documents"] if d["type"] == "revision"}


# --- H4: отказ одной единицы не останавливает получение ---

def test_an_oversized_changeset_is_split_and_does_not_stop_receiving(two):
    a, b = two["a"], two["b"]
    a.write(*[doc(f"Запись {i}") for i in range(sync.PUSH_RECORDS + 1)])      # один пакет, 201 запись
    later = rid(b.write(doc("От другого")))
    b.exchange()
    a.exchange()
    assert sync.summary(a.conn, a.crystal)["unsent"] == 0
    assert a.conn.execute("SELECT 1 FROM atom WHERE id = %s", (later,)).fetchone() is not None


def test_a_whole_push_refused_by_the_server_rejects_the_unit_and_the_pull_still_runs(two):
    a, b = two["a"], two["b"]
    a.write(doc("Не пройдёт"))
    later = rid(b.write(doc("От другого")))
    b.exchange()

    def too_large(method, path, answer):
        if method == "POST" and path.endswith("/sync/push"):
            return sync.Answer(413, json.dumps({"code": "too_large", "detail": "too large"}).encode())
        return answer

    a.transport.rewrite = too_large
    a.exchange()
    assert a.conn.execute("SELECT state FROM sync_outbox").fetchall() == [("rejected",)]
    assert a.conn.execute("SELECT 1 FROM atom WHERE id = %s", (later,)).fetchone() is not None


# --- H5: размер порции ---

def test_a_page_too_large_for_the_client_is_fetched_in_smaller_pages(two, monkeypatch):
    a, b = two["a"], two["b"]
    made = [rid(a.write(doc(f"Запись {i}"))) for i in range(4)]
    a.exchange()
    monkeypatch.setattr(sync, "DOCS_MAX", 6)
    b.exchange()
    assert all(b.conn.execute("SELECT 1 FROM atom WHERE id = %s", (r,)).fetchone() for r in made)


def test_the_server_cuts_a_large_transaction_across_pages(two):
    server = two["server"]
    cursor, mark = sync_docs.last(server)
    records.commit(server, [records.Item("atom", doc(f"Одна транзакция {i}")) for i in range(3)], agent="person:anna")
    first = sync_docs.changes(server, after=cursor, mark=str(mark) if mark else None, limit=1)
    assert first["more"] is True and first["next"] == cursor + 1


def test_the_team_server_refuses_a_body_its_members_could_not_take(two):
    with pytest.raises(records.RecordError, match="larger than"):
        records.commit(two["server"], [records.Item("atom", doc("Ы" * (records.TEAM_PAYLOAD_MAX // 2 + 1)))],
                       agent="person:anna")


# --- H6: выключение и запись в то же время ---

def test_a_record_written_while_sync_is_being_turned_off_is_not_deleted(two, monkeypatch):
    a = two["a"]
    a.write(doc("Отправлена"))
    a.exchange()
    original = sync.purge
    written = {}

    def racing(conn, remote, **kw):
        written["id"] = rid(a.write(doc("Записана во время выключения")))
        return original(conn, remote, **kw)

    monkeypatch.setattr(sync, "purge", racing)
    with pytest.raises(sync.SyncError) as e:
        sync.disable(a.conn, "team", confirm=True, agent=a.agent)
    assert e.value.code == "unsent_records"
    assert label_on(a.conn, written["id"]) == "Записана во время выключения"


def test_disable_waits_for_a_unit_without_an_answer(two):
    a = two["a"]
    a.write(doc("Без ответа"))
    a.transport.drop_answer = 1
    with pytest.raises(sync.SyncError):
        a.exchange()
    with pytest.raises(sync.SyncError) as e:
        sync.disable(a.conn, "team", confirm=True, move_to=a.personal, agent=a.agent)
    assert e.value.code == "in_flight"


# --- M1: отказ роли — не отзыв доступа ---

def test_a_reader_does_not_write_locally_and_is_not_revoked(server_, world, kb, pg2, tmp_path, monkeypatch):
    r = connect(kb, server_(), pg2, tmp_path, "rita", role="reader")
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: r.transport)
    # отказ раньше сторожа копии — у api.submit (amemo.binding.refusal), с причиной; сторож остаётся страховкой
    with pytest.raises(api.Forbidden, match="reader"):
        r.write(doc("Читатель записал"))
    r.exchange()
    assert sync.get(r.conn, "team").state == "in_sync"


def test_a_403_on_a_forwarded_action_is_not_a_revocation(two):
    a = two["a"]
    record_id = rid(a.write(doc("Запись")))
    a.exchange()
    a.conn.execute("UPDATE remote SET role = 'member'")
    team.set_role(two["server"], a.uid, "reader", actor=uuid.UUID(two["world"]["admin"]["uid"]))
    with pytest.raises(sync.SyncError) as e:
        a.write(records=[(record_id, 1, doc("Правка читателя"))])
    assert e.value.status == 403
    assert sync.get(a.conn, "team").state != "revoked"


# --- M2: remote remove оставляет копию под охраной; переподключение ---

def test_remove_keeps_the_copy_guarded_and_add_reconnects_it(two, monkeypatch):
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Командная")))
    a.exchange()
    monkeypatch.setattr(remote_mod, "_request", lambda *args, **kw: {})          # отзыв токена на сервере
    gone = remote_mod.remove(a.conn, "team")
    assert gone["copy_kept"] is True
    assert sync.get(a.conn, "team").state == "detached"
    with pytest.raises(psycopg.errors.RaiseException):
        records.set_status(a.conn, "atom", record_id, "deprecated", agent=a.agent, reason="без сервера")
    code = team.invite(server, member=a.uid)["code"]
    joined = {}

    def join(method, url, *, body=None, token=None, opener=None):
        if url.endswith("/join/preview"):                  # remote.add asks what the invitation gives first
            return team.preview(server, body["code"])
        joined.update(team.join(server, body["code"], name=body["name"], uid=body["uid"], device=body["device"]))
        return joined

    monkeypatch.setattr(remote_mod, "_request", join)
    remote_mod.add(a.conn, "http://127.0.0.1:8767", code, agent=a.agent)
    a.transport.token = joined["token"]
    a.exchange()
    assert sync.get(a.conn, "team").state == "in_sync"
    assert a.conn.execute("SELECT confirmed FROM sync_known WHERE ref = %s", (record_id,)).fetchone() == (True,)


# --- M3: последняя правка не побеждает молча ---

def test_an_edit_without_a_base_revision_is_refused_on_a_team_server(two):
    from test_service_write import fact
    from test_team_service import auth
    http, world = two["http"], two["world"]
    made = http.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "payload": fact(label="Исходная")}]},
                     headers=auth(world, "member")).json()
    record_id = made["records"][0]["record_id"]
    response = http.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "record_id": record_id,
                                                              "payload": fact(label="Без базы")}]},
                         headers=auth(world, "member"))
    assert response.status_code == 422
    assert any(i["code"] == "base_revision_required" for i in response.json()["issues"])


# --- M4: придуманный id не перехватывает ключ ---

def test_a_crafted_old_uuid7_is_refused_by_push(two):
    rec = _record(doc("Придуманный id"))
    rec["id"] = "00000000-0000-7000-8000-000000000000"
    assert _push(two, _unit(rec)).status_code == 400


def test_a_key_resolves_to_a_personal_crystal_before_a_team_copy(two):
    a = two["a"]
    second = crystals.create(a.conn, "Второй личный", agent=a.agent)["id"]
    team_record = rid(a.write(doc("Командная", key="kb30")))
    personal = rid(a.write(doc("Личная во втором", key="kb30"), crystal=second))
    assert team_record != personal
    assert records.resolve(a.conn, "atm:kb30")[1] == personal


# --- M5: файлы push на сервере ---

def test_push_refuses_a_digest_that_is_not_a_digest(two):
    rec = _record(doc("Путь вместо хэша"))
    unit = _unit(rec, objects=[{"id": str(uuid7()), "kind": "file", "original_name": "x",
                                "versions": [{"n": 1, "digest": "sha256:../../etc/passwd", "size": 1}]}])
    assert _push(two, unit).status_code == 400


def test_push_never_adds_a_version_to_an_existing_object(two, tmp_path):
    _, oid, digest = _foreign_file(two, tmp_path)
    rec = _record({**doc("Новая версия чужого"), "sources": [{"object": f"obj:{oid}", "object_version": 2,
                                                             "digest": "sha256:" + "12" * 32, "quote": "x"}]})
    unit = _unit(rec, objects=[{"id": str(oid), "kind": "file", "original_name": "y",
                                "versions": [{"n": 2, "digest": "sha256:" + "12" * 32, "size": 1}]}])
    got = _push(two, unit).json()["units"][0]
    assert got["state"] == "rejected"
    assert two["server"].execute("SELECT count(*) FROM object_version WHERE object_id = %s",
                                 (oid,)).fetchone()[0] == 1


def test_objects_of_a_rejected_unit_are_not_kept(two):
    from test_team_service import auth
    http, world, server = two["http"], two["world"], two["server"]
    data = b"file of a rejected unit"
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    http.put(f"{V1}/sync/objects/{digest}", content=data,
             headers=auth(world, "member", **{"Content-Type": "application/octet-stream"}))
    oid = uuid7()
    rec = _record({**doc("Отклонится", kind="no_such_kind_code"), "sources": [
        {"object": f"obj:{oid}", "object_version": 1, "digest": digest, "quote": "x"}]})
    unit = _unit(rec, objects=[{"id": str(oid), "kind": "file", "original_name": "f.txt",
                                "versions": [{"n": 1, "digest": digest, "size": len(data)}]}])
    got = _push(two, unit).json()["units"][0]
    assert got["state"] == "rejected"
    assert server.execute("SELECT 1 FROM object WHERE id = %s", (oid,)).fetchone() is None


def _rejected_then_sent_again(two, files):
    """files: [(n, bytes)] of one new object; the first unit is refused by the check, the second is right."""
    from test_team_service import auth
    http, world, server = two["http"], two["world"], two["server"]
    oid = uuid7()
    versions, sources = [], []
    for n, data in files:
        digest = "sha256:" + hashlib.sha256(data).hexdigest()
        http.put(f"{V1}/sync/objects/{digest}", content=data,
                 headers=auth(world, "member", **{"Content-Type": "application/octet-stream"}))
        versions.append({"n": n, "digest": digest, "size": len(data)})
        sources.append({"object": f"obj:{oid}", "object_version": n, "digest": digest,
                        "quote": data.decode().split()[0]})
    objects_ = [{"id": str(oid), "kind": "file", "original_name": "f.txt", "versions": versions}]
    bad = _record({**doc("Отклонится", kind="no_such_kind_code"), "sources": sources})
    assert _push(two, _unit(bad, objects=objects_)).json()["units"][0]["state"] == "rejected"
    good = _record({**doc("Принята"), "sources": sources})
    got = _push(two, _unit(good, objects=objects_)).json()["units"][0]
    assert got["state"] == "accepted", got
    rows = server.execute("SELECT n, digest FROM object_version WHERE object_id = %s ORDER BY n", (oid,)).fetchall()
    assert rows == [(v["n"], v["digest"]) for v in versions]


def test_a_file_of_a_refused_unit_can_be_sent_again(two):
    # second reading r2-sync-1: the store kept the version of the refused unit; the same bytes are taken again
    _rejected_then_sent_again(two, [(1, "первая редакция файла".encode())])


def test_two_versions_of_a_refused_unit_can_be_sent_again(two):
    _rejected_then_sent_again(two, [(1, "первая редакция".encode()), (2, "вторая редакция".encode())])

# --- M6: один плохой файл не мешает остальным ---

def test_one_failing_file_does_not_stop_the_others(two):
    b = two["b"]
    rows = []
    for content in (b"missing on the server", b"present"):
        oid = uuid7()
        digest = "sha256:" + hashlib.sha256(content).hexdigest()
        b.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'f', now())",
                       (oid,))
        b.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                       "VALUES (%s, 'file', 1, %s, %s, now())", (oid, digest, len(content)))
        b.conn.execute("INSERT INTO sync_object (object_id, remote, origin) SELECT %s, id, 'pulled' FROM remote",
                       (oid,))
        rows.append((oid, digest, content))

    def files(method, path, answer):
        if "/sync/objects/" in path:
            if rows[0][1] in path:
                return sync.Answer(404, b'{"code": "not_found"}')
            return sync.Answer(200, rows[1][2], "application/octet-stream")
        return answer

    b.transport.rewrite = files
    assert sync.fetch_files(b.conn, sync.get(b.conn, "team"), b.transport, b.store) == 1
    assert b.store.content(rows[1][0], 1).read_bytes() == rows[1][2]
    assert b.conn.execute("SELECT attempts FROM sync_fetch WHERE digest = %s", (rows[0][1],)).fetchone() == (1,)


# --- M7: что получает читатель ---

def test_person_documents_are_only_those_the_page_refers_to(two):
    a = two["a"]
    a.write(doc("Запись Алекса"))
    a.exchange()
    batch = sync_docs.changes(two["server"])
    uids = {d["uid"] for d in batch["documents"] if d["type"] == "person"}
    vera = two["world"]["reader"]["uid"]                     # читатель ничего не писал
    assert vera not in uids and a.uid in uids


def test_candidates_from_other_crystals_are_scrubbed(two):
    server = two["server"]
    other = crystals.create(server, "Закрытый", agent="person:anna")["id"]
    hidden = records.commit(server, [records.Item("atom", doc("Закрытая"))], agent="person:anna",
                            crystal=other).revisions[0].record_id
    mine = records.commit(server, [records.Item("atom", doc("Своя"))], agent="person:anna").revisions[0].record_id
    report = {"issues": [{"code": "duplicate", "details": {"candidates": [{"ref": f"atm:{hidden}"},
                                                                          {"ref": f"atm:{mine}"}]}}]}
    sync_docs._scrub_candidates(server, sync_docs.team_crystal(server), [report])
    assert report["issues"][0]["details"]["candidates"] == [{"ref": f"atm:{mine}"}]


# --- M8: документы с id личных строк ---

def test_documents_with_ids_of_personal_rows_are_parked(two):
    a, b = two["a"], two["b"]
    p1 = rid(b.write(doc("Личная 1"), crystal=None))
    p2 = rid(b.write(doc("Личная 2"), crystal=None))
    link = records.commit(b.conn, [], [{"rel": "see_also", "src": f"atm:{p1}", "dst": f"atm:{p2}"}],
                          agent=b.agent).links[0]
    a.write(doc("Командная"))
    a.exchange()
    batch = page(b)
    record = next(d for d in batch["documents"] if d["type"] == "record")
    team_link = {"type": "link", "id": str(link), "rel": "see_also", "src": record["id"], "dst": record["id"],
                 "changeset": str(uuid7()), "agent": "person:alex", "created_at": "2026-12-14T00:00:00+00:00",
                 "retired_at": "2026-12-14T00:00:01+00:00", "retired_by": str(uuid7())}
    batch["documents"].append(team_link)
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch)
    assert b.conn.execute("SELECT retired_at FROM link WHERE id = %s", (link,)).fetchone() == (None,)


def test_an_unknown_server_agent_is_not_mapped_to_the_local_person(two):
    b = two["b"]
    work = sync._Apply(b.conn, sync.get(b.conn, "team"), [])
    assert work.agent(b.agent) != b.agent                    # тот же текст имени, но человек сервера неизвестен


def test_texts_under_a_former_uid_of_mine_come_back_as_mine(two):
    """Кристалл отключили, id сменили и подключили снова: свои тексты под прежним uid — не чужие «Анна (2)»."""
    from amemo import people
    from amemo.catalyst import credits
    a, b = two["a"], two["b"]
    b.conn.execute("INSERT INTO person_was (uid) VALUES (%s)", (a.uid,))
    a.write(doc("Под прежним id"))
    a.exchange()
    b.exchange()
    rev, agent, person = b.conn.execute(
        "SELECT r.id::text, cs.agent, cs.person::text FROM atom_revision r JOIN changeset cs ON cs.id = r.changeset_id "
        "WHERE r.payload->'label'->>'ru' = 'Под прежним id'").fetchone()
    told = credits.revisions(b.conn, [rev])[rev]
    assert (agent, person, told["writer"], told["person"]["uid"]) == (b.agent, b.uid, b.agent, b.uid)
    assert a.uid not in {p["who"] for p in people.listing(b.conn, b.uid)["met"]}


# --- M9: порядок единиц по ссылкам ---

def test_a_published_chain_goes_in_reference_order(two):
    a, b = two["a"], two["b"]
    target = rid(a.write(doc("Цель"), crystal=None))
    source = rid(a.write(doc("Ссылается", about=[f"atm:{target}"]), crystal=None))
    a.write(records=[(target, 1, doc("Цель, правка"))], crystal=None)       # у цели ревизия новее
    publish(a, [source], with_links=True)
    a.exchange()
    assert a.conn.execute("SELECT count(*) FROM sync_outbox WHERE state = 'rejected'").fetchone()[0] == 0
    b.exchange()
    assert label_on(b.conn, source) == "Ссылается" and label_on(b.conn, target) == "Цель, правка"


# --- мелкие ---

def test_l1_any_error_of_one_crystal_is_recorded_and_others_go_on(two, monkeypatch):
    a = two["a"]
    calls = []

    def boom(conn, name, **kw):
        calls.append(name)
        raise KeyError("created_at")

    monkeypatch.setattr(sync, "exchange", boom)
    sync._BACKOFF.clear()
    assert sync.exchange_all(a.conn) is True
    assert sync.get(a.conn, "team").state == "conflict"
    assert sync.exchange_all(a.conn) is True and calls == ["team"]          # L5: пауза своя у кристалла
    sync._BACKOFF.clear()


def test_l2_a_rebuilt_server_gets_no_push(two):
    a = two["a"]
    a.write(doc("Не уйдёт на чужую базу"))
    a.conn.execute("UPDATE remote SET base = %s", (uuid7(),))
    with pytest.raises(sync.SyncError):
        a.exchange()
    assert not [c for c in a.transport.calls if c[0] in ("POST", "PUT")]


def test_l4_a_huge_revision_number_is_refused(two):
    rec = _record(doc("Огромный номер"))
    rec["n"] = 2_147_483_647
    got = _push(two, _unit(rec)).json()["units"][0]                     # новая запись выше NEW_N_MAX — отказ единицы
    assert got["state"] == "rejected" and got["report"]["issues"][0]["code"] == "revision_too_high"


def test_l6_an_empty_batch_is_refused_and_links_alone_to_unknown_records_are_not_written(two):
    a = two["a"]
    with pytest.raises(api.BadRequest, match="proposals"):
        api.submit(a.conn, a.store, None, agent=a.agent, proposals=[], links=[])
    # links alone are a batch since «Выбрать решение»; ends that do not exist are still refused
    with pytest.raises((api.BadRequest, api.CheckRejected)):
        api.submit(a.conn, a.store, None, agent=a.agent, proposals=[],
                   links=[{"rel": "see_also", "src": f"atm:{uuid7()}", "dst": f"atm:{uuid7()}"}])


def test_links_alone_from_a_record_not_sent_yet_stay_here_until_the_exchange(two):
    """A link whose one end the server does not know yet is written here and leaves with the next exchange: sent
    at once, the server would refuse it, and the person would not see why."""
    a = two["a"]
    known = a.write(doc("Известная"))["records"][0]["ref"]
    a.exchange()
    fresh = a.write(doc("Ещё не ушла"))["records"][0]["ref"]
    before = len(a.transport.sent)
    a.write(links=[{"rel": "see_also", "src": fresh, "dst": known}])
    assert len(a.transport.sent) == before
    ends = sorted([fresh.removeprefix("atm:"), known.removeprefix("atm:")])
    assert a.conn.execute("SELECT count(*) FROM link WHERE least(src_atom, dst_atom)::text = %s "
                          "AND greatest(src_atom, dst_atom)::text = %s AND retired_at IS NULL", ends).fetchone()[0] == 1
