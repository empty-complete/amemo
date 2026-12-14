"""Сервер команды (amemo/service/access.py, session.Guard, http_team, /mcp): запрет по умолчанию, каждая клетка
таблицы ролей, вход по токену, отзыв и исключение на следующий запрос, частота, адрес за прокси, X-Amemo-Agent,
файл токенов, открытость, секреты вне журналов."""
import logging
import uuid

import pytest
from starlette.routing import Route

import contract
from amemo import settings, team
from amemo.service import access, create_app, mcp, server
from test_mcp import INIT, MCP_HEADERS
from test_service_write import V1, batch, fact

pytest_plugins = ["test_service_write"]          # фикстуры kb и start

PUBLIC_URL = "https://team.example.org"
ORIGIN = {"Origin": PUBLIC_URL}


def startup_error(run) -> BaseException:
    """Исключение запуска службы (lifespan); группа исключений anyio раскрывается."""
    try:
        run()
    except BaseException as e:                       # noqa: BLE001
        while isinstance(e, BaseExceptionGroup) and len(e.exceptions) == 1:
            e = e.exceptions[0]
        return e
    raise AssertionError("the service started")


def _app(tmp_path):
    return create_app(settings.load({"AMEMO_DSN": "postgresql://unused/db", "HOME": str(tmp_path), "USER": "ann"}))


def _ops(app) -> set[tuple[str, str]]:
    ops = set()
    for route in app.routes:
        assert isinstance(route, Route), f"{route!r}: a mount or another kind of route needs its own rule"
        ops |= {(method, route.path) for method in route.methods if method != "HEAD"}
    return ops


# --- запрет по умолчанию: таблица покрывает настоящие маршруты и инструменты ---

def test_every_route_of_the_service_has_a_rule(tmp_path):
    served = _ops(_app(tmp_path))
    assert sorted(served - set(access.HTTP)) == [], "a route without a rule in access.HTTP"
    assert sorted(set(access.HTTP) - served) == [], "a rule for a route that does not exist"


def test_every_mcp_tool_has_a_rule(tmp_path):
    built = mcp.build(mcp.ServiceRuntime(_app(tmp_path).state.settings))
    names = {tool.name for tool in built._tool_manager.list_tools()}
    assert names == set(access.TOOLS) == set(mcp.TOOLS)


def test_rule_totals(tmp_path):
    """Итоги таблицы — те, что записаны в плане; новая строка меняет их осознанно."""
    roles = [access.NAMES[access.HTTP[op].role] for op in _ops(_app(tmp_path))]
    assert {r: roles.count(r) for r in set(roles)} == {"none": 6, "reader": 44, "member": 8, "admin": 25, "off": 49}
    tools = [access.NAMES[rule.role] for rule in access.TOOLS.values()]
    assert {r: tools.count(r) for r in set(tools)} == {"reader": 13, "member": 11, "off": 10}


def test_unknown_route_and_missing_rule_are_refused():
    assert access.decide(None, None, model=False, what="x").status == 403
    rule = access.HTTP[("GET", f"{V1}/maintenance")]
    refusal = access.decide(rule, None, model=False, what="x")
    assert (refusal.status, refusal.code) == (403, "off_in_team") and "Catalyst" in refusal.detail


# --- сервер команды в тестах ---

@pytest.fixture
def world(kb):
    """Режим команды и по участнику каждой роли: {role: {token, uid, agent}}."""
    made = team.init(kb)
    people = {"admin": team.join(kb, made["invitation"]["code"], name="Anna")}
    for role, name in (("member", "Boris"), ("reader", "Vera")):
        people[role] = team.join(kb, team.invite(kb, role=role)["code"], name=name)
    return {role: {"token": p["token"], "uid": p["member"]["uid"], "agent": p["member"]["agent"],
                   "token_id": p["token_id"]} for role, p in people.items()}


@pytest.fixture
def server_(start, world):
    def run(env=None, **kw):
        return start({"AMEMO_PUBLIC_URL": PUBLIC_URL, **(env or {})}, **kw)
    return run


def auth(world, role: str, **extra) -> dict:
    return {"Authorization": f"Bearer {world[role]['token']}", **extra}


def code(response) -> str | None:
    return response.json().get("code") if response.headers.get("content-type", "").endswith("json") else None


def allowed(response) -> bool:
    """Запрос дошёл до обработчика: ни отказа во входе, ни отказа роли (сам обработчик может ответить 400 или 404)."""
    return response.status_code not in (401, 429) and code(response) not in ("forbidden", "off_in_team",
                                                                            "auth_required", "read_only")


def refused(response) -> bool:
    return response.status_code == 403 and code(response) in ("forbidden", "off_in_team")


# --- без входа ---

def test_without_a_token_only_health_ui_and_join(server_):
    client = server_()
    assert client.get("/health").status_code == 200
    assert client.get("/join", follow_redirects=False).headers["location"] == "/ui/join"
    assert client.post(f"{V1}/join", json={"code": "x"}).json()["code"] == "invitation_invalid"
    for method, path in access.HTTP:
        rule = access.HTTP[(method, path)]
        if rule.role == access.NONE:
            continue
        url = path.replace("{path:path}", "a").replace("{turn_id:uuid}", str(uuid.uuid4()))
        url = url.replace("{", "").replace("}", "")
        response = client.request(method, url, headers=ORIGIN)
        if response.status_code == 415:               # загрузка и диктовка: тип тела проверяется раньше входа
            assert path in (f"{V1}/objects", f"{V1}/bundles/inspect", f"{V1}/speech/transcribe"), path
            continue
        assert response.status_code == 401, (method, path, response.status_code)
        assert response.json()["code"] == "auth_required"


def test_a_wrong_token_or_another_kind_of_secret_is_401(server_, world, tmp_path):
    client = server_()
    for bearer in ("amt_" + "A" * 43, "amr_whatever", "plain", world["admin"]["token"] + "x", ""):
        response = client.get(f"{V1}/session", headers={"Authorization": f"Bearer {bearer}"})
        assert response.status_code == 401 and response.headers["www-authenticate"] == "Bearer"


# --- каждая клетка таблицы ролей ---

def _revert_cases(kb, client, world):
    mine = client.post(f"{V1}/submit", json=batch(fact()), headers=auth(world, "member")).json()["changeset_id"]
    theirs = client.post(f"{V1}/submit", json=batch(fact("@x", label="Анкер M12 ставят в бетон B25")),
                         headers=auth(world, "admin")).json()["changeset_id"]
    return mine, theirs


ROW_READ = [("GET", f"{V1}/search?q=anchor", None), ("GET", f"{V1}/graph?limit=all", None),
            ("GET", f"{V1}/changes", None), ("GET", f"{V1}/records", None), ("GET", f"{V1}/review/queue", None)]
ROW_WRITE = [("POST", f"{V1}/submit", {}), ("POST", f"{V1}/records/move", {"refs": [], "folder": None}),
             ("PATCH", f"{V1}/records/atm:{uuid.UUID(int=7)}/folder", {"folder": None}),
             ("POST", f"{V1}/tasks", {"kind": "parse"})]
ROW_REVIEW = [("POST", f"{V1}/review/items/{uuid.UUID(int=1)}/resolve", {"outcome": "confirmed"}),
              ("POST", f"{V1}/review/enqueue", {"ref": "atm:x", "reason": "audit"})]
ROW_TEAM = [("GET", f"{V1}/team/members", None), ("POST", f"{V1}/team/invitations", {"role": "reader"}),
            ("GET", f"{V1}/team/invitations", None), ("GET", f"{V1}/team/log", None)]
ROW_ADMIN = [("PUT", f"{V1}/packs/mine/templates/sensor", {}), ("POST", f"{V1}/crystals", {"name": "Отдел"}),
             ("POST", f"{V1}/bundles/import", {"upload_id": "nope", "dry_run": False}),
             ("PUT", f"{V1}/updates", {"auto": False}), ("POST", f"{V1}/folders", {"path": "Новая"})]
EXPECTED = {"reader": {"read"}, "member": {"read", "write", "review"},
            "admin": {"read", "write", "review", "team", "admin"}}


@pytest.mark.parametrize("role", ["reader", "member", "admin"])
@pytest.mark.parametrize("row, cases", [("read", ROW_READ), ("write", ROW_WRITE), ("review", ROW_REVIEW),
                                        ("team", ROW_TEAM), ("admin", ROW_ADMIN)])
def test_role_table_cell(server_, world, role, row, cases):
    client = server_()
    for method, url, body in cases:
        response = client.request(method, url, json=body, headers=auth(world, role, **ORIGIN))
        if row in EXPECTED[role]:
            assert allowed(response), (role, method, url, response.status_code, response.text)
        else:
            assert refused(response), (role, method, url, response.status_code, response.text)


@pytest.mark.parametrize("role", ["reader", "member", "admin"])
def test_role_table_revert_cell(server_, world, kb, role):
    """Отменить пакет: читатель — нет, участник — только свой, администратор — любой."""
    client = server_()
    mine, theirs = _revert_cases(kb, client, world)
    own = mine if role == "member" else theirs if role == "admin" else mine
    response = client.post(f"{V1}/changesets/{own}/revert", json={}, headers=auth(world, role))
    assert (response.status_code == 200) == (role in ("member", "admin")), response.text
    if role == "member":
        assert refused(client.post(f"{V1}/changesets/{theirs}/revert", json={}, headers=auth(world, role)))
        assert refused(client.post(f"{V1}/changesets/{uuid.UUID(int=3)}/revert", json={}, headers=auth(world, role)))
    if role == "admin":
        assert client.post(f"{V1}/changesets/{mine}/revert", json={}, headers=auth(world, role)).status_code == 200


ANY_PERSON_BEFORE = [
    ("PATCH", "crystal_name", {"name": "Команда"}), ("POST", f"{V1}/crystals", {"name": "Ещё"}),
    ("POST", "crystal_atoms", {"refs": []}), ("POST", "crystal_merge", {"into": str(uuid.UUID(int=5))}),
    ("POST", f"{V1}/folders", {"path": "Папка"}), ("PATCH", f"{V1}/folders/Входящие", {"path": "Входящие 2"}),
    ("DELETE", f"{V1}/folders/Пусто", None), ("PUT", f"{V1}/packs/mine/templates/sensor", {}),
    ("DELETE", f"{V1}/packs/mine/templates/sensor", None),
    ("POST", f"{V1}/bundles/import", {"upload_id": "nope", "dry_run": False}),
    ("POST", f"{V1}/migrations", {"upload_id": "nope"}), ("PUT", f"{V1}/updates", {"auto": False}),
    ("POST", f"{V1}/updates/install", None), ("POST", f"{V1}/updates/check", None),
]


def test_former_any_person_operations_are_for_administrators_only(server_, world, kb):
    """В режиме команды ни одна прежняя операция «любому человеку» не выполняется участником; администратор —
    проходит проверку роли; обслуживание выключено для всех."""
    client = server_()
    main = client.get(f"{V1}/crystals", headers=auth(world, "reader")).json()["crystals"][0]["id"]
    for method, url, body in ANY_PERSON_BEFORE:
        url = {"crystal_name": f"{V1}/crystals/{main}", "crystal_atoms": f"{V1}/crystals/{main}/atoms",
               "crystal_merge": f"{V1}/crystals/{main}/merge"}.get(url, url)
        for role in ("reader", "member"):
            response = client.request(method, url, json=body, headers=auth(world, role, **ORIGIN))
            assert refused(response), (role, method, url, response.text)
        response = client.request(method, url, json=body, headers=auth(world, "admin", **ORIGIN))
        assert allowed(response), (method, url, response.text)
    for method, path in ((m, p) for (m, p), r in access.HTTP.items() if r.role == access.OFF):
        url = path.replace("{path:path}", "a").replace("{turn_id:uuid}", str(uuid.uuid4()))
        url = url.replace("{", "").replace("}", "")
        response = client.request(method, url, headers=auth(world, "admin", **ORIGIN))
        if path == f"{V1}/speech/transcribe" and response.status_code == 415:
            continue                                  # тип тела диктовки проверяется раньше роли
        assert response.status_code == 403 and response.json()["code"] == "off_in_team", (method, path)


def test_a_model_of_an_admin_does_not_manage_the_team(server_, world):
    client = server_()
    headers = auth(world, "admin", **{"X-Amemo-Agent": "model:helper"})
    assert refused(client.get(f"{V1}/team/members", headers=headers))
    assert refused(client.post(f"{V1}/crystals", json={"name": "X"}, headers=headers))
    assert client.get(f"{V1}/team/members", headers=auth(world, "admin")).status_code == 200
    bad = client.get(f"{V1}/session", headers=auth(world, "admin", **{"X-Amemo-Agent": "person:boss"}))
    assert bad.status_code == 400 and bad.json()["code"] == "bad_agent"


# --- кто пишет ---

def test_member_and_their_model_write_with_the_person(server_, world, kb):
    client = server_()
    by_person = client.post(f"{V1}/submit", json=batch(fact()), headers=auth(world, "member")).json()
    by_model = client.post(f"{V1}/submit", json=batch(fact("@m", label="Шаг анкеров 300 мм")),
                           headers=auth(world, "member", **{"X-Amemo-Agent": "model:claude"})).json()
    rows = {cs: kb.execute("SELECT agent, person FROM changeset WHERE id = %s", (cs,)).fetchone()
            for cs in (by_person["changeset_id"], by_model["changeset_id"])}
    uid = uuid.UUID(world["member"]["uid"])
    assert rows[by_person["changeset_id"]] == (world["member"]["agent"], uid)
    assert rows[by_model["changeset_id"]] == ("model:claude", uid)
    assert [r["status"] for r in by_model["records"]] == ["draft"]      # запись модели — черновик до проверки
    assert [r["status"] for r in by_person["records"]] == ["verified"]
    session = client.get(f"{V1}/session", headers=auth(world, "member")).json()
    contract.component("Session", session)
    assert (session["agent"], session["role"], session["owner"]) == (world["member"]["agent"], "member", False)
    assert session["person"]["uid"] == world["member"]["uid"]


def test_reader_cannot_write_through_http_or_mcp(server_, world):
    client = server_()
    assert refused(client.post(f"{V1}/submit", json=batch(fact()), headers=auth(world, "reader")))
    headers = {**MCP_HEADERS, **auth(world, "reader")}
    response = client.post("/mcp", json=INIT, headers=headers)
    assert response.status_code == 200, response.text
    sid = response.headers["mcp-session-id"]
    client.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                headers={**headers, "Mcp-Session-Id": sid})

    def tool(name, arguments, who="reader"):
        h = {**MCP_HEADERS, **auth(world, who), "Mcp-Session-Id": sid}
        result = client.post("/mcp", json={"jsonrpc": "2.0", "id": 9, "method": "tools/call",
                                           "params": {"name": name, "arguments": arguments}}, headers=h)
        return result.json()["result"]
    for name, arguments in (("amemo_submit", {"proposals": [{"target": "atom", "payload": fact()}]}),
                            ("amemo_move", {"ref": "atm:x", "folder": None}),
                            ("amemo_review_claim", {})):
        result = tool(name, arguments)
        assert result.get("isError") and result["structuredContent"]["code"] == "forbidden", (name, result)
    assert not tool("amemo_search", {"query": "anchor"}).get("isError")
    hook = tool("amemo_hook", {"event": "Stop"})
    assert hook["structuredContent"]["code"] == "off_in_team"


def test_member_model_writes_through_mcp_with_the_person(server_, world, kb):
    client = server_()
    headers = {**MCP_HEADERS, **auth(world, "member", **{"X-Amemo-Agent": "model:codex"})}
    response = client.post("/mcp", json=INIT, headers=headers)
    sid = response.headers["mcp-session-id"]
    client.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                headers={**headers, "Mcp-Session-Id": sid})
    done = client.post("/mcp", json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
        "name": "amemo_submit", "arguments": {"proposals": [{"target": "atom", "payload": fact()}]}}},
        headers={**headers, "Mcp-Session-Id": sid}).json()["result"]
    assert not done.get("isError"), done
    row = kb.execute("SELECT agent, person FROM changeset WHERE id = %s",
                     (done["structuredContent"]["changeset_id"],)).fetchone()
    assert row == ("model:codex", uuid.UUID(world["member"]["uid"]))
    linker = client.post("/mcp", json={"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {
        "name": "amemo_keeper_note", "arguments": {"text": "x"}}}, headers={**headers, "Mcp-Session-Id": sid})
    assert linker.json()["result"]["structuredContent"]["code"] == "off_in_team"


# --- отзыв, исключение, роль — на следующий запрос ---

def test_revocation_removal_and_role_change_apply_to_the_next_request(server_, world):
    client = server_()
    member = auth(world, "member")
    assert client.get(f"{V1}/session", headers=member).status_code == 200
    revoked = client.delete(f"{V1}/team/tokens/{world['member']['token_id']}", headers=member)
    assert revoked.status_code == 200 and revoked.json()["revoked_at"]
    assert client.get(f"{V1}/session", headers=member).status_code == 401
    reader = auth(world, "reader")
    assert client.patch(f"{V1}/team/members/{world['reader']['uid']}", json={"role": "member"},
                        headers=auth(world, "admin")).json()["role"] == "member"
    assert client.post(f"{V1}/submit", json={}, headers=reader).json()["code"] == "bad_request"   # уже участник
    assert client.delete(f"{V1}/team/members/{world['reader']['uid']}", headers=auth(world, "admin")).status_code == 200
    assert client.get(f"{V1}/session", headers=reader).status_code == 401
    last = client.delete(f"{V1}/team/members/{world['admin']['uid']}", headers=auth(world, "admin"))
    assert last.status_code == 409 and last.json()["code"] == "last_admin"


def test_tokens_and_device_invitations_are_scoped(server_, world):
    client = server_()
    mine = client.get(f"{V1}/team/tokens", headers=auth(world, "member")).json()
    assert [t["person"] for t in mine["tokens"]] == [world["member"]["uid"]]
    assert refused(client.get(f"{V1}/team/tokens?all=true", headers=auth(world, "member")))
    everyone = client.get(f"{V1}/team/tokens?all=true", headers=auth(world, "admin")).json()["tokens"]
    assert len(everyone) == 3
    assert refused(client.delete(f"{V1}/team/tokens/{world['admin']['token_id']}", headers=auth(world, "member")))
    own = client.post(f"{V1}/team/invitations", json={"member": world["member"]["uid"]}, headers=auth(world, "member"))
    assert own.status_code == 201 and own.json()["link"].startswith(f"{PUBLIC_URL}/join#")
    for body in ({"member": world["admin"]["uid"]}, {"role": "reader"}):
        assert refused(client.post(f"{V1}/team/invitations", json=body, headers=auth(world, "member")))
    phone = client.post(f"{V1}/join", json={"code": own.json()["code"], "device": "phone"}, headers=ORIGIN)
    assert phone.status_code == 201 and phone.json()["member"]["uid"] == world["member"]["uid"]
    contract.component("TeamJoined", phone.json())
    assert client.get(f"{V1}/session", headers={"Authorization": f"Bearer {phone.json()['token']}"}).json()[
        "role"] == "member"


def test_join_answers_are_the_same_for_every_wrong_code(server_, world, kb):
    client = server_()
    used = team.invite(kb, role="reader")
    client.post(f"{V1}/join", json={"code": used["code"], "name": "Gleb"})
    answers = []
    for wrong in (used["code"], "unknown", "", world["admin"]["token"]):
        response = client.post(f"{V1}/join", json={"code": wrong, "name": "Eve", "uid": world["admin"]["uid"]})
        answers.append((response.status_code, response.text))
    assert len(set(answers)) == 1 and answers[0][0] == 403
    taken = team.invite(kb, role="reader")
    response = client.post(f"{V1}/join", json={"code": taken["code"], "name": "Eve", "uid": world["admin"]["uid"]})
    assert response.status_code == 409 and response.json()["code"] == "identity_taken"


# --- частота и адрес клиента ---

def test_failed_sign_ins_are_limited_per_address(server_, world, kb):
    client = server_()
    for _ in range(access.AUTH_FAILURES[0]):
        assert client.get(f"{V1}/session", headers={"Authorization": "Bearer amt_wrong"}).status_code == 401
    blocked = client.get(f"{V1}/session", headers=auth(world, "admin"))
    assert blocked.status_code == 429 and int(blocked.headers["retry-after"]) > 0
    refusals = [e for e in team.access_log(kb)["entries"] if e["action"] == "sign_in_refused"]
    assert len(refusals) == access.AUTH_FAILURES[0]


def test_join_attempts_are_limited_per_address(server_, world):
    client = server_()
    for _ in range(access.JOIN_ATTEMPTS[0]):
        assert client.post(f"{V1}/join", json={"code": "nope", "name": "Eve"}).status_code == 403
    blocked = client.post(f"{V1}/join", json={"code": "nope", "name": "Eve"})
    assert blocked.status_code == 429 and "retry-after" in blocked.headers


def test_limiter_window_passes():
    now = [0.0]
    limiter = access.Limiter(2, 60.0, clock=lambda: now[0])
    limiter.hit("a")
    limiter.hit("a")
    assert limiter.blocked("a") == 60 and limiter.blocked("b") is None
    now[0] = 61.0
    assert limiter.blocked("a") is None


def test_client_address_trusts_forwarded_only_from_the_proxy():
    trusted = access.networks(("172.30.0.2",))
    scope = {"type": "http", "client": ("172.30.0.2", 5000),
             "headers": [(b"x-forwarded-for", b"6.6.6.6, 203.0.113.9")]}
    assert access.client_address(scope, trusted) == "203.0.113.9"
    assert access.client_address({**scope, "client": ("198.51.100.1", 5000)}, trusted) == "198.51.100.1"
    assert access.client_address({**scope, "headers": [(b"x-forwarded-for", b"junk")]}, trusted) == "172.30.0.2"


# --- файл токенов, открытость, перезапуск ---

def test_tokens_file_is_not_read_in_team_mode(server_, world, tmp_path, caplog):
    path = tmp_path / "amemo-tokens.toml"
    path.write_text('[[token]]\nhash = "sha256:' + "0" * 64 + '"\nagent = "person:old"\nwrite = true\n')
    path.chmod(0o600)
    with caplog.at_level(logging.INFO, logger="amemo.service"):
        client = server_({"AMEMO_TOKENS": str(path)})
    assert f"the tokens file {path} is not read" in caplog.text
    assert client.app.state.tokens is None and client.app.state.team is True


def test_tokens_file_service_asks_for_a_restart_after_team_init(start, kb, tmp_path):
    from test_service_core import tokens_file

    client = start({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-old", "person:anna", True))})
    old = {"Authorization": "Bearer t-old"}
    assert client.get(f"{V1}/session", headers=old).status_code == 200
    team.init(kb)
    client.app.state.team_probe.next = 0.0                    # сверка — сейчас, а не через TEAM_PROBE
    response = client.get(f"{V1}/session", headers=old)
    assert response.status_code == 503 and response.json()["code"] == "team_restart"


def test_team_service_on_a_network_address_does_not_start_without_https(serve, world):
    error = startup_error(lambda: serve({"AMEMO_HOST": "0.0.0.0"}))
    assert isinstance(error, server.Exposed) and "https" in str(error)


def test_service_person_who_is_a_member_does_not_start(serve, world):
    error = startup_error(lambda: serve({"USER": "anna"}))
    assert isinstance(error, settings.SettingsError) and "also a member" in str(error)


def test_origin_and_host_follow_public_url(server_, world):
    client = server_()
    assert client.get(f"{V1}/session", headers=auth(world, "reader", Host="team.example.org")).status_code == 200
    foreign = client.get(f"{V1}/session", headers=auth(world, "reader", Origin="http://127.0.0.1:8767"))
    assert foreign.status_code == 403 and foreign.json()["code"] == "bad_origin"
    assert client.get(f"{V1}/session", headers=auth(world, "reader", **ORIGIN)).status_code == 200


# --- секреты вне журналов ---

def test_secrets_never_reach_the_logs(server_, world, kb, caplog):
    invitation = team.invite(kb, role="reader")
    with caplog.at_level(logging.DEBUG):
        client = server_()
        client.get(f"{V1}/session", headers=auth(world, "admin"))
        client.get(f"{V1}/session", headers={"Authorization": f"Bearer {world['member']['token']}x"})
        client.post(f"{V1}/join", json={"code": invitation["code"] + "x", "name": "Eve"})
        joined = client.post(f"{V1}/join", json={"code": invitation["code"], "name": "Gleb"}).json()
        client.get(f"{V1}/session", headers={"Authorization": f"Bearer {joined['token']}"})
        made = client.post(f"{V1}/team/invitations", json={"role": "member"}, headers=auth(world, "admin")).json()
    secrets = [world["admin"]["token"], world["member"]["token"], invitation["code"], joined["token"], made["code"]]
    text = caplog.text + " ".join(str(r.args) for r in caplog.records)
    for secret in secrets:
        assert secret not in text
        assert secret[4:20] not in text                      # и не кусок
    logged = str(team.access_log(kb, limit=1000))
    assert not any(secret in logged for secret in secrets)
    assert "Bearer amt_" not in text


def test_openapi_has_the_team_paths(server_, world):
    paths = server_().get(f"{V1}/openapi.json", headers=auth(world, "reader")).json()["paths"]
    assert {"/join", "/team/members", "/team/members/{uid}", "/team/invitations", "/team/invitations/{id}",
            "/team/tokens", "/team/tokens/{id}", "/team/log"} <= set(paths)
