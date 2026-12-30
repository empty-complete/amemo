"""Находки повторной проверки PR #175 (план 2026-12-14-amemo-crystal-sync, раздел «После проверки»): по тесту на
каждую, который падал на коде до исправления."""
import json
import uuid

import pytest

from amemo import sync
from sync_support import doc, publish
from conftest import app_connect

pytest_plugins = ["test_team_service", "sync_support"]

V1 = "/api/v1"


def rid(result) -> uuid.UUID:
    return uuid.UUID(str(result["records"][0]["record_id"]))


# --- H4 (остаток): 5xx на отправке не мешает получению ---

def test_a_push_failing_with_5xx_does_not_stop_the_pull(two):
    a, b = two["a"], two["b"]
    a.write(doc("Сервер падает на ней"))
    later = rid(b.write(doc("От другого")))
    b.exchange()

    def broken(method, path, answer):
        if method == "POST" and path.endswith("/sync/push"):
            return sync.Answer(500, json.dumps({"code": "internal", "detail": "boom"}).encode())
        return answer

    a.transport.rewrite = broken
    with pytest.raises(sync.SyncError):
        a.exchange()
    assert a.conn.execute("SELECT 1 FROM atom WHERE id = %s", (later,)).fetchone() is not None


# --- P1: путь источника не заставляет сервер читать файл ---

def test_a_member_cannot_make_the_team_server_read_a_file_by_path(two, docs):
    from test_service_write import fact
    from test_team_service import auth
    http, world, server = two["http"], two["world"], two["server"]
    (docs / "Заметки").mkdir(exist_ok=True)
    (docs / "Заметки" / "секрет.md").write_text("# Секрет\n\n## Пункт\n\nТайна оператора.\n", encoding="utf-8")
    payload = fact(label="Ссылка на файл сервера",
                   sources=[{"path": "Заметки/секрет.md", "selectors": [{"type": "heading", "value": "Пункт"}],
                             "quote": "Тайна оператора."}])
    response = http.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "payload": payload}]},
                         headers=auth(world, "member"))
    assert response.status_code == 422
    assert any(i["code"] == "source_unresolved" for i in response.json()["issues"])
    assert server.execute("SELECT 1 FROM object_path WHERE path = 'Заметки/секрет.md'").fetchone() is None


def test_a_forwarded_edit_does_not_send_a_local_path(two):
    from amemo import api
    a = two["a"]
    record_id = rid(a.write(doc("На сервере")))
    a.exchange()
    with pytest.raises(api.BadRequest, match="not a path on this device"):
        a.write(records=[(record_id, 1, {**doc("Правка с файлом"), "sources": [{"path": "мой.md", "quote": "x"}]})])


# --- M7 (остаток): тексты замечаний без id других кристаллов ---

def test_issue_messages_carry_no_ids_of_other_crystals(two):
    from amemo import crystals, records, sync_docs
    server = two["server"]
    other = crystals.create(server, "Закрытый", agent="person:anna")["id"]
    hidden = records.commit(server, [records.Item("atom", doc("Закрытая"))], agent="person:anna",
                            crystal=other).revisions[0].record_id
    mine = records.commit(server, [records.Item("atom", doc("Своя"))], agent="person:anna").revisions[0].record_id
    report = {"issues": [{"code": "conflict", "message": f"under the same conditions: atm:{hidden}, atm:{mine}",
                          "details": {"note": f"see ent:{hidden}", "candidates": [{"ref": f"atm:{hidden}"}]}}]}
    sync_docs._scrub_candidates(server, sync_docs.team_crystal(server), [report])
    text = json.dumps(report)
    assert str(hidden) not in text
    assert f"atm:{mine}" in report["issues"][0]["message"]
    assert report["issues"][0]["details"]["candidates"] == []


# --- N5: запись, зафиксированная во время amemo team init, попадает в журнал ---

def _dsn(conn) -> str:
    from psycopg.conninfo import conninfo_to_dict, make_conninfo
    params = conninfo_to_dict(conn.info.dsn)
    params["password"] = conn.info.password
    return make_conninfo(**params)


def test_a_record_committed_while_team_init_runs_is_logged(pg2, monkeypatch):
    from amemo import db, team
    from amemo.ids import uuid7
    db.prepare(pg2)
    writer = app_connect(_dsn(pg2))                    # своя транзакция, ещё не зафиксирована
    atom = uuid7()
    writer.execute("INSERT INTO atom (id, kind, status, created_at, status_changed_at) "
                   "VALUES (%s, 'document', 'draft', now(), now())", (atom,))
    original = team._invite

    def commit_meanwhile(*args, **kw):
        writer.commit()                                     # писатель фиксируется, пока init ещё идёт
        return original(*args, **kw)

    monkeypatch.setattr(team, "_invite", commit_meanwhile)
    try:
        team.init(pg2)
    finally:
        writer.close()
    logged = pg2.execute("SELECT count(*) FROM sync_log WHERE kind = 'atom' AND ref = %s", (atom,)).fetchone()[0]
    assert logged >= 1


# --- N7: свой файл по содержимому — сначала личный объект, объект копии — последним ---

def test_a_personal_file_prefers_a_personal_object_over_a_team_copy_object(two):
    import hashlib

    from amemo import objects
    a = two["a"]
    content = "# Общий\n\n## Пункт\n\nОдин текст.\n"
    (a.docs / "личный.md").write_text(content, encoding="utf-8")
    mine = objects.ingest(a.conn, a.store, a.docs, "личный.md", agent=a.agent)
    early = uuid.UUID("01900000-0000-7000-8000-000000000001")   # объект копии с ранним id (2024 год)
    digest = "sha256:" + hashlib.sha256(content.encode()).hexdigest()
    a.conn.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'общий.md', now())",
                   (early,))
    a.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                   "VALUES (%s, 'file', 1, %s, %s, now())", (early, digest, len(content.encode())))
    a.conn.execute("INSERT INTO sync_object (object_id, remote, origin) SELECT %s, id, 'pulled' FROM remote", (early,))
    (a.docs / "ещё.md").write_text(content, encoding="utf-8")
    again = objects.ingest(a.conn, a.store, a.docs, "ещё.md", agent=a.agent)
    assert again.object_id == mine.object_id != early


# --- N8: присланный файл — свой у каждого участника ---

def test_one_members_push_does_not_take_the_staged_file_of_another(two):
    import hashlib

    from amemo.ids import uuid7
    from test_sync_server import body
    from test_team_service import auth
    http, world, server = two["http"], two["world"], two["server"]
    data = "# Общий\n\n## Пункт\n\nОдин файл у двоих.\n".encode()
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    octet = {"Content-Type": "application/octet-stream"}
    for role in ("member", "admin"):                        # оба присылают один и тот же файл, до push
        assert http.put(f"{V1}/sync/objects/{digest}", content=data,
                        headers=auth(world, role, **octet)).status_code == 200

    def unit(label):
        oid = uuid7()
        rec = {"id": str(uuid7()), "revision": str(uuid7()), "n": 1,
               "payload": {**doc(label), "sources": [{"object": f"obj:{oid}", "object_version": 1, "digest": digest,
                                                       "selectors": [{"type": "heading", "value": "Пункт"}],
                                                       "quote": "Один файл у двоих."}]}}
        return {"id": str(uuid7()), "records": [rec], "links": [],
                "objects": [{"id": str(oid), "kind": "file", "original_name": "общий.md",
                             "versions": [{"n": 1, "digest": digest, "size": len(data)}]}]}

    first = http.post(f"{V1}/sync/push", json=body(server, unit("Первый")), headers=auth(world, "member")).json()
    second = http.post(f"{V1}/sync/push", json=body(server, unit("Второй")), headers=auth(world, "admin")).json()
    assert first["units"][0]["state"] == "accepted", first
    assert second["units"][0]["state"] == "accepted", second


# --- N6: опубликованный личный объект не принимает версии с сервера ---

def test_a_published_object_takes_no_versions_from_the_server(two):
    import hashlib

    from amemo import objects, records
    from amemo.ids import uuid7
    a = two["a"]
    (a.docs / "отчёт.md").write_text("# Отчёт\n\n## Пункт\n\nЛичный отчёт.\n", encoding="utf-8")
    version = objects.ingest(a.conn, a.store, a.docs, "отчёт.md", agent=a.agent)
    personal = records.commit(a.conn, [records.Item("atom", {**doc("С файлом"), "sources": [
        {"object": f"obj:{version.object_id}", "object_version": 1, "digest": version.digest,
         "quote": "Личный отчёт."}]})], agent=a.agent).revisions[0].record_id
    publish(a, [personal])
    remote = sync.get(a.conn, "team")
    batch = {"format": "amem.sync/1", "base": str(remote.base), "crystal": str(remote.crystal),
             "after": remote.cursor, "next": remote.cursor, "mark": str(remote.cursor_mark), "more": False,
             "ontology": _schema(a.transport.request),
             "documents": [{"type": "object", "id": str(version.object_id), "kind": "file", "original_name": "x",
                            "created_at": "2026-12-14T00:00:00+00:00",
                            "versions": [{"n": 1, "digest": version.digest, "size": 1,
                                          "recorded_at": "2026-12-14T00:00:00+00:00"},
                                         {"n": 2, "digest": "sha256:" + hashlib.sha256(b"x").hexdigest(),
                                          "size": 1, "recorded_at": "2026-12-14T00:00:00+00:00"}]}]}
    sync.apply_batch(a.conn, remote, batch)
    assert a.conn.execute("SELECT max(n) FROM object_version WHERE object_id = %s",
                          (version.object_id,)).fetchone()[0] == 1
    assert uuid7()


# --- N3: отложенные — без повторов, с пределом, не переписываются целиком ---

def _schema(request) -> dict:
    """The package with the schema of the server: it goes with every page."""
    return request("GET", f"{V1}/sync/state").json()["ontology"]


def _page(member) -> dict:
    remote = sync.get(member.conn, "team")
    params = {"after": remote.cursor}
    if remote.cursor:
        params["mark"] = str(remote.cursor_mark)
    return member.transport.request("GET", f"{V1}/sync/changes", params=params).json()


def _broken_revision(batch) -> dict:
    from amemo import canon
    from amemo.ids import uuid7
    revision = next(d for d in batch["documents"] if d["type"] == "revision")
    bad = {**revision, "payload": {**revision["payload"], "about": [f"atm:{uuid7()}"]}}
    bad["content_hash"] = canon.content_hash(bad["payload"])
    return bad


def test_a_parked_document_is_kept_once_and_its_row_is_not_rewritten(two):
    a, b = two["a"], two["b"]
    a.write(doc("Первая"))
    a.exchange()
    batch = _page(b)
    bad = _broken_revision(batch)
    batch["documents"] = [d for d in batch["documents"] if d.get("id") != bad["id"]] + [bad]
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch)
    first = b.conn.execute("SELECT id, attempts FROM sync_parked").fetchall()
    assert len(first) == 1 and first[0][1] == 1
    a.write(doc("Вторая"))                                   # следующая порция что-то приносит
    a.exchange()
    batch = _page(b)
    batch["documents"].append(bad)                           # тот же документ снова: одна строка, не две
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch)
    again = b.conn.execute("SELECT id, attempts FROM sync_parked").fetchall()
    assert len(again) == 1
    a.write(doc("Третья"))                                   # порция без этого документа: строка — та же, на месте
    a.exchange()
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), _page(b))
    rows = b.conn.execute("SELECT id, attempts FROM sync_parked").fetchall()
    assert len(rows) == 1 and rows[0][0] == again[0][0] and rows[0][1] == again[0][1] + 1
    remote = sync.get(b.conn, "team")
    empty = {**batch, "after": remote.cursor, "next": remote.cursor, "documents": [], "more": False}
    sync.apply_batch(b.conn, remote, empty)                  # пустая порция отложенные не трогает
    assert b.conn.execute("SELECT id, attempts FROM sync_parked").fetchall() == rows


def test_past_the_bound_the_exchange_stops_visibly_and_drops_nothing(two, monkeypatch):
    from amemo import canon
    from amemo.ids import uuid7
    a, b = two["a"], two["b"]
    a.write(doc("Одна"), doc("Другая"))
    a.exchange()
    monkeypatch.setattr(sync, "PARKED_MAX", 1)
    batch = _page(b)
    for d in batch["documents"]:
        if d["type"] == "revision":
            d["payload"] = {**d["payload"], "about": [f"atm:{uuid7()}"]}
            d["content_hash"] = canon.content_hash(d["payload"])
    before = sync.get(b.conn, "team").cursor
    with pytest.raises(sync.SyncError) as e:
        sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch)
    assert e.value.code == "too_many_parked" and e.value.state == "conflict"
    assert sync.get(b.conn, "team").cursor == before                         # отметка стоит: ничего не потеряно
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0


# --- N4: старый документ не возвращает старые статус и папку ---

def _record_batch(member, record: dict) -> dict:
    remote = sync.get(member.conn, "team")
    return {"format": "amem.sync/1", "base": str(remote.base), "crystal": str(remote.crystal),
            "after": remote.cursor, "next": remote.cursor + 1, "mark": str(remote.cursor_mark), "more": False,
            "ontology": _schema(member.transport.request), "documents": [record]}


def test_an_older_record_document_does_not_restore_an_older_status(two):
    a, b = two["a"], two["b"]
    record_id = rid(a.write(doc("Статус")))
    a.exchange()
    b.exchange()
    record = next(d for d in _page_from(b, 0)["documents"] if d["type"] == "record" and d["id"] == str(record_id))
    newer = {**record, "status": "deprecated", "status_log": []}
    older = {**record, "status": "draft", "status_log": []}
    batch = _record_batch(b, newer)
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch)
    # документ, пришедший с журнала раньше (отметка меньше), отложен и пробуется после — порядок по журналу сервера
    b.conn.execute("INSERT INTO sync_parked (remote, kind, ref, seq, doc, reason) SELECT id, 'record', %s, %s, %s, "
                   "'test' FROM remote", (str(record_id), batch["next"] - 1, json.dumps(older)))
    person = {"type": "person", "uid": a.uid, "name": "Алекс"}
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), _record_batch(b, person))
    assert b.conn.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0] == "deprecated"
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0


def test_a_parked_document_superseded_by_a_newer_one_is_dropped(two):
    a, b = two["a"], two["b"]
    record_id = rid(a.write(doc("Папка")))
    a.exchange()
    b.exchange()
    record = next(d for d in _page_from(b, 0)["documents"] if d["type"] == "record" and d["id"] == str(record_id))
    broken = {**record, "folder": "x" * 1000, "status_log": []}           # не проходит проверку — отложен
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), _record_batch(b, broken))
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 1
    newer = {**record, "folder": "Новая", "status_log": []}
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), _record_batch(b, newer))
    assert b.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0
    assert b.conn.execute("SELECT folder FROM atom WHERE id = %s", (record_id,)).fetchone()[0] == "Новая"


def _page_from(member, after: int) -> dict:
    return member.transport.request("GET", f"{V1}/sync/changes", params={"after": after}).json()


# --- N2: отложенное меняет видимое состояние ---

def test_parked_documents_make_the_copy_partial_and_say_which_records(two, tmp_path, capsys, monkeypatch):
    from amemo import api, cli
    a, b = two["a"], two["b"]
    record_id = rid(a.write(doc("Неполная")))
    a.exchange()
    batch = _page(b)
    bad = _broken_revision(batch)
    batch["documents"] = [d for d in batch["documents"] if d.get("id") != bad["id"]] + [bad]
    sync.apply_batch(b.conn, sync.get(b.conn, "team"), batch)
    assert sync.get(b.conn, "team").state == "partial"
    listed = {c["id"]: c for c in api.crystal_list(b.conn)["crystals"]}
    remote = listed[str(b.crystal)]["remote"]
    assert remote["state"] == "partial" and remote["parked"] == 1
    assert remote["parked_reasons"][0]["count"] == 1 and "not a record of the connected crystal" in \
        remote["parked_reasons"][0]["reason"]
    assert remote["incomplete"] == [f"atm:{record_id}"]
    assert "set aside" in remote["error"]
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: b.transport)
    env = {"AMEMO_DSN": _dsn(b.conn), "HOME": str(tmp_path / "home"), "USER": "bella",
           "AMEMO_DATA": str(tmp_path / "objects"), "AMEMO_STATE": str(tmp_path / "state")}
    assert cli.main(["remote", "status"], env=env) == 0
    out = capsys.readouterr().out
    assert "partial" in out and "1 set aside" in out and f"atm:{record_id}" in out
    # что не хватало, пришло — копия снова полная
    b.conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL WHERE name = 'team'")
    b.conn.execute("DELETE FROM sync_parked")
    b.exchange()
    assert sync.get(b.conn, "team").state == "in_sync"


# --- M2 (остаток): ревизия, которую сервер потерял, видна и отправляется снова только по просьбе ---

def test_a_revision_the_server_lost_is_shown_and_sent_again_only_on_request(two):
    from amemo import records
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Было на сервере")))
    a.exchange()
    # ревизия, которую сервер знал до восстановления из копии: у сервера её больше нет
    with sync.applying(a.conn, a.crystal):
        lost = records.commit(a.conn, [records.Item("atom", doc("Потеряно сервером"), record_id, checkpoint=True)],
                              agent=a.agent).revisions[0].revision_id
        a.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'revision', false "
                       "FROM remote", (lost,))
    a.exchange()
    assert sync.get(a.conn, "team").state == "partial"
    assert sync.summary(a.conn, a.crystal)["lost"] == 1
    on_server = "SELECT count(*) FROM atom_revision WHERE atom_id = %s"
    assert server.execute(on_server, (record_id,)).fetchone()[0] == 1          # само не отправлено
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert done["resent"] == [f"atm:{record_id}"]
    texts = [r[0] for r in server.execute("SELECT payload->'label'->>'ru' FROM atom_revision WHERE atom_id = %s "
                                          "ORDER BY n", (record_id,))]
    assert texts[-1] == "Потеряно сервером"
    # сервер не ушёл вперёд: та же ревизия с тем же id — копия снова полная
    assert server.execute("SELECT 1 FROM atom_revision WHERE id = %s", (lost,)).fetchone() is not None
    assert sync.summary(a.conn, a.crystal)["lost"] == 0
    assert sync.get(a.conn, "team").state == "in_sync"
    assert a.conn.execute("SELECT 1 FROM atom_revision WHERE id = %s", (lost,)).fetchone() is not None


# --- N1: правка модели уходит от модели и не поднимает статус ---

MODEL = "model:claude"


def _model_write(member, payload, record_id=None, base=None):
    from amemo import api
    proposal = {"target": "atom", "payload": payload}
    if record_id is not None:
        proposal |= {"record_id": str(record_id), "base_revision": base}
    return api.submit(member.conn, member.store, member.docs, agent=MODEL, proposals=[proposal],
                      crystal=str(member.crystal))


def test_a_model_revision_accepted_locally_goes_to_the_server_as_the_model(two):
    from amemo import records
    a, server = two["a"], two["server"]
    a.transport.cut = True
    record_id = rid(a.write(doc("Текст человека")))
    with pytest.raises(sync.SyncError):
        sync.push(a.conn, "team", a.transport)               # единица человека поставлена
    edit = _model_write(a, doc("Текст модели"), record_id, 1)["records"][0]
    assert edit["review_state"] == "pending"                 # правка моделью записи человека ждёт решения
    with sync.local_writes(a.conn):
        records.decide(a.conn, "atom", uuid.UUID(edit["revision_id"]), True, agent=a.agent)
    a.transport.cut = False
    a.exchange()
    agent, status = server.execute(
        "SELECT c.agent, a.status FROM atom a JOIN atom_current r ON r.atom_id = a.id "
        "JOIN changeset c ON c.id = r.changeset_id WHERE a.id = %s", (record_id,)).fetchone()
    assert agent == f"{MODEL}.alex"                          # не от имени человека
    assert status != "verified"                              # и без статуса, который даёт запись человека
    label = server.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                           (record_id,)).fetchone()[0]
    assert label == "Текст модели"


def test_a_person_edit_of_a_model_unsent_record_goes_as_the_person(two):
    a, server = two["a"], two["server"]
    a.transport.cut = True
    record_id = rid(_model_write(a, doc("Черновик модели")))
    with pytest.raises(sync.SyncError):
        sync.push(a.conn, "team", a.transport)
    a.write(records=[(record_id, 1, doc("Проверено человеком"))])
    a.transport.cut = False
    a.exchange()
    agent = server.execute("SELECT c.agent FROM atom_current r JOIN changeset c ON c.id = r.changeset_id "
                           "WHERE r.atom_id = %s", (record_id,)).fetchone()[0]
    assert agent.startswith("person:")
    assert a.conn.execute("SELECT count(*) FROM sync_outbox WHERE %s = ANY(records)", (record_id,)).fetchone()[0] == 1


def test_a_forwarded_model_edit_reaches_the_server_as_the_model(two):
    a, server = two["a"], two["server"]
    record_id = rid(_model_write(a, doc("Модель создала")))
    a.exchange()
    _model_write(a, doc("Модель правит"), record_id, 1)
    agent = server.execute("SELECT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                           "WHERE r.atom_id = %s ORDER BY r.n DESC LIMIT 1", (record_id,)).fetchone()[0]
    assert agent == f"{MODEL}.alex"


# --- C1 (остаток): в остановленном обмене свой текст всегда можно забрать ---

def test_a_removed_member_gets_the_text_of_an_unanswered_unit_out(two):
    from amemo import team
    a, server, world = two["a"], two["server"], two["world"]
    record_id = rid(a.write(doc("Ушла без ответа")))
    a.transport.drop_answer = 1
    a.transport.rewrite = _no_pull                          # и получение в том же обмене не удалось
    with pytest.raises(sync.SyncError):
        a.exchange()
    a.transport.rewrite = None
    assert a.conn.execute("SELECT state FROM sync_outbox").fetchall() == [("sent",)]
    team.remove(server, a.uid, actor=uuid.UUID(world["admin"]["uid"]))
    with pytest.raises(sync.SyncError):
        a.exchange()
    assert sync.get(a.conn, "team").state == "revoked"
    done = sync.disable(a.conn, "team", confirm=True, move_to=a.personal, agent=a.agent)
    assert done["moved"] == 1
    assert a.conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (record_id,)).fetchone()[0] == a.personal
    a.write(records=[(record_id, 1, doc("Правлю у себя"))], crystal=None)       # и правится в личном кристалле
    assert a.conn.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                          (record_id,)).fetchone()[0] == "Правлю у себя"
    assert a.conn.execute("SELECT state FROM sync_outbox").fetchall() == []    # копия удалена вместе с очередью


def _no_pull(method, path, answer):
    """Получение изменений не отвечает (сервер жив, но порции не отдаёт)."""
    if path.endswith("/sync/changes"):
        return sync.Answer(503, json.dumps({"code": "unavailable", "detail": "busy"}).encode())
    return answer


# --- R3-1: в остановленном обмене запись единицы без ответа только выносится, не правится на месте ---

def test_a_record_of_an_unanswered_unit_is_not_edited_in_place_while_stopped(two):
    import psycopg
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Ушла без ответа")))
    a.transport.drop_answer = 1
    a.transport.rewrite = _no_pull
    with pytest.raises(sync.SyncError):
        a.exchange()
    a.transport.rewrite = None
    remote = sync.get(a.conn, "team")
    sync.set_state(a.conn, remote.id, "format_newer", "test")             # обмен остановлен
    with pytest.raises(psycopg.errors.RaiseException, match="move it to a personal crystal"):
        a.write(records=[(record_id, 1, doc("Правка в остановке"))])
    a.conn.execute("UPDATE remote SET sync_state = NULL WHERE id = %s", (remote.id,))   # amemo обновили
    a.exchange()
    assert server.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                          (record_id,)).fetchone()[0] == "Ушла без ответа"
    assert sync.get(a.conn, "team").state == "in_sync"


def test_a_revision_the_server_does_not_have_is_found_from_data_not_flags(two):
    from amemo import records
    a = two["a"]
    record_id = rid(a.write(doc("На сервере")))
    a.exchange()
    with sync.applying(a.conn, a.crystal):                              # ревизия без всякой пометки: сервер о ней не знает
        records.commit(a.conn, [records.Item("atom", doc("Только здесь"), record_id, checkpoint=True)],
                       agent=a.agent)
    a.exchange()
    assert sync.get(a.conn, "team").state == "partial"
    assert sync.summary(a.conn, a.crystal)["lost"] == 1


# --- R3-2: часы устройства впереди не мешают статусам и папкам сервера ---

def test_a_status_and_folder_change_reaches_a_device_whose_clock_is_ahead(two, monkeypatch):
    from datetime import datetime, timedelta, timezone

    from amemo import folders, records
    a, server = two["a"], two["server"]
    ahead = datetime.now(timezone.utc) + timedelta(days=1)
    with monkeypatch.context() as patch:
        patch.setattr(records, "_now", lambda: ahead)
        record_id = rid(a.write(doc("Часы впереди")))
    a.exchange()
    records.set_status(server, "atom", record_id, "deprecated", agent="person:anna", reason="устарела")
    a.exchange()
    assert a.conn.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0] == "deprecated"
    folders.move(server, f"atm:{record_id}", "Архив", agent="person:anna")
    a.exchange()
    assert a.conn.execute("SELECT folder FROM atom WHERE id = %s", (record_id,)).fetchone()[0] == "Архив"


# --- R3-3: номер ревизии — один предел на сервере и у участника ---

def test_the_server_and_the_client_share_one_revision_limit(kb):
    import inspect

    from amemo import db, numbering, records, sync_docs
    db.prepare(kb)
    check = kb.execute("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'atom_revision_n_max'"
                       ).fetchone()[0]
    assert str(numbering.N_MAX) in check                    # ограничение базы — тот же предел
    for module, name in ((sync, "numbering.N_MAX"), (records, "numbering.N_MAX"), (sync_docs, "numbering.NEW_N_MAX")):
        source = inspect.getsource(module)
        assert name in source                                # пределы берутся из одного места
        assert "N_MAX =" not in source                       # и нигде не заданы своим числом


# Пути записи ревизии: каждый вызывает records.commit, а тот — единственный INSERT ревизии (records._write_revision).
# Проверены вызовом против записи на последнем номере: check (HTTP /submit, MCP amemo_submit, push) и review (решение
# очереди) — в test_a_record_at_the_last_revision_number_is_refused_on_every_write_path; остальные вызывающие
# (подборки, обновление прежних объектов, разбиение, обогащение — все с готовыми Item) — тем же вызовом records.commit
# с их агентами в test_records_commit_refuses_a_revision_past_the_limit_for_every_caller. sync_docs пишет через
# records.commit только связи. Применение порции участником (sync) проверяет номер до вставки. cards.publish_copy
# (литература 10.8) пишет только новую запись — копию карточки с первой ревизией. needs («Вернуть» ответа) отдаёт
# готовый Item с прежним текстом — тот же вызов. tags (те же слова в другой разметке) — тоже готовый Item.
# merges (общий текст двух записей и шаг назад) — готовый Item с базой: тот же вызов. exchange (отмена загрузки
# возвращает прежний текст) — тоже готовый Item.
WRITE_PATHS = {"check/__init__.py", "review.py", "bundle.py", "legacy_entities.py", "derived.py", "enrichment.py",
               "sync_docs.py", "cards.py", "needs.py", "tags.py", "merges.py", "exchange.py"}


def test_the_list_of_revision_write_paths_is_complete():
    """Текстовый поиск — только проверка, что список путей полон: новый вызывающий records.commit или новая вставка
    ревизии требует теста вызовом."""
    import pathlib
    import re

    import amemo
    root = pathlib.Path(amemo.__file__).parent
    inserts = sorted(str(p.relative_to(root)) for p in root.rglob("*.py")
                     if re.search(r"INSERT INTO\s+(atom_revision|\{\w+\}_revision)", p.read_text(encoding="utf-8")))
    assert inserts == ["records.py", "sync.py"]
    assert len(re.findall(r"INSERT INTO\s+\{target\}_revision", (root / "records.py").read_text(encoding="utf-8"))) == 1
    callers = {str(p.relative_to(root)) for p in root.rglob("*.py")
               if p.name != "records.py" and "records.commit(" in p.read_text(encoding="utf-8")}
    assert callers == WRITE_PATHS


@pytest.mark.parametrize("agent", ["person:anna", "model:claude", "model:amemo-migration", "model:amemo-import"])
def test_records_commit_refuses_a_revision_past_the_limit_for_every_caller(kb, monkeypatch, agent):
    """Тот же вызов, что делают подборки, обновление прежних объектов, разбиение и обогащение: правка записи на
    последнем номере — отказ revision_limit, ревизии не прибавилось."""
    from amemo import db, numbering, records
    db.prepare(kb)
    monkeypatch.setattr(numbering, "N_MAX", 2)
    made = records.commit(kb, [records.Item("atom", doc("n1"))], agent="person:anna").revisions[0]
    records.commit(kb, [records.Item("atom", doc("n2"), made.record_id, checkpoint=True)], agent="person:anna")
    with pytest.raises(records.RecordError, match="revision_limit"):
        records.commit(kb, [records.Item("atom", doc("n3"), made.record_id, checkpoint=True)], agent=agent)
    assert kb.execute("SELECT max(n) FROM atom_revision WHERE atom_id = %s", (made.record_id,)).fetchone()[0] == 2


def test_the_database_refuses_a_revision_past_the_limit_on_any_path(kb):
    """Страховка для путей мимо records (восстановление копии COPY, ручная вставка): ограничение базы."""
    import psycopg

    from amemo import db, numbering, records
    db.prepare(kb)
    made = records.commit(kb, [records.Item("atom", doc("n1"))], agent="person:anna").revisions[0]
    row = kb.execute("SELECT schema_version, payload, content_hash, changeset_id FROM atom_revision WHERE id = %s",
                     (made.revision_id,)).fetchone()
    from psycopg.types.json import Jsonb

    from amemo.ids import uuid7
    with pytest.raises(psycopg.errors.CheckViolation):
        kb.execute("INSERT INTO atom_revision (id, atom_id, n, schema_version, payload, content_hash, changeset_id, "
                   "recorded_at, review_state) VALUES (%s, %s, %s, %s, %s, %s, %s, now(), 'none')",
                   (uuid7(), made.record_id, numbering.N_MAX + 1, row[0], Jsonb(row[1]), row[2], row[3]))


def test_a_new_record_over_the_cap_is_refused_and_stays_editable_and_movable(two, monkeypatch):
    from amemo import crystals, numbering
    a, server = two["a"], two["server"]
    monkeypatch.setattr(numbering, "NEW_N_MAX", 1)
    a.transport.cut = True
    record_id = rid(a.write(doc("Первая")))
    a.write(records=[(record_id, 1, doc("Вторая правка до отправки"))])
    a.transport.cut = False
    a.exchange()
    state, reason = a.conn.execute("SELECT state, reason FROM sync_outbox WHERE %s = ANY(records)",
                                   (record_id,)).fetchone()
    assert state == "rejected" and reason["issues"][0]["code"] == "revision_too_high"
    assert server.execute("SELECT 1 FROM atom WHERE id = %s", (record_id,)).fetchone() is None
    a.write(records=[(record_id, 2, doc("Третья"))])          # правится у автора
    with sync.local_writes(a.conn):                          # и выносится в личный кристалл
        crystals.move(a.conn, a.personal, [f"atm:{record_id}"], agent=a.agent)
    assert a.conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (record_id,)).fetchone()[0] == a.personal


def test_a_record_at_the_last_revision_number_is_refused_on_every_write_path(two, monkeypatch):
    from amemo import numbering, records
    from test_service_write import fact
    from test_team_service import _call_tool, _mcp_session, auth
    http, world, server = two["http"], two["world"], two["server"]
    monkeypatch.setattr(numbering, "N_MAX", 4)
    made = http.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "payload": fact(label="n1")}]},
                     headers=auth(world, "admin")).json()
    record_id = made["records"][0]["record_id"]

    def edit(role, base, label):
        return http.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "record_id": record_id,
                                                              "base_revision": base,
                                                              "payload": fact(label=label)}]},
                         headers=auth(world, role))

    assert edit("member", 1, "n2").status_code == 200
    assert edit("admin", 1, "n3 расходится").status_code == 200           # ждущая n3, пункт divergence
    assert edit("member", 2, "n4").status_code == 200                     # n4 — последний номер
    # HTTP
    refused = edit("member", 4, "n5")
    assert refused.status_code == 422 and "revision_limit" in refused.text
    # MCP
    headers = auth(world, "member")
    sid = _mcp_session(http, headers)
    answer = _call_tool(http, headers, sid, "amemo_submit", {"proposals": [
        {"target": "atom", "record_id": record_id, "base_revision": 4, "payload": fact(label="n5 mcp")}]})
    assert "revision_limit" in answer.text
    # push с основанием
    from test_sync_server import body
    from amemo.ids import uuid7
    unit = {"id": str(uuid7()), "links": [], "records": [{"id": record_id, "revision": str(uuid7()), "n": 5,
                                                          "base": 4, "payload": fact(label="n5 push")}]}
    pushed = http.post(f"{V1}/sync/push", json=body(server, unit), headers=auth(world, "member")).json()
    assert pushed["units"][0]["state"] == "rejected" and "revision_limit" in json.dumps(pushed)
    # решение очереди, которое пишет ревизию (принять расхождение после более новой правки)
    item = server.execute("SELECT id FROM review_item WHERE record_id = %s AND reason = 'divergence'",
                          (record_id,)).fetchone()[0]
    # an older client's plain accept: the main version moved after the item was asked — its known answer
    asked = http.post(f"{V1}/review/items/{item}/resolve", json={"outcome": "confirmed"},
                      headers=auth(world, "member"))
    assert asked.status_code == 409 and asked.json()["code"] == "version_moved", asked.text
    asked = asked.json()
    taken = http.post(f"{V1}/review/items/{item}/resolve", json={
        "outcome": "confirmed", "choices": {asked["places"][0]["path"]: "cloud"},
        "shown": {"main": asked["main"], "proposal": asked["proposal"], "digest": asked["digest"]}},
        headers=auth(world, "member"))
    assert taken.status_code >= 400 and "revision_limit" in taken.text
    assert server.execute("SELECT max(n) FROM atom_revision WHERE atom_id = %s", (record_id,)).fetchone()[0] == 4
    assert records  # путь подборок и переноса — через records.commit (test_every_revision_write_path_…)


def test_a_based_unit_takes_only_the_next_number_and_only_from_the_current_revision(two):
    from amemo.ids import uuid7
    from test_service_write import fact
    from test_sync_server import body
    from test_team_service import auth
    http, world, server = two["http"], two["world"], two["server"]
    made = http.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "payload": fact(label="n1")}]},
                     headers=auth(world, "member")).json()
    record_id = made["records"][0]["record_id"]

    def based(n, base):
        unit = {"id": str(uuid7()), "links": [], "records": [{"id": record_id, "revision": str(uuid7()), "n": n,
                                                              "base": base, "payload": fact(label=f"n{n}")}]}
        return http.post(f"{V1}/sync/push", json=body(server, unit), headers=auth(world, "member")).json()

    assert based(3, 1)["units"][0]["state"] == "rejected"               # не следующий номер
    http.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "record_id": record_id, "base_revision": 1,
                                                   "payload": fact(label="другая правка")}]},
              headers=auth(world, "member"))
    assert based(3, 1)["units"][0]["state"] == "rejected"               # основание уже не текущее
    labels = [r[0] for r in server.execute("SELECT payload->'label'->>'ru' FROM atom_revision WHERE atom_id = %s "
                                           "ORDER BY n", (record_id,))]
    assert labels == ["n1", "другая правка"]                            # ничего не переписано
    assert based(3, 2)["units"][0]["state"] == "accepted"               # следующий номер от текущей


# --- M2 (остаток): сервер ушёл вперёд — столкновение заканчивается расхождением, которое решает человек ---

def _lost_revision(member, record_id, label, agent=None):
    """Ревизия, которую сервер знал до восстановления и потерял: в копии она есть, у сервера — нет. label — название
    или весь текст."""
    from amemo import records
    body = doc(label) if isinstance(label, str) else label
    with sync.applying(member.conn, member.crystal):
        lost = records.commit(member.conn, [records.Item("atom", body, record_id, checkpoint=True)],
                              agent=agent or member.agent).revisions[0].revision_id
        member.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'revision', false "
                            "FROM remote", (lost,))
    return lost


def test_a_lost_revision_after_the_server_moved_on_ends_as_a_divergence(two):
    a, b, server = two["a"], two["b"], two["server"]
    record_id = rid(a.write(doc("Общая")))
    a.exchange()
    b.exchange()
    lost = _lost_revision(a, record_id, "Текст, потерянный сервером")
    b.write(records=[(record_id, 1, doc("Правка после восстановления"))])   # сервер ушёл вперёд: его n=2
    a.exchange()
    assert sync.get(a.conn, "team").state == "partial"                     # столкновение номера 2 видно
    sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    texts = {label: state for label, state in server.execute(
        "SELECT payload->'label'->>'ru', review_state FROM atom_revision WHERE atom_id = %s", (record_id,))}
    assert texts["Текст, потерянный сервером"] == "pending"                # расхождение — решает человек
    assert texts["Правка после восстановления"] == "none"
    assert a.conn.execute("SELECT 1 FROM atom_revision WHERE id = %s", (lost,)).fetchone() is None
    held = a.conn.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s AND payload->'label'->>'ru' = %s",
                          (record_id, "Текст, потерянный сервером")).fetchone()[0]
    assert held == 1                                                      # текст в копии — ревизией сервера
    summary = sync.summary(a.conn, a.crystal)
    assert summary["parked"] == 0 and summary["lost"] == 0 and summary["diverged"] == 1
    assert sync.get(a.conn, "team").state == "in_sync"


# --- resend-lost: от автора ревизии, после получения, без остановки на записи без подтверждённой ревизии ---

def test_resend_lost_sends_a_model_text_as_the_model(two):
    """Поверх текста человека сервер оставит его ждать решения: здесь он тоже не остаётся основным."""
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Человек")))
    a.exchange()
    _lost_revision(a, record_id, "Текст модели", agent="model:claude")
    sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    agent = server.execute("SELECT c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                           "WHERE r.atom_id = %s AND r.payload->'label'->>'ru' = 'Текст модели'",
                           (record_id,)).fetchone()[0]
    assert agent == "model:claude.alex"
    assert _texts(server, record_id) == [("Человек", "none"), ("Текст модели", "pending")]
    assert _texts(a.conn, record_id) == _texts(server, record_id)
    assert sync.summary(a.conn, a.crystal)["lost"] == 0 and sync.get(a.conn, "team").state == "in_sync"


def test_what_rests_on_a_lost_text_goes_to_the_one_the_server_keeps(two):
    """Каталист связал и разобрал текст программы, пока сервер его не потерял: «Отправить снова» переносит решения на
    тот же текст с номером сервера и идёт дальше."""
    from amemo.ids import uuid7
    a, server = two["a"], two["server"]
    record_id, other, last = (rid(a.write(doc(label))) for label in ("Человек", "Другая", "Последняя"))
    note = rid(a.write(doc("Память"), crystal=None))
    a.exchange()
    lost = _lost_revision(a, record_id, "Текст модели", agent="model:claude")
    _lost_revision(a, last, "Последняя, правка")

    def proposal(src, src_n, dst, dst_n):
        return a.conn.execute(
            "INSERT INTO link_proposal (id, rel, src_atom, src_revision, src_quote, src_start, src_end, dst_atom, "
            "dst_revision, dst_quote, dst_start, dst_end, reason, rules_version, origin, proposer_run_id, "
            "proposer_model_source, state) VALUES (%s, 'refines', %s, %s, 'q', 0, 1, %s, %s, 'q', 0, 1, 'об одном', "
            "'linking/1', 'linker', %s, 'observed', 'rejected') RETURNING id",
            (uuid7(), src, src_n, dst, dst_n, uuid7())).fetchone()[0]

    def rests():
        return [a.conn.execute(sql, (record_id,)).fetchall() for sql in (
            "SELECT src_revision FROM link_proposal WHERE src_atom = %s",
            "SELECT dst_revision FROM link_proposal WHERE dst_atom = %s",
            "SELECT parent_revision FROM derived_op WHERE parent_atom = %s",
            "SELECT revision FROM kind_pin WHERE atom_id = %s",
            "SELECT r.n FROM catalyst_dependency d JOIN atom_revision r ON r.id = d.source_revision "
            "WHERE r.atom_id = %s")]

    proposal(record_id, 2, other, 1)
    first = proposal(other, 1, record_id, 2)
    a.conn.execute("INSERT INTO derived_op (id, parent_atom, parent_revision, agent, digest, changeset_id, created_at) "
                   "SELECT %s, atom_id, n, %s, %s, changeset_id, now() FROM atom_revision WHERE id = %s",
                   (uuid7(), a.agent, "0" * 64, lost))
    a.conn.execute("INSERT INTO kind_pin (atom_id, kind, revision, agent, pinned_at) "
                   "VALUES (%s, 'document', 2, %s, now())", (record_id, a.agent))
    a.conn.execute("INSERT INTO catalyst_memory_item (atom, owner, partition, purpose, known_basis) "
                   "VALUES (%s, %s, 'x', 'observation', true)", (note, a.agent))
    a.conn.execute("INSERT INTO catalyst_dependency (result_id, source_revision, beside) VALUES (%s, %s, true)",
                   (note, lost))
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert (set(done["resent"]), done["failed"]) == ({f"atm:{record_id}", f"atm:{last}"}, [])
    assert _texts(server, record_id) == _texts(a.conn, record_id) == [("Человек", "none"), ("Текст модели", "pending")]
    n = a.conn.execute("SELECT max(n) FROM atom_revision WHERE atom_id = %s", (record_id,)).fetchone()[0]
    assert n > 2 and rests() == [[(n,)]] * 5

    # то же решение о том же тексте уже стоит у него: остаётся одно, с приговорами обоих
    again = _lost_revision(a, record_id, "Текст модели", agent="model:claude")
    a.conn.execute("INSERT INTO link_review (id, proposal_id, reviewer_run_id, verdict, reason, outcome, finalized_at) "
                   "VALUES (%s, %s, %s, 'reject', 'не о том', 'applied', now())",
                   (uuid7(), proposal(other, 1, record_id, n + 1), uuid7()))
    a.conn.execute("INSERT INTO catalyst_dependency (result_id, source_revision) VALUES (%s, %s)", (note, again))
    assert sync._drop_if_held(a.conn, sync.get(a.conn, "team"), record_id, again)
    assert a.conn.execute("SELECT 1 FROM atom_revision WHERE id = %s", (again,)).fetchone() is None
    assert rests() == [[(n,)]] * 5
    assert a.conn.execute("SELECT proposal_id FROM link_review").fetchall() == [(first,)]
    assert a.conn.execute("SELECT beside FROM catalyst_dependency").fetchall() == [(False,)]


def _of_a_program(member, label):
    """A record of the cloud crystal whose text a program wrote: an edit of a program over it waits for nobody."""
    from amemo import api
    made = api.submit(member.conn, member.store, member.docs, agent="model:claude", crystal=str(member.crystal),
                      proposals=[{"target": "atom", "payload": doc(label)}])
    member.exchange()
    return rid(made)


def test_resend_lost_sends_every_lost_text_of_a_record_as_its_own_revision(two):
    a, server = two["a"], two["server"]
    record_id = _of_a_program(a, "Программа")
    lost = [_lost_revision(a, record_id, "Текст модели", agent="model:claude"),
            _lost_revision(a, record_id, "Правка человека")]
    a.conn.execute("DELETE FROM sync_known WHERE ref = %s", (lost[0],))      # правка, об ответе на которую не узнали
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert done["resent"] == [f"atm:{record_id}"]
    rows = server.execute("SELECT r.id, c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
                          "WHERE r.atom_id = %s ORDER BY r.n", (record_id,)).fetchall()
    assert rows[1:] == [(lost[0], "model:claude.alex"), (lost[1], a.agent)]
    assert sync.summary(a.conn, a.crystal)["lost"] == 0


def test_a_lost_text_of_a_program_over_a_persons_leaves_within_the_newest_one(two):
    """Правку программы поверх текста человека сервер оставил бы ждать, а текст человека после неё — расхождением."""
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Человек")))
    a.exchange()
    _lost_revision(a, record_id, "Текст модели", agent="model:claude")
    _lost_revision(a, record_id, "Правка человека")
    assert sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)["failed"] == []
    assert server.execute("SELECT payload->'label'->>'ru', review_state FROM atom_revision WHERE atom_id = %s "
                          "ORDER BY n", (record_id,)).fetchall() == [("Человек", "none"), ("Правка человека", "none")]


def test_a_text_written_after_a_lost_one_went_again_is_the_newest_here(two):
    """Номер снятой потерянной ревизии свободен, но следующая ревизия сервера с этим номером новее уже пришедшей."""
    a, b = two["a"], two["b"]
    record_id = rid(a.write(doc("Человек")))
    a.exchange()
    _lost_revision(a, record_id, "Текст модели", agent="model:claude")
    _lost_revision(a, record_id, "Правка человека")
    sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    b.exchange()
    b.write(records=[(record_id, 2, doc("После возврата"))])
    a.exchange()
    assert a.conn.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                          (record_id,)).fetchone()[0] == "После возврата"


def _later(member, label):
    """Приходит всё новое сервера, кроме ревизии label. Ответ приносит и её: одну или на порции с документами beside."""
    batch = _page(member)
    late = next(d for d in batch["documents"] if d["type"] == "revision" and d["payload"]["label"]["ru"] == label)

    def arrive(documents):
        remote = sync.get(member.conn, "team")
        sync.apply_batch(member.conn, remote, {**batch, "after": remote.cursor, "documents": documents})

    arrive([d for d in batch["documents"] if d is not late])
    return lambda *beside: arrive([*beside, late])


@pytest.mark.parametrize("page", (False, True))
def test_a_late_text_of_the_server_takes_its_place_before_the_newer_one(two, page):
    """Ревизия сервера, которую копия отложила, применяется после более новой: основной текст — та, новая."""
    a, b = two["a"], two["b"]
    record_id = rid(a.write(doc("Человек")))
    a.exchange()
    _lost_revision(a, record_id, "Текст модели", agent="model:claude")
    _lost_revision(a, record_id, "Правка человека")
    sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    b.exchange()
    b.write(records=[(record_id, 2, doc("Третья"))])
    b.write(records=[(record_id, 3, doc("Четвёртая"))])
    late = _later(a, "Третья")
    late(*[d for d in _page_from(a, 0)["documents"]           # с документом записи порция читает номера сразу все
           if page and d["type"] == "record" and d["id"] == str(record_id)])
    assert [label for label, _ in _texts(a.conn, record_id)] == ["Человек", "Текст модели", "Правка человека",
                                                                 "Третья", "Четвёртая"]
    summary = sync.summary(a.conn, a.crystal)
    assert summary["parked"] == 0 and summary["lost"] == 1     # «Текст модели» — по-прежнему «есть только у вас»


def test_a_late_text_never_stands_over_the_newer_one_in_a_copy_an_older_amemo_numbered(two, monkeypatch):
    """0.1.0a19 не оставлял места отложенной ревизии: она берёт свободный номер раньше новой, а без него ждёт."""
    a, b = two["a"], two["b"]
    first, second = rid(a.write(doc("Первая"))), rid(a.write(doc("Вторая")))
    a.exchange()
    b.exchange()
    _lost_revision(a, first, "Первая, текст модели", agent="model:claude")
    _lost_revision(a, first, "Первая, правка")
    _lost_revision(a, second, "Вторая, потерянная правка")
    _lost_revision(a, second, "Вторая, ещё одна потерянная")

    def later(label):
        with monkeypatch.context() as patched:
            patched.setattr(sync._Apply, "_number", lambda self, record_id, number, fast: self.conn.execute(
                "SELECT max(n) + 1 FROM atom_revision WHERE atom_id = %s", (record_id,)).fetchone()[0])
            return _later(a, label)

    def seen(record_id):
        return (a.conn.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                               (record_id,)).fetchone()[0], sync.summary(a.conn, a.crystal)["parked"])

    b.write(records=[(second, 1, doc("Вторая, старая"))])
    b.write(records=[(second, 2, doc("Вторая, новая"))])
    later("Вторая, старая")()
    assert seen(second) == ("Вторая, новая", 1)                # свободного номера нет
    sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert seen(second) == ("Вторая, новая", 0)                # номер освободила ушедшая потерянная ревизия
    b.exchange()
    b.write(records=[(first, 2, doc("Первая, старая"))])
    b.write(records=[(first, 3, doc("Первая, новая"))])
    later("Первая, старая")()
    assert seen(first) == ("Первая, новая", 0)


def test_a_waiting_version_the_server_lost_does_not_go_before_an_edit(two):
    """Сервер потерял предложение, которое никто не решил, и текст после него: правка человека не делает предложение
    основным текстом."""
    from amemo import records
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Общая")))
    a.exchange()
    with sync.applying(a.conn, a.crystal):
        waiting = records.commit(a.conn, [records.Item("atom", doc("Предложение"), record_id, review_state="pending",
                                                       checkpoint=True)], agent="person:bella").revisions[0].revision_id
        a.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'revision', false "
                       "FROM remote", (waiting,))
    _lost_revision(a, record_id, "Текст модели", agent="model:claude")
    a.write(records=[(record_id, 3, doc("Правка человека"))])
    assert server.execute("SELECT payload->'label'->>'ru', review_state FROM atom_revision WHERE atom_id = %s "
                          "ORDER BY n", (record_id,)).fetchall() == [("Общая", "none"), ("Правка человека", "none")]
    assert a.conn.execute("SELECT review_state FROM atom_revision WHERE id = %s", (waiting,)).fetchone() == ("pending",)


def _lost_waiting(member, record_id, label, *, agent=None, reason="divergence", **details):
    """Версия, которая ждала решения на сервере до восстановления: она и её вопрос остались только в копии. label —
    имя записи или весь её текст."""
    from amemo import records, review
    agent, text = agent or member.agent, doc(label) if isinstance(label, str) else label
    with sync.applying(member.conn, member.crystal):
        made = records.commit(member.conn, [records.Item("atom", text, record_id, review_state="pending",
                                                         checkpoint=True)], agent=agent)
        lost = made.revisions[0].revision_id
        review.insert_item(member.conn, "atom", record_id, lost, reason, changeset_id=made.changeset_id,
                           details=details, agent=agent, at=records._now())
        member.conn.execute("INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT %s, id, 'revision', false "
                            "FROM remote", (lost,))
    return lost


def _texts(conn, record_id):
    return conn.execute("SELECT payload->'label'->>'ru', review_state FROM atom_revision WHERE atom_id = %s ORDER BY n",
                        (record_id,)).fetchall()


def test_a_waiting_version_sent_again_waits_again_beside_the_text_it_diverged_from(two):
    """Сервер потерял принятую правку и расхождение с ней: «Отправить снова» не делает расхождение основным текстом."""
    from amemo.versions import family
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Общая")))
    a.exchange()
    with sync.applying(a.conn, a.crystal):                 # знак «та же вещь» не мешает отправить правку
        a.conn.execute("UPDATE atom SET same = %s WHERE id = %s", ([family.mark(uuid.uuid4())], record_id))
    _lost_revision(a, record_id, "Принятая правка")
    waiting = _lost_waiting(a, record_id, "Расхождение", base_revision=1, current_revision=2)
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert (done["resent"], done["skipped"], done["failed"]) == ([f"atm:{record_id}"], [], [])
    assert _texts(server, record_id) == [("Общая", "none"), ("Принятая правка", "none"), ("Расхождение", "pending")]
    assert a.conn.execute("SELECT 1 FROM atom_revision WHERE id = %s", (waiting,)).fetchone() is None
    assert _texts(a.conn, record_id) == _texts(server, record_id)
    summary = sync.summary(a.conn, a.crystal)
    assert summary["parked"] == 0 and summary["lost"] == 0 and summary["diverged"] == 1


def test_a_lost_proposal_over_the_main_text_goes_as_a_proposal_and_puts_no_newer_one_away(two):
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Общая")))
    a.exchange()
    first = server.execute("SELECT id FROM atom_revision WHERE atom_id = %s", (record_id,)).fetchone()[0]
    base = {"proposal": True, "base_revision": 1, "base_revision_id": str(first)}
    _lost_waiting(a, record_id, "Моя версия", **base)
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert (done["resent"], done["skipped"], done["failed"]) == ([f"atm:{record_id}"], [], [])
    waits = [("Общая", "none"), ("Моя версия", "pending")]
    assert _texts(server, record_id) == waits and _texts(a.conn, record_id) == waits
    assert server.execute("SELECT details->>'proposal', state FROM review_item WHERE record_id = %s",
                          (record_id,)).fetchall() == [("true", "queued")]
    # на сервере уже ждёт моя версия: ещё одна сняла бы её — она остаётся здесь
    older = _lost_waiting(a, record_id, "Прежняя версия", **base)
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert (done["resent"], done["skipped"]) == ([], [f"atm:{record_id}"])
    assert _texts(server, record_id) == waits
    assert a.conn.execute("SELECT review_state FROM atom_revision WHERE id = %s", (older,)).fetchone() == ("pending",)


def test_a_version_made_from_a_lost_text_goes_after_it_when_the_server_moved_on(two):
    """Потерянный текст возвращается с сервера новой ревизией: версия, сделанная от него, стоит теперь на ней и
    остаётся предложением, которое можно забрать."""
    a, b, server = two["a"], two["b"], two["server"]
    record_id = rid(a.write(doc("Общая")))
    a.exchange()
    b.exchange()
    accepted = _lost_revision(a, record_id, "Принятая правка")
    _lost_waiting(a, record_id, "Моя версия", proposal=True, base_revision=2, base_revision_id=str(accepted))
    b.write(records=[(record_id, 1, doc("Правка после восстановления"))])
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert (done["resent"], done["skipped"], done["failed"]) == ([f"atm:{record_id}"], [], [])
    assert _texts(server, record_id) == [("Общая", "none"), ("Правка после восстановления", "none"),
                                         ("Принятая правка", "pending"), ("Моя версия", "pending")]
    assert server.execute("SELECT i.details->>'base_revision', i.details->>'proposal' FROM review_item i "
                          "JOIN atom_revision r ON r.id = i.atom_revision_id WHERE i.record_id = %s AND r.n = 4",
                          (record_id,)).fetchall() == [("3", "true")]
    summary = sync.summary(a.conn, a.crystal)
    assert summary["parked"] == 0 and summary["lost"] == 0


def test_a_waiting_version_of_another_member_leaves_from_their_own_computer(two):
    """Предложение уходит от того, кто нажал: чужая версия под моим именем снялась бы моей следующей."""
    a, b, server = two["a"], two["b"], two["server"]
    record_id = rid(a.write(doc("Общая")))
    a.exchange()
    b.exchange()
    first = server.execute("SELECT id FROM atom_revision WHERE atom_id = %s", (record_id,)).fetchone()[0]
    base = {"proposal": True, "base_revision": 1, "base_revision_id": str(first)}
    theirs = [_lost_waiting(m, record_id, "Версия Беллы", agent=b.agent, **base) for m in (a, b)][0]
    # моя версия, продолжившая её: сервер не знает её основы, и она уходит от прежнего текста
    _lost_waiting(a, record_id, "Моя поверх неё", proposal=True, base_revision=2, base_revision_id=str(theirs))
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert (done["resent"], done["skipped"]) == ([f"atm:{record_id}"], [f"atm:{record_id}"])
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert (done["resent"], done["skipped"]) == ([], [f"atm:{record_id}"])
    assert _texts(server, record_id) == [("Общая", "none"), ("Моя поверх неё", "pending")]
    done = sync.resend_lost(b.conn, "team", agent=b.agent, transport=b.transport)
    assert (done["resent"], done["skipped"]) == ([f"atm:{record_id}"], [])
    assert server.execute("SELECT r.payload->'label'->>'ru', i.details->>'person', i.state FROM review_item i "
                          "JOIN atom_revision r ON r.id = i.atom_revision_id WHERE i.record_id = %s ORDER BY r.n",
                          (record_id,)).fetchall() == [("Моя поверх неё", str(a.uid), "queued"),
                                                       ("Версия Беллы", str(b.uid), "queued")]
    # её версия пришла с сервера: здесь она больше не числится потерянной и второй раз не уходит
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert (done["resent"], done["skipped"]) == ([f"atm:{record_id}"], [])
    assert len(_texts(server, record_id)) == 3 and _texts(a.conn, record_id) == _texts(server, record_id)
    # так же и расхождение с прежним текстом: основной на сервере уже другой, но слова в нём её
    other = rid(a.write(doc("Другая")))
    a.exchange()
    a.write(records=[(other, 1, doc("Другая, основной текст"))])
    for m in (a, b):
        m.exchange()
        _lost_waiting(m, other, "Расхождение Беллы", agent=b.agent, base_revision=1, current_revision=2)
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert (done["resent"], done["skipped"]) == ([], [f"atm:{other}"]) and len(_texts(server, other)) == 2
    done = sync.resend_lost(b.conn, "team", agent=b.agent, transport=b.transport)
    assert (done["resent"], done["skipped"]) == ([f"atm:{other}"], [])
    assert server.execute("SELECT c.agent, r.review_state FROM atom_revision r JOIN changeset c "
                          "ON c.id = r.changeset_id WHERE r.atom_id = %s AND r.n = 3",
                          (other,)).fetchall() == [(b.agent, "pending")]


def test_a_version_the_server_took_without_an_answer_is_not_sent_twice(two):
    from amemo.versions import store
    a, server = two["a"], two["server"]
    record_id, own = rid(a.write(doc("Общая"))), rid(a.write(doc("Своя"), crystal=None))
    a.exchange()
    first = server.execute("SELECT id FROM atom_revision WHERE atom_id = %s", (record_id,)).fetchone()[0]
    lost = _lost_waiting(a, record_id, "Моя версия", proposal=True, base_revision=1, base_revision_id=str(first))
    pair = store.make_pair(a.conn, own, a.crystal, record_id, record_id, "person")
    store.answer(a.conn, pair, "send", agent=a.agent, proposal=lost)
    a.transport.drop_answer = 1                              # сервер принял, ответ потерян
    with pytest.raises(sync.SyncError):
        sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert (done["resent"], done["skipped"], done["failed"]) == ([f"atm:{record_id}"], [], [])
    assert _texts(server, record_id) == _texts(a.conn, record_id) == [("Общая", "none"), ("Моя версия", "pending")]
    assert sync.summary(a.conn, a.crystal)["lost"] == 0
    # мой ответ «отправить» называет версию, которая ждёт на сервере
    waits = server.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND n = 2", (record_id,)).fetchone()[0]
    assert store.answers(a.conn, [pair.id])[pair.id][-1].proposal == waits != lost


def test_a_waiting_text_of_a_program_goes_again_only_where_it_waits(two):
    """Поверх текста человека сервер снова оставит её ждать, поверх текста программы и у отвергнутой записи — сделал
    бы основной."""
    from amemo import records
    a, server = two["a"], two["server"]
    of_person, of_program = rid(a.write(doc("Человек"))), _of_a_program(a, "Программа")
    refuted = rid(a.write(doc("Отвергнутая")))
    a.exchange()
    records.set_status(server, "atom", refuted, "rejected", agent="person:anna")
    a.exchange()
    for record_id in (of_person, of_program, refuted):
        _lost_waiting(a, record_id, "Правка модели", agent="model:claude", reason="edit")
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert (done["resent"], done["failed"]) == ([f"atm:{of_person}"], [])
    assert done["skipped"] == [f"atm:{of_program}", f"atm:{refuted}"]
    assert _texts(server, of_person) == [("Человек", "none"), ("Правка модели", "pending")]
    assert _texts(server, of_program) == [("Программа", "none")]
    assert _texts(server, refuted) == [("Отвергнутая", "none")]
    assert _texts(a.conn, of_program) == [("Программа", "none"), ("Правка модели", "pending")]


def test_resend_lost_pulls_first_and_resends_nothing_the_server_has(two):
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Есть на сервере")))
    a.exchange()
    a.conn.execute("UPDATE sync_known SET confirmed = false WHERE kind = 'revision'")   # как после переподключения
    a.conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL")
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=a.transport)
    assert done["resent"] == []
    assert server.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (record_id,)).fetchone()[0] == 1
    assert server.execute("SELECT count(*) FROM review_item WHERE record_id = %s AND reason = 'divergence'",
                          (record_id,)).fetchone()[0] == 0


def test_resend_lost_skips_a_record_without_a_confirmed_revision_and_goes_on(two):
    a, server = two["a"], two["server"]
    bare = rid(a.write(doc("Без подтверждённой ревизии")))
    other = rid(a.write(doc("Другая")))
    a.exchange()
    a.conn.execute("DELETE FROM sync_known WHERE kind = 'revision' AND ref IN (SELECT id FROM atom_revision "
                   "WHERE atom_id = %s)", (bare,))
    _lost_revision(a, other, "Потеряна")
    transport = a.transport
    real = transport.request

    def no_pull(method, path, **kw):                         # полный обмен не подтвердит ревизию bare снова
        if path.endswith("/sync/changes"):
            remote = sync.get(a.conn, "team")
            return sync.Answer(200, json.dumps({"format": "amem.sync/1", "base": str(remote.base),
                                                "crystal": str(remote.crystal), "after": remote.cursor,
                                                "next": remote.cursor, "mark": str(remote.cursor_mark),
                                                "more": False, "documents": [],
                                                "ontology": _schema(real)}).encode())
        return real(method, path, **kw)

    transport.request = no_pull
    done = sync.resend_lost(a.conn, "team", agent=a.agent, transport=transport)
    transport.request = real
    assert done["skipped"] == [f"atm:{bare}"] and done["resent"] == [f"atm:{other}"]
    assert server.execute("SELECT count(*) FROM atom_revision WHERE atom_id = %s", (other,)).fetchone()[0] == 2


# --- R4-1: после восстановления сервера и переподключения статусы и папки доходят ---

def _restore_log(server, position: int) -> None:
    """Журнал сервера — как после восстановления из копии, снятой на позиции position: строк дальше нет, номера
    продолжаются с position + 1 (данные записей при этом остаются — проверяются только номера журнала)."""
    with server.transaction():
        server.execute("ALTER TABLE sync_log DISABLE TRIGGER USER")
        server.execute("DELETE FROM sync_log WHERE seq > %s", (position,))
        server.execute("ALTER TABLE sync_log ENABLE TRIGGER USER")
        server.execute("SELECT setval('sync_seq', %s)", (position,))


def _reconnect(member, server, monkeypatch) -> None:
    from amemo import remote as remote_mod, team
    monkeypatch.setattr(remote_mod, "_request", lambda *args, **kw: {})
    remote_mod.remove(member.conn, "team")
    code = team.invite(server, member=member.uid)["code"]
    joined = {}

    def join(method, url, *, body=None, token=None, opener=None):
        if url.endswith("/join/preview"):                  # remote.add asks what the invitation gives first
            return team.preview(server, body["code"])
        joined.update(team.join(server, body["code"], name=body["name"], uid=body["uid"], device=body["device"]))
        return joined

    monkeypatch.setattr(remote_mod, "_request", join)
    remote_mod.add(member.conn, "http://127.0.0.1:8767", code, agent=member.agent)
    member.transport.token = joined["token"]


def test_status_and_folder_changes_arrive_after_reconnecting_to_a_restored_server(two, monkeypatch):
    from amemo import folders, records, sync_docs
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Запись")))
    a.exchange()
    position = sync_docs.last(server)[0]                     # копия сервера снята здесь
    for status in ("needs_review", "verified", "deprecated", "verified"):
        records.set_status(server, "atom", record_id, status, agent="person:anna", reason="до восстановления")
    a.exchange()
    stored = a.conn.execute("SELECT seq FROM sync_known WHERE ref = %s", (record_id,)).fetchone()[0]
    assert stored > position
    _restore_log(server, position)                           # сервер восстановлен: номера журнала ниже
    _reconnect(a, server, monkeypatch)                       # участник подключается заново, как велит документация
    a.exchange()
    records.set_status(server, "atom", record_id, "rejected", agent="person:anna", reason="после восстановления")
    folders.move(server, f"atm:{record_id}", "После", agent="person:anna")
    a.exchange()
    status, folder = a.conn.execute("SELECT status, folder FROM atom WHERE id = %s", (record_id,)).fetchone()
    assert (status, folder) == ("rejected", "После")
    assert sync.get(a.conn, "team").state == "in_sync"
    assert a.conn.execute("SELECT count(*) FROM sync_parked").fetchone()[0] == 0


def test_a_stored_position_from_an_older_log_does_not_mask_a_change(two):
    from amemo import records
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Запись")))
    a.exchange()
    # позиция из прежнего журнала (выше любой нынешней), без переподключения
    a.conn.execute("UPDATE sync_known SET seq = 10000000 WHERE ref = %s", (record_id,))
    records.set_status(server, "atom", record_id, "deprecated", agent="person:anna", reason="устарела")
    a.exchange()
    assert a.conn.execute("SELECT status FROM atom WHERE id = %s", (record_id,)).fetchone()[0] == "deprecated"


# --- sync-1 (проверка PR 262): ушедшая единица не возвращается в unsent; ответ отмечает только свои ревизии ---

def _push_does_not_connect(transport):
    """Следующая попытка: GET /sync/state проходит, а push не находит имени сервера (запрос точно не ушёл)."""
    real = transport.request

    def request(method, path, **kw):
        if path.endswith("/sync/push"):
            raise sync.TransportError("the name of the server was not found", sent=False)
        return real(method, path, **kw)

    transport.request = request
    return real


def test_a_unit_sent_before_stays_sent_when_the_next_try_does_not_connect(two):
    import psycopg
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Первый текст")))
    a.transport.drop_answer = 1                              # сервер принял, ответ потерян
    a.transport.rewrite = _no_pull
    with pytest.raises(sync.SyncError):
        a.exchange()
    a.transport.rewrite = None
    real = _push_does_not_connect(a.transport)
    with pytest.raises(sync.SyncError):
        a.exchange()
    # первая попытка дошла до сервера: единица ждёт ответа, а не считается неотправленной
    assert a.conn.execute("SELECT state FROM sync_outbox").fetchall() == [("sent",)]
    with pytest.raises(psycopg.errors.RaiseException, match="exchange first"):
        a.write(records=[(record_id, 1, doc("Правка без связи"))])
    a.transport.request = real
    a.exchange()
    assert sync.get(a.conn, "team").state == "in_sync"
    a.write(records=[(record_id, 1, doc("Правка после ответа"))])      # теперь — через сервер
    a.exchange()
    assert server.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                          (record_id,)).fetchone()[0] == "Правка после ответа"
    assert sync.summary(a.conn, a.crystal)["lost"] == 0


def test_a_replayed_answer_marks_only_the_revisions_it_names(two):
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Первый текст")))
    a.transport.drop_answer = 1
    a.transport.rewrite = _no_pull
    with pytest.raises(sync.SyncError):
        a.exchange()
    a.transport.rewrite = None
    # единица снова unsent, как её возвращал прежний код, и в неё легла правка, которой сервер не видел
    a.conn.execute("UPDATE sync_outbox SET state = 'unsent'")
    a.write(records=[(record_id, 1, doc("Правка, которой сервер не видел"))])
    edited = a.conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]
    a.exchange()                                             # сервер повторяет прежний ответ: ревизия первого текста
    assert server.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                          (record_id,)).fetchone()[0] == "Первый текст"
    assert a.conn.execute("SELECT 1 FROM sync_known WHERE ref = %s AND confirmed", (edited,)).fetchone() is None
    assert sync.lost_revisions(a.conn, sync.get(a.conn, "team")) == [(record_id, edited)]
    assert sync.summary(a.conn, a.crystal)["lost"] == 1
    assert sync.get(a.conn, "team").state == "partial"


# --- sync-2 (проверка PR 262): 408 и ответ не JSON на push — временный сбой, а не отказ единице ---

@pytest.mark.parametrize("answer", [
    sync.Answer(408, json.dumps({"code": "body_timeout", "detail": "the body did not arrive in time"}).encode()),
    sync.Answer(200, b"<html>proxy</html>"),
], ids=["408", "not-json"])
def test_a_slow_line_answer_keeps_the_unit_and_sends_it_again(two, answer):
    a, server = two["a"], two["server"]
    record_id = rid(a.write(doc("Медленная линия")))

    def slow(method, path, got):
        if method == "POST" and path.endswith("/sync/push"):
            return answer
        return got

    a.transport.rewrite = slow
    with pytest.raises(sync.SyncError) as exc:
        a.exchange()
    assert exc.value.state == "offline"
    assert a.conn.execute("SELECT state FROM sync_outbox").fetchall() == [("sent",)]
    a.transport.rewrite = None
    a.exchange()
    assert a.conn.execute("SELECT state FROM sync_outbox").fetchall() == [("accepted",)]
    assert server.execute("SELECT payload->'label'->>'ru' FROM atom_current WHERE atom_id = %s",
                          (record_id,)).fetchone()[0] == "Медленная линия"
    assert sync.get(a.conn, "team").state == "in_sync"


def test_resend_lost_never_promises_to_send_a_retired_record(monkeypatch):
    """people-repairs-4: потерянная сервером запись, уже снятая, не отправляется (queue_units её не возьмёт) — она
    названа в skipped, её строка sync_known не удаляется, и обещания «уйдёт со следующим обменом» нет."""
    import uuid as _uuid
    from types import SimpleNamespace

    retired = _uuid.uuid4()

    class Conn:
        def __init__(self):
            self.sql = []

        def execute(self, sql, params=()):
            self.sql.append(sql)
            return SimpleNamespace(fetchall=lambda: [(retired,)])

    conn = Conn()
    monkeypatch.setattr(sync, "pull", lambda *a, **k: None)
    monkeypatch.setattr(sync, "get", lambda c, n: SimpleNamespace(id=_uuid.uuid4()))
    monkeypatch.setattr(sync, "lost_records", lambda c, r: [retired])
    monkeypatch.setattr(sync, "lost_links", lambda c, r: [])
    monkeypatch.setattr(sync, "lost_revisions", lambda c, r: [])
    done = sync.resend_lost(conn, "team", agent="person:anna", transport=object())
    assert done["skipped"] == [f"atm:{retired}"] and done["failed"] == [] and done["resent"] == []
    assert not any("DELETE FROM sync_known" in s for s in conn.sql)


def test_the_command_names_the_records_whose_versions_stayed_here(monkeypatch):
    from types import SimpleNamespace

    from amemo.cli.commands import remote as commands
    said = []
    ctx = SimpleNamespace(connect=lambda: None, store=lambda: None, is_person=True, agent="person:anna",
                          settings=SimpleNamespace(agent="person:anna"),
                          emit=lambda data, text: said.append(text(data)))
    monkeypatch.setattr(sync, "resend_lost", lambda *a, **k: {
        "name": "team", "resent": ["atm:1"], "skipped": ["atm:1", "atm:2"],
        "failed": [{"ref": "atm:3", "code": "not_sent", "message": "no file"}]})
    assert commands.run_sync(ctx, SimpleNamespace(resend_lost=True, name="team")) == 0
    assert said == ["team: sent again atm:1\natm:3: not sent — no file\n"
                    "atm:1: a version of it stays only on this computer\n"
                    "atm:2: a version of it stays only on this computer"]
