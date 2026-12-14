"""Маршруты для экранов командного кристалла (PR «connect, synchronise and manage a team crystal»): предпросмотр
приглашения на сервере команды, подключение из своей службы, план выключения и отключения, состояние записей копии,
предпросмотр публикации, раздел «Команда» через свою службу и Session.off на сервере команды."""
import json

import pytest
from starlette.testclient import TestClient

import contract
from amemo import api, remote, settings, sync, team
from amemo.service import access, app as service_app, create_app
from sync_support import doc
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
    assert "code" not in json.dumps(body)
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


def test_the_team_section_goes_to_the_server_with_this_device_token(local, two):
    a = two["a"]
    tokens = contract.check(local.get(f"{V1}/crystals/{a.crystal}/team/tokens", headers=PERSON),
                            "/crystals/{id}/team/tokens")
    assert [t["id"] for t in tokens["tokens"]] == [a.extra["token_id"]]
    # участник — не администратор: состав команды сервер не отдаёт, и своя служба этого не обходит
    members = local.get(f"{V1}/crystals/{a.crystal}/team/members", headers=PERSON)
    assert members.status_code == 403 and members.json()["code"] == "forbidden"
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


# --- подключение из своей службы ---

def _through(http):
    """remote._request к службе в процессе: тот же разбор ответа и тех же отказов, что по сети."""
    def request(method, url, *, body=None, token=None, opener=None):
        path = url.split("://", 1)[1].partition("/")[2]
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        response = http.request(method, "/" + path, json=body, headers=headers)
        if response.status_code >= 400:
            problem = response.json() if response.content else {}
            raise remote.RemoteError(f"the server answered {response.status_code}",
                                     code=problem.get("code") or f"http_{response.status_code}",
                                     status=response.status_code)
        return response.json() if response.content else {}
    return request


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
    # the server's name, numbered when a crystal here has it already (the member's own main crystal may)
    assert seen["role"] == "member" and seen["label"].startswith(team.crystal(kb)["name"])
    assert seen["connected"] is False
    with pytest.raises(api.Forbidden):
        api.remote_connect(pg2, agent="model:x", url="https://team.example.org", code=made["code"])
    monkeypatch.setattr(sync, "attach", lambda conn, name, transport=None: None)
    done = api.remote_connect(pg2, agent=agent, url="https://team.example.org", code=made["code"], label="Команда")
    assert done["crystal"]["name"] == "Команда" and done["role"] == "member"
    again = team.invite(kb, role="reader")
    with pytest.raises(remote.RemoteError) as twice:
        api.remote_connect(pg2, agent=agent, url="https://team.example.org", code=again["code"])
    assert twice.value.code == "already_connected"
    # код второго приглашения не потрачен
    assert http.post(f"{V1}/join/preview", json={"code": again["code"]}).status_code == 200
