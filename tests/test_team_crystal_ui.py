"""Маршруты для экранов командного кристалла (PR «connect, synchronise and manage a team crystal»): предпросмотр
приглашения на сервере команды, подключение из своей службы, план выключения и отключения, состояние записей копии,
предпросмотр публикации, раздел «Команда» через свою службу и Session.off на сервере команды."""
import json

import pytest
from starlette.testclient import TestClient

import contract
from amemo import api, crystals, remote, review, settings, sync, team
from amemo.service import access, app as service_app, create_app
from sync_support import doc, publish
from test_sync_service import _dsn
from test_team_service import auth

pytest_plugins = ["test_team_service", "sync_support"]

V1 = "/api/v1"
PERSON = {"Sec-Fetch-Site": "same-origin"}


# --- предпросмотр приглашения на сервере команды ---

def test_preview_names_the_crystal_and_role_and_does_not_spend_the_code(server_, world, kb):
    http = server_()
    made = team.invite(kb, role="reader")
    seen = http.post(f"{V1}/join/preview", json={"code": made["code"]})
    body = contract.check(seen, "/join/preview", "post")
    assert body["role"] == "reader" and body["device"] is False and body["format"] == "amem.sync/1"
    assert body["crystal"] == team.crystal(kb)
    assert body["record_count"] == crystals.get(kb, body["crystal"]["id"])["atoms"]
    assert "code" not in json.dumps(body)
    assert "version" not in body                                     # the server's version is not given away
    # код не потрачен: им по-прежнему можно войти
    assert http.post(f"{V1}/join", json={"code": made["code"], "name": "Gleb"}).status_code == 201
    used = http.post(f"{V1}/join/preview", json={"code": made["code"]})
    assert used.status_code == 403 and used.json()["code"] == "invitation_invalid"


def test_preview_of_a_wrong_code_is_the_same_refusal_as_join(server_, world):
    http = server_()
    wrong = http.post(f"{V1}/join/preview", json={"code": "0" * 64})
    joined = http.post(f"{V1}/join", json={"code": "0" * 64, "name": "X"})
    assert (wrong.status_code, wrong.json()["code"]) == (joined.status_code, joined.json()["code"]) == \
        (403, "invitation_invalid")


def test_preview_of_a_device_invitation_gives_the_role_of_the_member(server_, world, kb):
    http = server_()
    made = team.invite(kb, member=world["member"]["uid"])
    body = http.post(f"{V1}/join/preview", json={"code": made["code"]}).json()
    assert body["device"] is True and body["role"] == "member"


# --- Session.off: что таблица ролей отказывает вошедшему ---

def test_every_feature_names_a_route_of_the_role_table():
    assert set(access.FEATURES.values()) <= set(access.HTTP)


def test_session_off_follows_the_role_table(server_, world):
    http = server_()
    off = {role: set(http.get(f"{V1}/session", headers=auth(world, role)).json()["off"])
           for role in ("reader", "member", "admin")}
    for role in off:
        assert {"catalyst", "drafts", "speech", "maintenance", "remotes", "sync", "publish"} <= off[role], role
    assert {"write", "review", "upload", "team_admin", "folders_move"} <= off["reader"]
    assert "write" not in off["member"] and "team_admin" in off["member"] and "folders_edit" in off["member"]
    assert "team_admin" not in off["admin"] and "team_log" not in off["admin"] and "write" not in off["admin"]


# --- своя служба участника ---

@pytest.fixture
def local(two, tmp_path, monkeypatch):
    a = two["a"]
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: a.transport)
    monkeypatch.setattr(service_app, "_sync_once", lambda app: True)
    environ = {"AMEMO_DSN": _dsn(a.conn), "HOME": str(tmp_path / "home-a"), "USER": "alex",
               "AMEMO_DATA": str(tmp_path / "objects-alex"), "AMEMO_BACKUPS": str(tmp_path / "backups-a")}
    client = TestClient(create_app(settings.load(environ)), base_url="http://127.0.0.1:8767")
    client.__enter__()
    client.get(f"{V1}/session", headers=PERSON)
    yield client
    client.__exit__(None, None, None)


def test_crystals_say_whether_an_exchange_runs(local, two):
    a = two["a"]
    team_ = next(c for c in contract.check(local.get(f"{V1}/crystals"), "/crystals")["crystals"]
                 if c["id"] == str(a.crystal))
    assert team_["remote"]["busy"] is False and team_["remote"]["member"]
    sync.BUSY.add("team")
    try:
        again = local.get(f"{V1}/crystals").json()["crystals"]
        assert next(c for c in again if c["id"] == str(a.crystal))["remote"]["busy"] is True
    finally:
        sync.BUSY.discard("team")


def test_the_plan_of_disable_lists_unsent_records_and_asks_for_a_personal_crystal(local, two):
    a = two["a"]
    a.transport.cut = True
    a.write(doc("Не ушла"))
    plan = contract.check(local.get(f"{V1}/crystals/{a.crystal}/sync/plan", params={"action": "disable"}),
                          "/crystals/{id}/sync/plan")
    assert plan["move_required"] is True and plan["unsent_count"] == 1 and plan["blocked"] is None
    assert [u["label"] for u in plan["unsent"]] == ["Не ушла"]
    gone = local.get(f"{V1}/crystals/{a.crystal}/sync/plan", params={"action": "disconnect"}).json()
    assert gone["copy_kept"] is True and gone["move_required"] is False
    # план ничего не меняет
    assert sync.get(a.conn, "team").sync is True


def test_the_plan_of_disconnecting_counts_own_records_and_disable_first_brings_them_home(local, two):
    a = two["a"]
    path = f"{V1}/crystals/{a.crystal}/sync/plan"
    mine = a.write(doc("Моя запись"), crystal=None)["records"][0]["ref"]
    publish(a, [mine[4:]])
    a.write(doc("Запись кристалла"))
    a.exchange()
    before = contract.check(local.get(path, params={"action": "disconnect"}), "/crystals/{id}/sync/plan")
    assert before["home"] == 1 and before["copy_kept"] is True and before["unsent_count"] == 0
    off = contract.check(local.get(path, params={"action": "disable"}), "/crystals/{id}/sync/plan")
    assert [(h["crystal"], h["count"]) for h in off["homes"]] == [(a.personal, 1)] and before["homes"] == []
    api.crystal_sync(a.conn, a.crystal, agent=a.agent, action="disable", confirm=True, store=a.store)
    assert a.conn.execute("SELECT crystal::text FROM atom WHERE id = %s", (mine[4:],)).fetchone()[0] == a.personal
    # the number the window names is the number that went: neither the one that came home nor what stayed
    left = a.conn.execute("SELECT count(*) FROM atom WHERE crystal = %s", (a.crystal,)).fetchone()[0]
    assert off["removed"] == off["records"] - 1 - left
    assert local.get(path, params={"action": "disconnect"}).json()["home"] == 0


def test_record_states_name_unsent_rejected_and_diverged_records(local, two):
    a, b = two["a"], two["b"]
    a.transport.cut = True
    unsent = a.write(doc("Ждёт связи"))["records"][0]["ref"]
    states = contract.check(local.get(f"{V1}/crystals/{a.crystal}/sync/records"), "/crystals/{id}/sync/records")
    assert [(r["ref"], r["state"]) for r in states["records"]] == [(unsent, "unsent")]
    a.transport.cut = False
    a.exchange()
    assert local.get(f"{V1}/crystals/{a.crystal}/sync/records").json()["records"] == []
    # расхождение: две правки одной ревизии
    rid = unsent[4:]
    b.exchange()
    b.write(records=[(rid, 1, doc("Правка Беллы"))])
    a.write(records=[(rid, 1, doc("Правка Алекса"))])
    a.exchange()
    rows = local.get(f"{V1}/crystals/{a.crystal}/sync/records").json()["records"]
    assert [(r["ref"], r["state"]) for r in rows] == [(unsent, "diverged")] and rows[0]["item"]


def test_a_refusal_names_the_code_of_each_issue_and_leaves_warnings_out():
    from amemo import sync

    kind = {"severity": "violation", "code": "kind_not_allowed", "message": "the kind is not allowed here"}
    report = {"issues": [{"severity": "warning", "code": "label_long", "message": "a long label"}, kind, kind,
                         {"severity": "violation", "code": "refused"}]}
    assert sync.refusal(report) == {
        "reason": "the kind is not allowed here; refused",
        "issues": [{"code": "kind_not_allowed", "message": "the kind is not allowed here"},
                   {"code": "refused", "message": ""}]}
    assert sync.refusal(None) == {"reason": None, "issues": []}


def test_the_publish_preview_names_the_personal_records_a_record_refers_to(local, two):
    a = two["a"]
    target = a.write(doc("Цель"), crystal=None)["records"][0]["ref"]
    source = a.write(doc("Источник", about=[target]), crystal=None)["records"][0]["ref"]
    seen = contract.check(local.post(f"{V1}/crystals/{a.crystal}/publish/preview", json={"refs": [source]},
                                     headers=PERSON), "/crystals/{id}/publish/preview", "post")
    assert [r["ref"] for r in seen["records"]] == [source]
    assert [r["ref"] for r in seen["missing"]] == [target] and [r["ref"] for r in seen["chain"]] == [target]
    both = local.post(f"{V1}/crystals/{a.crystal}/publish/preview", json={"refs": [source, target]},
                      headers=PERSON).json()
    assert both["missing"] == []


def test_a_personal_copy_of_a_cloud_record_goes_into_the_main_crystal_and_names_the_original(local, two):
    """G16: «Забрать опубликованное назад нельзя. Можно только сделать личную копию» — копия в основном (личном)
    кристалле с тем же текстом и «выведено из» на исходную; ключ не копируется; повтор отдаёт ту же копию."""
    from amemo import crystals

    a = two["a"]
    origin = a.write(doc("Общий регламент", key="rules", summary_plain={"ru": "Порядок обхода."}))["records"][0]["ref"]
    made = contract.check(local.post(f"{V1}/records/{origin}/personal-copy", json={}, headers=PERSON),
                          "/records/{ref}/personal-copy", "post")
    assert made["created"] is True and made["origin"] == origin and made["ref"] != origin
    assert made["crystal"] == str(crystals.main_id(a.conn))
    crystal, payload = a.conn.execute("SELECT a.crystal, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                                      "WHERE a.id = %s", (made["ref"][4:],)).fetchone()
    assert crystal == crystals.main_id(a.conn) and payload["derived_from"] == [origin] and "key" not in payload
    assert payload["label"] == {"ru": "Общий регламент"} and payload["summary_plain"] == {"ru": "Порядок обхода."}
    again = local.post(f"{V1}/records/{origin}/personal-copy", json={}, headers=PERSON).json()
    assert again == {**made, "created": False}
    personal = local.post(f"{V1}/records/{made['ref']}/personal-copy", json={}, headers=PERSON)
    assert personal.status_code == 409 and personal.json()["code"] == "not_cloud"
    into_cloud = local.post(f"{V1}/records/{origin}/personal-copy", json={"crystal": str(a.crystal)}, headers=PERSON)
    assert into_cloud.status_code == 409 and into_cloud.json()["code"] == "cloud_target"
    # копия — личная запись: на сервер она не уходит
    assert all(r["ref"] != made["ref"] for r in local.get(f"{V1}/crystals/{a.crystal}/sync/records").json()["records"])


def _cloud_record(a, body, agent="model:claude"):
    """Запись облачного кристалла мимо проверки: так её мог записать сервер команды (модель участника, импорт)."""
    from amemo import records

    with sync.local_writes(a.conn):              # сторож подключённого кристалла пускает только свою запись
        made = records.commit(a.conn, [records.Item("atom", body)], agent=agent, crystal=a.crystal)
    return f"atm:{made.revisions[0].record_id}"


def _set_status(a, ref, status):
    """Статус записи облачного кристалла, каким его прислал бы сервер (мимо сторожа подключённого кристалла)."""
    with sync.local_writes(a.conn):
        a.conn.execute("UPDATE atom SET status = %s WHERE id = %s", (status, ref[4:]))


def _copied(a, ref):
    return a.conn.execute("SELECT a.kind, c.payload FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                          "WHERE a.id = %s", (ref[4:],)).fetchone()


def test_a_model_record_with_confidence_and_an_imported_record_are_copied(local, two):
    """C6, C9: confidence модели и поля происхождения импорта у новой записи человека проверка отклоняет — копия их
    не несёт, «выведено из» и так называет оригинал."""
    a = two["a"]
    origin = _cloud_record(a, {**doc("Прогиб ригеля"), "confidence": 0.7, "provenance": {
        "origin_base": "0193b7c2-0000-7000-8000-0000000000aa", "origin_revision_hash": "sha256:" + "0" * 64,
        "origin_agent": "person:bella"}})
    made = local.post(f"{V1}/records/{origin}/personal-copy", json={}, headers=PERSON)
    assert made.status_code == 200, made.text
    kind, payload = _copied(a, made.json()["ref"])
    assert kind == "document" and "confidence" not in payload and "provenance" not in payload
    assert payload["derived_from"] == [origin]


def test_a_deviation_is_copied_as_a_note_with_its_text(local, two):
    """C7: «было» отклонения — запись облачного кристалла, а связь между кристаллами отклонению нельзя; копия —
    заметка с тем же текстом и «выведено из» на отклонение, и ответ об этом говорит."""
    a = two["a"]
    target = a.write(doc("Регламент обхода"))["records"][0]["ref"]
    origin = _cloud_record(a, {"kind": "deviation", "label": {"ru": "Обход раз в неделю"},
                               "body": {"ru": "Раз в день не успевали."}, "description": {"ru": "Раз в неделю."},
                               "about": [target]}, agent="person:alex")
    made = local.post(f"{V1}/records/{origin}/personal-copy", json={}, headers=PERSON)
    assert made.status_code == 200, made.text
    assert made.json()["kind"] == "note" and made.json()["kind_changed"] is True
    kind, payload = _copied(a, made.json()["ref"])
    assert kind == "note" and payload["body"] == {"ru": "Раз в день не успевали."}
    # «решили» остаётся частью текста и не встаёт в пояснение вторым разом
    assert payload["description"] == {"ru": "Раз в неделю."} and payload["summary_plain"] == payload["label"]
    assert payload["derived_from"] == [origin]


@pytest.mark.parametrize("status", ["draft", "needs_review", "auto_verified"])
def test_a_copy_of_an_unverified_record_waits_for_review(local, two, status, monkeypatch):
    """C8: копия не повышает статус — непроверенная запись облака даёт копию на проверке, с пунктом очереди.
    M18: копия сразу пишется на проверке, а не проверенной с понижением после."""
    from amemo import records

    a = two["a"]
    origin = _cloud_record(a, doc("Черновик модели"))
    _set_status(a, origin, status)
    monkeypatch.setattr(records, "set_status", lambda *args, **kwargs: pytest.fail("the copy was lowered after"))
    made = local.post(f"{V1}/records/{origin}/personal-copy", json={}, headers=PERSON).json()
    assert made["status"] == "needs_review"
    assert a.conn.execute("SELECT status FROM atom WHERE id = %s", (made["ref"][4:],)).fetchone()[0] == "needs_review"
    # пункт объясняет, почему копия не проверена, но человека не спрашивает: он сам её и сделал
    assert a.conn.execute(f"SELECT ri.reason, {review.lane_sql()} FROM review_item ri WHERE ri.record_id = %s "
                          "AND ri.state = 'queued'", (made["ref"][4:],)).fetchall() == [("audit", "quiet")]


@pytest.mark.parametrize("status", ["rejected", "deprecated", "superseded"])
def test_a_rejected_or_replaced_record_is_not_copied(local, two, status):
    """C8: отклонённую, устаревшую или заменённую запись не копируют — копия вернула бы её текст в поиск."""
    a = two["a"]
    origin = a.write(doc("Старый регламент"))["records"][0]["ref"]
    _set_status(a, origin, status)
    refused = local.post(f"{V1}/records/{origin}/personal-copy", json={}, headers=PERSON)
    assert refused.status_code == 409 and refused.json()["code"] == "copy_not_live"


def test_a_verified_record_gives_a_verified_copy(local, two):
    a = two["a"]
    origin = a.write(doc("Проверенный регламент"))["records"][0]["ref"]
    assert local.post(f"{V1}/records/{origin}/personal-copy", json={}, headers=PERSON).json()["status"] == "verified"


def test_a_repeat_finds_the_copy_by_its_batch_not_by_its_label(local, two):
    """M2: переименованная копия остаётся копией (повтор её и отдаёт); своя заметка с тем же названием и «выведено из»
    копией не считается."""
    from amemo import crystals, records

    a = two["a"]
    origin = a.write(doc("Регламент мачты"))["records"][0]["ref"]
    own = a.write({**doc("Регламент мачты"), "derived_from": [origin]}, crystal=crystals.main_id(a.conn))
    made = local.post(f"{V1}/records/{origin}/personal-copy", json={}, headers=PERSON).json()
    assert made["created"] is True and made["ref"] != own["records"][0]["ref"]
    records.commit(a.conn, [records.Item("atom", {**doc("Мой регламент мачты"), "derived_from": [origin]},
                                         made["ref"][4:])], agent="person:alex")
    again = local.post(f"{V1}/records/{origin}/personal-copy", json={}, headers=PERSON).json()
    assert again["ref"] == made["ref"] and again["created"] is False


def test_the_catalyst_memory_crystal_is_not_a_copy_target(local, two):
    """M3: в кристалл памяти Каталиста копия не пишется — как и POST /submit туда."""
    from amemo.catalyst import destinations

    a = two["a"]
    memory = destinations.ensure(a.conn, "person:alex")["catalyst"]
    origin = a.write(doc("Регламент"))["records"][0]["ref"]
    refused = local.post(f"{V1}/records/{origin}/personal-copy", json={"crystal": str(memory)}, headers=PERSON)
    assert refused.status_code == 409 and refused.json()["code"] == "cloud_target"


def test_a_kind_the_personal_crystal_lacks_is_refused_in_one_sentence(two):
    """M4: вида нет в онтологии личного кристалла — отказ copy_kind_missing одной фразой."""
    from amemo import api, crystals

    a = two["a"]
    with pytest.raises(api.Conflict) as refused:
        api._copy_body(a.conn, {"kind": "no_such_kind", "label": {"ru": "x"}}, crystals.main_id(a.conn))
    assert refused.value.code == "copy_kind_missing" and "no_such_kind" in str(refused.value)


def test_the_team_section_goes_to_the_server_with_this_device_token(local, two):
    a = two["a"]
    tokens = contract.check(local.get(f"{V1}/crystals/{a.crystal}/team/tokens", headers=PERSON),
                            "/crystals/{id}/team/tokens")
    assert [t["id"] for t in tokens["tokens"]] == [a.extra["token_id"]]
    # участник — не администратор: состав команды сервер не отдаёт (только он сам и его приглашённые, net-3), и
    # своя служба этого не обходит
    members = local.get(f"{V1}/crystals/{a.crystal}/team/members", headers=PERSON)
    assert members.status_code == 200 and [m["uid"] for m in members.json()["members"]] == [str(a.uid)]
    made = local.post(f"{V1}/crystals/{a.crystal}/team/invitations", json={"member": a.uid, "hours": 2},
                      headers=PERSON)
    assert made.status_code == 201 and made.json()["code"]
    assert made.headers["cache-control"] == "no-store"
    with pytest.raises(api.BadRequest):
        api.remote_team(a.conn, a.crystal, agent=a.agent, method="GET", path="../sync/state")


def test_disconnect_keeps_the_copy(local, two):
    a = two["a"]
    a.write(doc("Останется"))
    a.exchange()
    gone = contract.check(local.delete(f"{V1}/crystals/{a.crystal}/remote", headers=PERSON),
                          "/crystals/{id}/remote", "delete")
    # the token is revoked over the network (remote._request); this test has none, so only the copy is checked
    assert gone["copy_kept"] is True and gone["removed"] is True
    assert a.conn.execute("SELECT count(*) FROM atom WHERE crystal = %s", (a.crystal,)).fetchone()[0] == 1
    assert sync.get(a.conn, "team").state == "detached"


def test_disconnect_after_the_copy_was_removed_lets_the_crystal_connect_again(local, two):
    """Синхронизация выключена (копия удалена), затем отключение: кристалл подключения остаётся на устройстве, и
    без записи подключения повторное подключение отказало бы crystal_taken (живая проверка сервера команды)."""
    a = two["a"]
    url = sync.get(a.conn, "team").url
    api.crystal_sync(a.conn, a.crystal, agent=a.agent, action="disable", confirm=True, store=a.store)
    gone = local.delete(f"{V1}/crystals/{a.crystal}/remote", headers=PERSON).json()
    assert gone["removed"] is True and gone["copy_kept"] is False
    assert remote.taken(a.conn, url, a.crystal) is None
    assert a.conn.execute("SELECT state FROM remote WHERE name = 'team'").fetchone() == ("removed",)


# --- подключение из своей службы ---

def _through(http, *, claim=None, claim_on=("/join/preview", "/join"), calls=None):
    """remote._request к службе в процессе: тот же разбор ответа и тех же отказов, что по сети. claim — id кристалла,
    который «враждебный» сервер называет в ответах на пути claim_on вместо своего."""
    def request(method, url, *, body=None, token=None, opener=None):
        path = url.split("://", 1)[1].partition("/")[2]
        if calls is not None:
            calls.append((method, "/" + path))
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        response = http.request(method, "/" + path, json=body, headers=headers)
        if response.status_code >= 400:
            problem = response.json() if response.content else {}
            raise remote.RemoteError(f"the server answered {response.status_code}",
                                     code=problem.get("code") or f"http_{response.status_code}",
                                     status=response.status_code)
        answer = response.json() if response.content else {}
        if claim is not None and any(path.endswith(p.lstrip("/")) for p in claim_on) and "crystal" in answer:
            answer["crystal"] = {**answer["crystal"], "id": str(claim)}
        return answer
    return request


# --- H1: сервер, назвавший кристалл этого устройства, не получает его записей ---

def _victim(pg2):
    """Своя база участника: id её основного кристалла — base_id (не секрет: он в .amemo.toml)."""
    from amemo import crystals, db
    db.prepare(pg2)
    crystals.ensure_main(pg2)
    main = crystals.main_id(pg2)
    assert pg2.execute("SELECT 1 FROM crystal WHERE id = %s", (main,)).fetchone()
    return main, None


def _unused(kb, made) -> bool:
    return kb.execute("SELECT used_at IS NULL FROM invitation WHERE id = %s", (made["id"],)).fetchone()[0]


def test_connect_refuses_a_server_naming_a_crystal_of_this_device(server_, world, kb, pg2, monkeypatch):
    http = server_()
    main, _ = _victim(pg2)
    monkeypatch.setattr(remote, "_request", _through(http, claim=main))
    made = team.invite(kb, role="member")
    for call in (api.remote_preview, api.remote_connect):
        with pytest.raises(remote.RemoteError) as refused:
            call(pg2, agent="person:gleb", url="https://team.example.org", code=made["code"])
        assert refused.value.code == "crystal_taken"
    assert _unused(kb, made)                                         # код не потрачен
    assert pg2.execute("SELECT count(*) FROM remote").fetchone()[0] == 0


def test_cli_remote_add_refuses_a_server_naming_a_crystal_of_this_device(server_, world, kb, pg2, monkeypatch):
    http = server_()
    main, _ = _victim(pg2)
    monkeypatch.setattr(remote, "_request", _through(http, claim=main))
    made = team.invite(kb, role="member")
    with pytest.raises(remote.RemoteError) as refused:
        remote.add(pg2, "https://team.example.org", made["code"], agent="person:gleb")
    assert refused.value.code == "crystal_taken" and _unused(kb, made)
    assert pg2.execute("SELECT count(*) FROM remote").fetchone()[0] == 0


def test_a_server_that_names_another_crystal_after_the_preview_is_refused_and_its_token_revoked(
        server_, world, kb, pg2, monkeypatch):
    http = server_()
    main, _ = _victim(pg2)
    calls = []
    monkeypatch.setattr(remote, "_request", _through(http, claim=main, claim_on=("/join",), calls=calls))
    made = team.invite(kb, role="member")
    with pytest.raises(remote.RemoteError) as refused:
        remote.add(pg2, "https://team.example.org", made["code"], agent="person:gleb")
    assert refused.value.code == "crystal_taken"
    assert pg2.execute("SELECT count(*) FROM remote").fetchone()[0] == 0
    assert any(m == "DELETE" and "/team/tokens/" in p for m, p in calls)    # токен этого входа отозван


def test_attach_refuses_a_crystal_of_this_device_and_sends_nothing(two, monkeypatch):
    """Последняя защита: подключение без копии, а /sync/state называет личный кристалл устройства."""
    a = two["a"]
    personal = a.personal
    a.write(doc("Моя личная"), crystal=None)
    from amemo.ids import uuid7
    rid = uuid7()
    a.conn.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, role, state, sync) "
                   "VALUES (%s, 'evil', 'https://evil.example.org', 'amt_x', %s, 'Evil', 'member', 'connected', true)",
                   (rid, personal))
    real = a.transport.request

    def lying(method, path, **kw):
        answer = real(method, path, **kw)
        if path.endswith("/sync/state"):
            body = json.loads(answer.body)
            body["crystal"] = str(personal)
            answer = sync.Answer(answer.status, json.dumps(body).encode(), answer.content_type)
        return answer
    monkeypatch.setattr(a.transport, "request", lying)
    before = len(a.transport.calls)
    with pytest.raises(sync.SyncError) as refused:
        sync.exchange(a.conn, "evil", a.transport)
    assert refused.value.code == "crystal_taken"
    assert not any(p.endswith("/sync/push") for _, p in a.transport.calls[before:])
    assert sync.get(a.conn, "evil").base is None


def test_connect_previews_then_joins_and_says_what_failed(server_, world, kb, pg2, tmp_path, monkeypatch):
    from amemo import db
    http = server_()
    db.prepare(pg2)
    monkeypatch.setattr(remote, "_request", _through(http))
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: None)
    agent = "person:gleb"
    with pytest.raises(remote.RemoteError) as plain:
        api.remote_preview(pg2, agent=agent, url="http://team.example.org", code="x")
    assert plain.value.code == "not_https"
    with pytest.raises(remote.RemoteError) as wrong:
        api.remote_preview(pg2, agent=agent, url="https://team.example.org", code="0" * 64)
    assert wrong.value.code == "invitation_invalid"
    made = team.invite(kb, role="member")
    seen = api.remote_preview(pg2, agent=agent, url="https://team.example.org", code=made["code"])
    contract.validate(seen, "#/components/schemas/RemotePreview")
    assert seen["record_count"] == crystals.get(kb, seen["crystal"]["id"])["atoms"]
    # the server's name, numbered when a crystal here has it already (the member's own main crystal may)
    assert seen["role"] == "member" and seen["label"].startswith(team.crystal(kb)["name"])
    assert seen["connected"] is False
    with pytest.raises(api.Forbidden):
        api.remote_connect(pg2, agent="model:x", url="https://team.example.org", code=made["code"])
    monkeypatch.setattr(sync, "attach", lambda conn, name, transport=None, **kw: None)
    done = api.remote_connect(pg2, agent=agent, url="https://team.example.org", code=made["code"], label="Команда")
    assert done["crystal"]["name"] == "Команда" and done["role"] == "member"
    again = team.invite(kb, role="reader")
    with pytest.raises(remote.RemoteError) as twice:
        api.remote_connect(pg2, agent=agent, url="https://team.example.org", code=again["code"])
    assert twice.value.code == "already_connected"
    # код второго приглашения не потрачен
    assert http.post(f"{V1}/join/preview", json={"code": again["code"]}).status_code == 200


def _lost_once(http):
    """remote._request к службе, у которого ответ на первый POST /join «не доходит»: сервер вход записал, клиент
    получил unreachable (как при обрыве после отправки)."""
    through, lost = _through(http), []

    def request(method, url, **kw):
        answer = through(method, url, **kw)
        if method == "POST" and url.endswith("/api/v1/join") and not lost:
            lost.append(answer)
            raise remote.RemoteError("the server did not answer in time", code="unreachable", status=503)
        return answer
    return request, lost


@pytest.mark.parametrize("client", ["cli", "settings"])
def test_the_same_code_again_after_a_lost_answer_connects_from_amemo_itself(client, server_, world, kb, pg2,
                                                                             monkeypatch):
    """Ответ на вход не дошёл, а сервер код уже принял: тот же код с этого устройства подключает — и из amemo remote
    add, и из «Подключить кристалл» (оба сначала спрашивают предпросмотр, и сервер узнаёт повтор по uid и
    устройству). Первый токен отозван, подключение одно; чужой предпросмотр того же кода — по-прежнему отказ."""
    from amemo import db
    http = server_()
    db.prepare(pg2)
    request, lost = _lost_once(http)
    monkeypatch.setattr(remote, "_request", request)
    # without the repeats of _join (proven in test_remote_bounds): the person connects again by hand
    monkeypatch.setattr(remote, "RETRY_WAITS", ())
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: None)
    monkeypatch.setattr(sync, "attach", lambda conn, name, transport=None, **kw: None)
    agent, url = "person:gleb", "https://team.example.org"
    made = team.invite(kb, role="member")

    def connect():
        if client == "cli":
            return remote.add(pg2, url, made["code"], agent=agent)
        return api.remote_connect(pg2, agent=agent, url=url, code=made["code"])

    with pytest.raises(remote.RemoteError) as first:
        connect()
    assert first.value.code == "unreachable" and "same code" in str(first.value)
    assert len(lost) == 1 and pg2.execute("SELECT count(*) FROM remote").fetchone()[0] == 0
    done = connect()
    assert done["role"] == "member"
    assert pg2.execute("SELECT count(*) FROM remote").fetchone()[0] == 1
    assert team.authenticate(kb, lost[0]["token"]) is None
    token = pg2.execute("SELECT token FROM remote").fetchone()[0]
    assert str(team.authenticate(kb, token).person) == lost[0]["member"]["uid"]
    # без uid и устройства того входа код — использованный, как для любого другого
    assert http.post(f"{V1}/join/preview", json={"code": made["code"]}).status_code == 403
    seen = http.post(f"{V1}/join/preview", json={"code": made["code"], "uid": lost[0]["member"]["uid"],
                                                 "device": "другое"})
    assert seen.status_code == 403


# --- M1: «Подключить» — всё или видимо незавершённое ---

def _gleb(server_, kb, pg2, monkeypatch, **kw):
    from amemo import db
    http = server_()
    db.prepare(pg2)
    monkeypatch.setattr(remote, "_request", _through(http, **kw))
    return http, team.invite(kb, role="member")


URL = "https://team.example.org"


def test_connect_checks_the_name_before_the_code_is_spent(server_, world, kb, pg2, monkeypatch):
    _, made = _gleb(server_, kb, pg2, monkeypatch)
    from amemo import crystals
    crystals.create(pg2, "Команда", agent="person:gleb")
    with pytest.raises(crystals.CrystalError):
        api.remote_connect(pg2, agent="person:gleb", url=URL, code=made["code"], label="команда")
    assert _unused(kb, made) and pg2.execute("SELECT count(*) FROM remote").fetchone()[0] == 0


def test_a_refused_join_stores_nothing(server_, world, kb, pg2, monkeypatch):
    _, made = _gleb(server_, kb, pg2, monkeypatch)
    real = remote._request

    def refuse_join(method, url, **kw):
        if url.endswith("/api/v1/join"):
            raise remote.RemoteError("the server answered 503", code="unreachable", status=503)
        return real(method, url, **kw)
    monkeypatch.setattr(remote, "_request", refuse_join)
    with pytest.raises(remote.RemoteError):
        api.remote_connect(pg2, agent="person:gleb", url=URL, code=made["code"])
    assert pg2.execute("SELECT count(*) FROM remote").fetchone()[0] == 0


def test_a_failure_recording_the_connection_keeps_nothing_and_revokes_the_token(server_, world, kb, pg2, monkeypatch):
    _, made = _gleb(server_, kb, pg2, monkeypatch)
    monkeypatch.setattr(remote, "get", lambda conn, name: (_ for _ in ()).throw(RuntimeError("disk full")))
    with pytest.raises(remote.RemoteError) as failed:
        api.remote_connect(pg2, agent="person:gleb", url=URL, code=made["code"])
    assert failed.value.code == "connect_failed"
    # no half connection here, and the server holds no live token of this device
    assert pg2.execute("SELECT count(*) FROM remote").fetchone()[0] == 0
    from amemo import identity
    uid = identity.find(pg2, "person:gleb")["uid"]
    assert kb.execute("SELECT count(*) FROM access_token WHERE person = %s AND revoked_at IS NULL",
                      (uid,)).fetchone()[0] == 0


@pytest.mark.parametrize("failure", [sync.SyncError("the server is busy", code="sync_conflict"),
                                     RuntimeError("database went away")])
def test_a_failure_setting_the_crystal_up_leaves_a_visible_unfinished_connection(
        server_, world, kb, pg2, monkeypatch, failure):
    _, made = _gleb(server_, kb, pg2, monkeypatch)
    monkeypatch.setattr(sync, "attach", lambda conn, name, transport=None, **kw: (_ for _ in ()).throw(failure))
    with pytest.raises(remote.RemoteError) as unfinished:
        api.remote_connect(pg2, agent="person:gleb", url=URL, code=made["code"], label="Команда")
    assert unfinished.value.code == "connect_unfinished"
    listed = api.crystal_list(pg2)
    contract.validate(listed, "#/components/schemas/CrystalList")
    [row] = listed["unfinished"]
    assert row["crystal_name"] == "Команда" and "not finished" in row["error"]
    # finished later, without the code: the same attach, now working
    monkeypatch.undo()
    created = {}

    def attach_ok(conn, name, transport=None, **kw):
        crystal = conn.execute("SELECT crystal FROM remote WHERE name = %s", (name,)).fetchone()[0]
        conn.execute("INSERT INTO crystal (id, name) VALUES (%s, 'Команда')", (crystal,))
        conn.execute("UPDATE remote SET base = %s WHERE name = %s", (crystal, name))
        created["id"] = crystal
        return crystal
    monkeypatch.setattr(sync, "attach", attach_ok)
    done = api.remote_finish(pg2, row["name"], agent="person:gleb")
    assert done["crystal"]["id"] == str(created["id"]) and api.crystal_list(pg2)["unfinished"] == []


# --- M2: только человек приложения (cookie его сессии), какой бы заголовок ни пришёл ---

UID = "0193b7c2-0000-7000-8000-00000000a001"
PERSON_ROUTES = [
    ("POST", "/remotes/preview", {"url": URL, "code": "x" * 64}),
    ("POST", "/remotes", {"url": URL, "code": "x" * 64}),
    ("POST", "/remotes/finish", {"name": "team"}),
    ("DELETE", "/crystals/{id}/remote", None),
    ("POST", "/crystals/{id}/sync", {"action": "disable", "confirm": True}),
    ("POST", "/crystals/{id}/sync", {"action": "enable"}),
    ("POST", "/crystals/{id}/sync", {"action": "resend", "refs": ["atm:x"]}),
    ("POST", "/crystals/{id}/sync", {"action": "resend_lost"}),
    ("POST", "/crystals/{id}/publish", {"refs": ["atm:x"]}),
    ("POST", "/records/atm:" + UID + "/personal-copy", {}),
    ("GET", "/crystals/{id}/team/members", None),
    ("PATCH", "/crystals/{id}/team/members/" + UID, {"role": "reader"}),
    ("DELETE", "/crystals/{id}/team/members/" + UID, None),
    ("GET", "/crystals/{id}/team/invitations", None),
    ("POST", "/crystals/{id}/team/invitations", {"role": "member"}),
    ("DELETE", "/crystals/{id}/team/invitations/" + UID, None),
    ("GET", "/crystals/{id}/team/tokens", None),
    ("DELETE", "/crystals/{id}/team/tokens/" + UID, None),
    ("GET", "/crystals/{id}/team/log", None),
]


def _refused(response) -> bool:
    return response.status_code == 403 and response.json().get("code") == "person_required"


def test_only_the_person_of_the_app_connects_syncs_publishes_and_manages_the_team(local, two):
    """Every route of PERSON_ROUTES, on one pair of bases: a refusal changes nothing, so the routes need no fresh base
    each."""
    a = two["a"]
    session = type(local.cookies)(local.cookies)
    for method, path, body in PERSON_ROUTES:
        url = V1 + path.format(id=a.crystal)
        kw = {"json": body} if body is not None else {}
        local.cookies = session                              # the client keeps a copy
        with_agent = local.request(method, url, headers={**PERSON, "X-Amemo-Agent": "model:helper"}, **kw)
        assert _refused(with_agent), (method, path, with_agent.text)
        local.cookies.clear()                                # the same request without the app's session: a model
        without = local.request(method, url, headers=PERSON, **kw)
        assert _refused(without), (method, path, without.text)


def test_exchange_now_stays_open_to_a_model(local, two):
    local.cookies.clear()
    response = local.post(f"{V1}/crystals/{two['a'].crystal}/sync", json={"action": "now"}, headers=PERSON)
    assert response.status_code == 200, response.text


def test_only_the_person_of_the_app_resolves_a_divergence(local, two):
    a, b = two["a"], two["b"]
    rid = a.write(doc("Общая"))["records"][0]["ref"][4:]
    a.exchange()
    b.exchange()
    b.write(records=[(rid, 1, doc("Правка Беллы"))])
    a.write(records=[(rid, 1, doc("Правка Алекса"))])
    a.exchange()
    item = a.conn.execute("SELECT id FROM review_item WHERE reason = 'divergence'").fetchone()[0]
    url = f"{V1}/review/items/{item}/resolve"
    assert _refused(local.post(url, json={"outcome": "refuted"}, headers={**PERSON, "X-Amemo-Agent": "model:x"}))
    local.cookies.clear()
    assert _refused(local.post(url, json={"outcome": "refuted"}, headers=PERSON))


def test_preview_and_join_share_one_counter_of_refused_codes(server_, world):
    http = server_()
    for _ in range(access.JOIN_ATTEMPTS[0]):
        assert http.post(f"{V1}/join/preview", json={"code": "0" * 64}).status_code == 403
    assert http.post(f"{V1}/join", json={"code": "0" * 64, "name": "X"}).status_code == 429


@pytest.mark.parametrize("method,path", [("PATCH", "members/.."), ("DELETE", "members/."), ("DELETE", "tokens/a/b"),
                                         ("GET", "sync/state"), ("DELETE", "invitations/not-a-uuid")])
def test_a_team_path_names_a_known_route_and_a_uuid(two, method, path):
    a = two["a"]
    with pytest.raises(api.BadRequest):
        api.remote_team(a.conn, a.crystal, agent=a.agent, method=method, path=path)


def test_a_refused_token_in_the_team_section_marks_the_crystal_revoked(two, monkeypatch):
    a = two["a"]
    real = a.transport.request

    def refused(method, path, **kw):
        if "/team/" in path:
            body = json.dumps({"type": "about:blank", "title": "x", "status": 401, "code": "auth_required"}).encode()
            return sync.Answer(401, body, "application/problem+json")
        return real(method, path, **kw)
    monkeypatch.setattr(a.transport, "request", refused)
    with pytest.raises(sync.SyncError) as revoked:
        api.remote_team(a.conn, a.crystal, agent=a.agent, method="GET", path="tokens")
    assert revoked.value.code == "access_revoked" and revoked.value.status == 409
    assert sync.get(a.conn, "team").state == "revoked"
