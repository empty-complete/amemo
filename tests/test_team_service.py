"""Сервер команды (amemo/service/access.py, session.Guard, http_team, /mcp): запрет по умолчанию, каждая клетка
таблицы ролей, вход по токену, отзыв и исключение на следующий запрос, частота, адрес за прокси, X-Amemo-Agent,
файл токенов, открытость, секреты вне журналов."""
import logging
import re
import uuid

import pytest
from starlette.routing import Route

import contract
from amemo import settings, team, team_kinds
from amemo.service import access, create_app, mcp, server
from amemo.service.session import UPLOADS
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
    """Итоги таблицы — те, что записаны в плане; новая строка, открытая на сервере команды, меняет их осознанно.
    Закрытые там строки (off) не считаются: их прибавляет каждая работа своей службы."""
    roles = [access.NAMES[access.HTTP[op].role] for op in _ops(_app(tmp_path))]
    assert access.HTTP[("POST", f"{V1}/records/{{ref}}/spoken")].role == access.OFF
    assert {r: roles.count(r) for r in set(roles) - {"off"}} == {"none": 13, "reader": 78, "member": 28, "admin": 49}
    tools = [access.NAMES[rule.role] for rule in access.TOOLS.values()]
    assert {r: tools.count(r) for r in set(tools) - {"off"}} == {"reader": 14, "member": 11}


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
    # тесты сервера и синхронизации пишут записи любых видов (fact, document): список видов командного кристалла —
    # все виды базы; умолчание (decision, deviation, question, note) проверяет tests/test_team_kinds.py
    every = [r[0] for r in kb.execute("SELECT code FROM concept WHERE scheme = 'kind' ORDER BY code")]
    team_kinds.store(kb, team.crystal(kb)["id"], every, agent=None)
    people = {"admin": team.join(kb, made["invitation"]["code"], name="Anna")}
    for role, name in (("member", "Boris"), ("reader", "Vera")):
        people[role] = team.join(kb, team.invite(kb, role=role)["code"], name=name)
    return {role: {"token": p["token"], "uid": p["member"]["uid"], "agent": p["member"]["agent"],
                   "token_id": p["token_id"]} for role, p in people.items()}


@pytest.fixture
def server_(start, world, kb, docs, tmp_path):
    """Сервер команды. Файлы папки документов сервера приняты службой заранее (как загрузка через интерфейс): на
    сервере команды источник по пути — только принятый файл (objects._resolve_path)."""
    from amemo import objects
    from amemo.ocfl_store import ObjectStore

    store = ObjectStore(tmp_path / "objects")
    for path in sorted(p for p in docs.rglob("*") if p.is_file()):
        objects.ingest(kb, store, docs, path.relative_to(docs).as_posix(), agent="person:operator")

    def run(env=None, **kw):
        return start({"AMEMO_PUBLIC_URL": PUBLIC_URL, **(env or {})}, **kw)
    return run


def auth(world, role: str, **extra) -> dict:
    return {"Authorization": f"Bearer {world[role]['token']}", **extra}


def at_server(agent: str, world, role: str) -> str:
    """Имя программы участника на сервере: в конце — он сам."""
    return f"{agent}.{world[role]['agent'].removeprefix('person:')}"


def code(response) -> str | None:
    return response.json().get("code") if response.headers.get("content-type", "").endswith("json") else None


def allowed(response) -> bool:
    """Запрос дошёл до обработчика: ни отказа во входе, ни отказа роли (сам обработчик может ответить 400 или 404)."""
    return response.status_code not in (401, 429) and code(response) not in ("forbidden", "off_in_team",
                                                                            "auth_required", "read_only")


def refused(response) -> bool:
    return response.status_code == 403 and code(response) in ("forbidden", "off_in_team")


def _upload(method, path):
    # Проверка multipart идёт до входа и роли. До решения о доступе должен дойти и файл вопроса.
    return {"file": ("sample.txt", b"x")} if method == "POST" and path in UPLOADS else None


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
        url = re.sub(r"{\w+:uuid}", lambda _: str(uuid.uuid4()), path.replace("{path:path}", "a"))
        url = url.replace("{", "").replace("}", "")
        response = client.request(method, url, headers=ORIGIN, files=_upload(method, path))
        if response.status_code == 415:
            assert path in (f"{V1}/speech/transcribe", f"{V1}/sync/objects/{{digest}}"), path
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
            ("GET", f"{V1}/changes", None), ("GET", f"{V1}/records", None),
            ("GET", f"{V1}/records/counts?by=tag", None), ("GET", f"{V1}/review/queue", None)]
ROW_WRITE = [("POST", f"{V1}/submit", {}), ("POST", f"{V1}/records/move", {"refs": [], "folder": None}),
             ("PATCH", f"{V1}/records/atm:{uuid.UUID(int=7)}/folder", {"folder": None}),
             ("POST", f"{V1}/tasks", {"kind": "parse"})]
ROW_REVIEW = [("POST", f"{V1}/review/items/{uuid.UUID(int=1)}/resolve", {"outcome": "confirmed"}),
              ("POST", f"{V1}/review/enqueue", {"ref": "atm:x", "reason": "audit"})]
# участнику список участников и приглашений — свои строки (test_team_invites_service); администратору — всё
ROW_TEAM = [("PUT", f"{V1}/team/settings", {"pass_on": False}), ("POST", f"{V1}/team/invitations", {"role": "reader"}),
            ("GET", f"{V1}/team/authors", None), ("GET", f"{V1}/team/log", None)]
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
    back = client.post(f"{V1}/changesets/{own}/revert/undo", headers=auth(world, role))
    assert (back.status_code == 200) == (role in ("member", "admin")), back.text
    if role == "member":
        assert refused(client.post(f"{V1}/changesets/{theirs}/revert", json={}, headers=auth(world, role)))
        assert refused(client.post(f"{V1}/changesets/{theirs}/revert/undo", headers=auth(world, role)))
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
    ("POST", f"{V1}/updates/restart", None),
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
        url = re.sub(r"{\w+:uuid}", lambda _: str(uuid.uuid4()), path.replace("{path:path}", "a"))
        url = url.replace("{", "").replace("}", "")
        response = client.request(method, url, headers=auth(world, "admin", **ORIGIN), files=_upload(method, path))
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
    assert rows[by_model["changeset_id"]] == (at_server("model:claude", world, "member"), uid)
    assert [r["status"] for r in by_model["records"]] == ["draft"]      # запись модели — черновик до проверки
    assert [r["status"] for r in by_person["records"]] == ["verified"]
    session = client.get(f"{V1}/session", headers=auth(world, "member")).json()
    contract.component("Session", session)
    assert (session["agent"], session["role"], session["owner"]) == (world["member"]["agent"], "member", False)
    assert session["person"]["uid"] == world["member"]["uid"]


def test_reader_cannot_write_through_http_or_mcp(server_, world):
    client = server_()
    answer = client.post(f"{V1}/submit", json=batch(fact()), headers=auth(world, "reader"))
    assert refused(answer) and answer.json()["reason"] == "role"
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
    assert row == (at_server("model:codex", world, "member"), uuid.UUID(world["member"]["uid"]))
    # «mine» of a member's chat are the member's own records, as over HTTP, not those of the server's person
    own = client.post(f"{V1}/submit", json=batch(fact("@own", label="Шаг анкеров 300 мм")),
                      headers=auth(world, "member")).json()["records"][0]["ref"]
    found = client.post("/mcp", json={"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {
        "name": "amemo_search", "arguments": {"query": "Шаг анкеров", "author": "mine"}}},
        headers={**headers, "Mcp-Session-Id": sid}).json()["result"]["structuredContent"]
    assert [item["ref"] for item in found["items"]] == [own]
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


def test_a_readmit_invitation_and_a_repeat_preview_match_the_contract(server_, world, kb):
    """POST /team/invitations для исключённого участника отвечает с readmit, предпросмотр повтора — с repeat: оба
    поля описаны в контракте (строгая проверка не пропускает лишних полей)."""
    client = server_()
    team.remove(kb, world["reader"]["uid"], actor=uuid.UUID(world["admin"]["uid"]))
    made = contract.check(client.post(f"{V1}/team/invitations", json={"member": world["reader"]["uid"]},
                                      headers=auth(world, "admin")), "/team/invitations", "post")
    assert made["readmit"] == "reader" and made["member"] == world["reader"]["uid"]
    body = {"code": made["code"], "uid": world["reader"]["uid"], "device": "phone"}
    contract.check_request(body, "/join/preview", "post")
    joined = client.post(f"{V1}/join", json={**body, "name": "Vera"}, headers=ORIGIN)
    assert joined.status_code == 201
    seen = contract.check(client.post(f"{V1}/join/preview", json=body, headers=ORIGIN), "/join/preview", "post")
    assert seen["repeat"] is True and seen["role"] == "reader" and seen["device"] is True


def test_the_preview_for_the_login_by_key_names_no_crystal(server_, world, kb):
    """read-7 keys-people-4: without a link or a code nobody learns the name or the id of the crystal."""
    client = server_()
    seen = contract.check(client.post(f"{V1}/join/preview", json={"key": True}), "/join/preview", "post")
    assert "crystal" not in seen and "join_key" in seen["features"]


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

def test_failed_sign_ins_do_not_lock_out_a_valid_token(server_, world, kb):
    """Отказы с адреса не блокируют верный токен с того же адреса (общий NAT); после порога 429 получает только
    неверный токен. Строк отказов в журнале — одна на адрес за окно, а не по строке на отказ."""
    client = server_()
    for _ in range(access.AUTH_FAILURES[0]):
        assert client.get(f"{V1}/session", headers={"Authorization": "Bearer amt_wrong"}).status_code == 401
    assert client.get(f"{V1}/session", headers=auth(world, "admin")).status_code == 200
    again = client.get(f"{V1}/session", headers={"Authorization": "Bearer amt_wrong"})
    assert again.status_code == 429 and int(again.headers["retry-after"]) > 0
    refusals = [e for e in team.access_log(kb)["entries"] if e["action"] == "sign_in_refused"]
    assert len(refusals) == 1 and refusals[0]["detail"]["window_s"] == access.RefusalBook.WINDOW


def test_join_refusals_are_limited_per_address_and_successes_are_not(server_, world, kb):
    client = server_()
    for n in range(access.JOIN_ATTEMPTS[0] + 2):                   # удачные входы не считаются
        made = team.invite(kb, role="reader")
        assert client.post(f"{V1}/join", json={"code": made["code"], "name": f"Reader {n}"}).status_code == 201
    taken = team.invite(kb, role="reader")["code"]                  # identity_taken — тоже отказ
    for _ in range(access.JOIN_ATTEMPTS[0] - 1):
        assert client.post(f"{V1}/join", json={"code": "nope", "name": "Eve"}).status_code == 403
    probe = client.post(f"{V1}/join", json={"code": taken, "name": "Eve", "uid": world["admin"]["uid"]})
    assert probe.status_code == 409
    blocked = [client.post(f"{V1}/join", json={"code": code, "name": "Eve"}) for code in ("nope", "x" * 64)]
    # неотличимы между собой (кроме оставшихся секунд, которые идут сами)
    assert {(r.status_code, re.sub(r"\d+ s", "N s", r.text)) for r in blocked} == \
        {(429, re.sub(r"\d+ s", "N s", blocked[0].text))}
    assert "retry-after" in blocked[0].headers
    probe = client.post(f"{V1}/join", json={"code": taken, "name": "Eve", "uid": world["admin"]["uid"]})
    assert probe.status_code == 429                                  # перебор uid — тоже под порогом
    # верный код с того же адреса проходит: порог считает только отказы и проверяется после кода
    assert client.post(f"{V1}/join", json={"code": taken, "name": "Eve"}).status_code == 201


def _proxied(base, peer: str = "172.30.0.2"):
    """Клиент той же службы, который приходит с адреса peer (доверенный прокси или нет)."""
    from starlette.testclient import TestClient

    return TestClient(base.app, base_url="http://127.0.0.1:8767", client=(peer, 40000))


def test_limits_key_on_the_forwarded_client_behind_the_trusted_proxy(server_, world):
    """За доверенным прокси порог считается по адресу клиента из X-Forwarded-For: отказы одного клиента не трогают
    другого; IPv6 — по сети /64. Не от прокси X-Forwarded-For не читается."""
    base = server_({"AMEMO_TRUSTED_PROXIES": "172.30.0.2"})
    proxy = _proxied(base)
    wrong = {"Authorization": "Bearer amt_wrong"}
    for _ in range(access.AUTH_FAILURES[0]):
        proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "6.6.6.6, 203.0.113.7"})
    assert proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "203.0.113.7"}).status_code == 429
    assert proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "203.0.113.8"}).status_code == 401
    for n in range(access.AUTH_FAILURES[0]):
        proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": f"2001:db8:1:2::{n + 1}"})
    same_net = proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "2001:db8:1:2:ffff::9"})
    assert same_net.status_code == 429
    other_net = proxy.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "2001:db8:1:3::1"})
    assert other_net.status_code == 401
    stranger = _proxied(base, "198.51.100.5")                 # не прокси: его X-Forwarded-For не считается
    for _ in range(access.AUTH_FAILURES[0]):
        stranger.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "203.0.113.9"})
    assert stranger.get(f"{V1}/session", headers={**wrong, "X-Forwarded-For": "203.0.113.10"}).status_code == 429


def test_refusals_from_many_addresses_write_a_bounded_number_of_rows(server_, world, kb):
    """Клиент без входа с меняющихся адресов: строк отказов в минуту — не больше RefusalBook.PER_MINUTE, а число
    пропущенных несёт следующая строка."""
    base = server_({"AMEMO_TRUSTED_PROXIES": "172.30.0.2"})
    proxy = _proxied(base)
    for n in range(15):
        proxy.get(f"{V1}/session", headers={"Authorization": "Bearer amt_x", "X-Forwarded-For": f"198.18.{n}.1"})
        proxy.post(f"{V1}/join", json={"code": "nope", "name": "Eve"}, headers={"X-Forwarded-For": f"198.19.{n}.1"})
    rows = [e for e in team.access_log(kb, limit=1000)["entries"] if e["action"] in team.REFUSALS]
    assert len(rows) == access.RefusalBook.PER_MINUTE


def test_refusal_book_counts_what_it_does_not_write():
    now = [0.0]
    book = access.RefusalBook(clock=lambda: now[0])
    assert book.admit("203.0.113.1", "sign_in_refused") == {"window_s": 600, "suppressed_before": 0}
    assert book.admit("203.0.113.1", "sign_in_refused") is None
    # следующая записанная строка несёт число пропущенных до неё
    assert book.admit("2001:db8::1", "join_refused") == {"window_s": 600, "suppressed_before": 1}
    assert book.admit("2001:db8::2", "join_refused") is None              # та же сеть /64
    now[0] = 601.0
    assert book.admit("203.0.113.1", "sign_in_refused") == {"window_s": 600, "suppressed_before": 1}


def test_old_refusal_rows_are_pruned_but_never_joins_or_roles(kb, world):
    kb.execute("INSERT INTO access_log (at, action, address) SELECT now() - interval '40 days', 'sign_in_refused', "
               "'203.0.113.1' FROM generate_series(1, 5)")
    kb.execute("INSERT INTO access_log (at, action) VALUES (now() - interval '400 days', 'join'), "
               "(now() - interval '400 days', 'role_change')")
    kb.execute("INSERT INTO access_log (action, address) SELECT 'join_refused', '203.0.113.2' "
               "FROM generate_series(1, 7)")
    assert team.prune_refusals(kb, keep=3) == 9
    left = [e["action"] for e in team.access_log(kb, limit=1000)["entries"]]
    assert left.count("join_refused") == 3 and "sign_in_refused" not in left
    assert {"join", "role_change", "team_init"} <= set(left)


def test_limit_key_groups_ipv6_by_64():
    assert access.limit_key("2001:db8:1:2::5") == access.limit_key("2001:db8:1:2:abcd::1") == "2001:db8:1:2::/64"
    assert access.limit_key("::ffff:203.0.113.4") == "203.0.113.4"
    assert access.limit_key("203.0.113.4") == "203.0.113.4"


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


# --- агент модели участника ---

@pytest.mark.parametrize("agent", ["model:amemo-link-review", "model:amemo-bundle-import", "model:member.boris",
                                   "person:boss"])
def test_a_member_cannot_speak_as_the_program_or_another_default_model(server_, world, agent):
    client = server_()
    headers = auth(world, "member", **{"X-Amemo-Agent": agent})
    response = client.post(f"{V1}/submit", json=batch(fact()), headers=headers)
    assert response.status_code == 400 and response.json()["code"] == "bad_agent"
    mcp = client.post("/mcp", json=INIT, headers={**MCP_HEADERS, **headers})
    assert mcp.status_code == 400 and mcp.json()["code"] == "bad_agent"


def _mcp_session(client, headers):
    response = client.post("/mcp", json=INIT, headers={**MCP_HEADERS, **headers})
    assert response.status_code == 200, response.text
    sid = response.headers["mcp-session-id"]
    client.post("/mcp", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                headers={**MCP_HEADERS, **headers, "Mcp-Session-Id": sid})
    return sid


def _call_tool(client, headers, sid, name, arguments):
    return client.post("/mcp", json={"jsonrpc": "2.0", "id": 5, "method": "tools/call",
                                     "params": {"name": name, "arguments": arguments}},
                       headers={**MCP_HEADERS, **headers, "Mcp-Session-Id": sid})


def test_default_models_of_two_members_differ_and_keep_their_person(server_, world, kb):
    """Без X-Amemo-Agent /mcp пишет от модели участника по умолчанию — у каждого своей; в пакете — его человек."""
    client = server_()
    rows = []
    for role, label in (("member", "Анкер М16 ставят в бетон"), ("admin", "Анкер М20 ставят в бетон")):
        headers = auth(world, role)
        sid = _mcp_session(client, headers)
        done = _call_tool(client, headers, sid, "amemo_submit",
                          {"proposals": [{"target": "atom", "payload": fact("@x", label=label)}]}).json()["result"]
        assert not done.get("isError"), done
        rows.append(kb.execute("SELECT agent, person FROM changeset WHERE id = %s",
                               (done["structuredContent"]["changeset_id"],)).fetchone())
    assert rows[0] == (f"model:member.{world['member']['agent'][7:]}", uuid.UUID(world["member"]["uid"]))
    assert rows[1] == (f"model:member.{world['admin']['agent'][7:]}", uuid.UUID(world["admin"]["uid"]))


def test_revocation_closes_an_open_mcp_session(server_, world):
    client = server_()
    headers = auth(world, "member")
    sid = _mcp_session(client, headers)
    assert _call_tool(client, headers, sid, "amemo_vocab", {"scheme": "rel"}).status_code == 200
    client.delete(f"{V1}/team/tokens/{world['member']['token_id']}", headers=headers)
    assert _call_tool(client, headers, sid, "amemo_vocab", {"scheme": "rel"}).status_code == 401
    reader = auth(world, "reader")
    sid = _mcp_session(client, reader)
    client.delete(f"{V1}/team/members/{world['reader']['uid']}", headers=auth(world, "admin"))
    assert _call_tool(client, reader, sid, "amemo_vocab", {"scheme": "rel"}).status_code == 401


@pytest.mark.parametrize("method, url, body", [
    ("POST", f"{V1}/team/invitations", {"member": "self"}), ("GET", f"{V1}/team/tokens", None),
    ("DELETE", f"{V1}/team/tokens/self", None), ("POST", f"{V1}/changesets/{uuid.UUID(int=9)}/revert", {}),
    ("POST", f"{V1}/changesets/{uuid.UUID(int=9)}/revert/undo", None),
])
def test_person_only_routes_refuse_a_model(server_, world, method, url, body):
    client = server_()
    url = url.replace("self", world["member"]["token_id"] if "tokens" in url else world["member"]["uid"])
    if body == {"member": "self"}:
        body = {"member": world["member"]["uid"]}
    response = client.request(method, url, json=body,
                              headers=auth(world, "member", **{"X-Amemo-Agent": "model:claude"}))
    assert refused(response) and "not by a model" in response.json()["detail"], response.text


@pytest.mark.parametrize("method, url", [
    ("GET", f"{V1}/team/log/"), ("HEAD", f"{V1}/team/log"), ("GET", f"{V1}/team/%6Cog"),
    ("GET", f"{V1}/team/authors/"), ("OPTIONS", f"{V1}/team/log"), ("GET", f"{V1}//team/log"),
])
def test_path_variants_still_need_the_role(server_, world, method, url):
    """Слэш на конце, HEAD, OPTIONS, закодированный путь, двойной слэш — ни один не обходит роль: ответ — отказ
    роли, 404/405 или переадресация на канонический путь, который снова проверяется."""
    client = server_()
    response = client.request(method, url, headers=auth(world, "member"), follow_redirects=True)
    assert response.status_code in (403, 404, 405), (method, url, response.status_code)
    assert not (response.status_code == 200 and "entries" in response.text)


def test_a_member_neither_sees_nor_deletes_invitations_of_others(server_, world, kb):
    """Участник видит и удаляет только свои приглашения: чужое для него — как несуществующее (404)."""
    client = server_()
    made = team.invite(kb, role="reader")
    listed = client.get(f"{V1}/team/invitations", headers=auth(world, "member"))
    assert listed.status_code == 200 and listed.json()["invitations"] == []
    gone = client.delete(f"{V1}/team/invitations/{made['id']}", headers=auth(world, "member"))
    assert gone.status_code == 404 and code(gone) == "not_found"
    assert any(i["id"] == made["id"] for i in team.invitations(kb)["invitations"])


def test_a_member_does_not_create_folders_by_moving(server_, world, kb):
    from amemo import folders

    client = server_()
    ref = client.post(f"{V1}/submit", json=batch(fact()), headers=auth(world, "member")).json()["records"][0]["ref"]
    for request in (lambda: client.patch(f"{V1}/records/{ref}/folder", json={"folder": "Новая/Глубже"},
                                         headers=auth(world, "member")),
                    lambda: client.post(f"{V1}/records/move", json={"refs": [ref], "folder": "Новая"},
                                        headers=auth(world, "member"))):
        response = request()
        assert response.status_code == 404 and response.json()["code"] == "folder_not_found", response.text
    assert not folders.exists(kb, "Новая")
    moved = client.patch(f"{V1}/records/{ref}/folder", json={"folder": "Новая"}, headers=auth(world, "admin"))
    assert moved.status_code == 200 and folders.exists(kb, "Новая")
    again = client.patch(f"{V1}/records/{ref}/folder", json={"folder": None}, headers=auth(world, "member"))
    assert again.status_code == 200
    assert client.patch(f"{V1}/records/{ref}/folder", json={"folder": "Новая"},
                        headers=auth(world, "member")).status_code == 200        # в существующую — можно


def test_one_program_writes_for_every_member_under_a_name_of_its_own(server_, world, kb):
    """Одна программа у двух участников — два имени: в конце имени — участник, прислал его amemo (a20) или нет
    (0.1.0a19). Захваты первого второму не достаются. Имя без участника, которым он пользовался до обновления сервера,
    остаётся его именем и другому не выдаётся."""
    client = server_()
    uid = {role: uuid.UUID(world[role]["uid"]) for role in ("member", "admin")}
    for old in ("model:codex", "model:keeper"):                      # сервер 0.1.0a19: имена первого участника
        team.claim_model(kb, uid["member"], old)

    def writes(role, sent, label):
        headers = auth(world, role, **{"X-Amemo-Agent": sent})
        made = client.post(f"{V1}/submit", json=batch(fact(label=label)), headers=headers)
        assert made.status_code == 200, made.text
        assert client.post("/mcp", json=INIT, headers={**MCP_HEADERS, **headers}).status_code == 200
        return kb.execute("SELECT agent, person FROM changeset WHERE id = %s",
                          (made.json()["changeset_id"],)).fetchone()
    mine, theirs = at_server("model:claude", world, "member"), at_server("model:claude", world, "admin")
    assert writes("member", "model:claude", "Анкер М16 ставят в бетон") == (mine, uid["member"])
    assert writes("admin", "model:claude", "Анкер М20 ставят в бетон") == (theirs, uid["admin"])
    assert writes("admin", theirs, "Анкер М24 ставят в бетон") == (theirs, uid["admin"])
    assert writes("admin", mine, "Анкер М27 ставят в бетон")[0] == at_server(mine, world, "admin")  # не чужое имя
    assert writes("member", "model:codex", "Анкер М30 ставят в бетон")[0] == "model:codex"
    assert writes("member", at_server("model:codex", world, "member"), "Анкер М33 ставят в бетон")[0] == "model:codex"
    assert writes("admin", "model:codex", "Анкер М36 ставят в бетон")[0] == at_server("model:codex", world, "admin")
    # Каталист — всегда со своим участником: по этому имени сервер и узнаёт, что ему можно
    assert writes("member", "model:keeper", "Анкер М39 ставят в бетон")[0] == at_server("model:keeper", world, "member")
    headers = auth(world, "member", **{"X-Amemo-Agent": "model:claude"})
    sid = _mcp_session(client, headers)
    claim = _call_tool(client, headers, sid, "amemo_review_claim", {}).json()["result"]
    assert not claim.get("isError"), claim


def _sent(client, world, **fields) -> str:
    """Пункт semantic записи, которую прислала программа участника."""
    headers = auth(world, "member", **{"X-Amemo-Agent": "model:claude"})
    made = client.post(f"{V1}/submit", json=batch(fact(**fields)), headers=headers)
    assert made.status_code == 200, made.text
    return next(q["id"] for q in made.json()["queued"] if q["reason"] == "semantic")


def test_a_member_does_not_confirm_through_another_name(server_, world):
    """Сравнивают люди друг у друга: вторая программа автора не получает его текст и не решает о нём, чужая — решает."""
    client = server_()
    item = _sent(client, world)
    second, theirs = (auth(world, role, **{"X-Amemo-Agent": "model:codex"}) for role in ("member", "admin"))

    def claimed(headers):
        answer = _call_tool(client, headers, _mcp_session(client, headers), "amemo_review_claim", {}).json()["result"]
        return [i["id"] for i in answer["structuredContent"]["items"]]

    def confirm(headers):
        return client.post(f"{V1}/review/items/{item}/resolve", json={"outcome": "confirmed", "confidence": 0.95},
                           headers=headers)
    assert claimed(second) == []
    assert code(confirm(second)) == "review_forbidden"
    assert claimed(theirs) == [item]
    assert confirm(theirs).json()["status"] == "auto_verified"


@pytest.mark.parametrize("outcome, confidence, status, questions", [("uncertain", 0.4, "draft", 0),
                                                                    ("refuted", 0.9, "needs_review", 1)])
def test_on_a_server_a_refutation_still_asks(server_, world, outcome, confidence, status, questions):
    client = server_()
    answer = client.post(f"{V1}/review/items/{_sent(client, world)}/resolve",
                         json={"outcome": outcome, "confidence": confidence},
                         headers=auth(world, "admin", **{"X-Amemo-Agent": "model:codex"})).json()
    assert answer["status"] == status and len(answer["queued"]) == questions


def test_a_name_that_belongs_to_another_member_is_refused(server_, world, kb):
    """Имя, которым уже пользуется другой участник, не выдаётся никогда: захваты привязаны к имени агента."""
    client = server_()
    team.claim_model(kb, uuid.UUID(world["admin"]["uid"]), at_server("model:claude", world, "member"))
    headers = auth(world, "member", **{"X-Amemo-Agent": "model:claude"})
    for response in (client.post(f"{V1}/submit", json=batch(fact()), headers=headers),
                     client.post("/mcp", json=INIT, headers={**MCP_HEADERS, **headers})):
        assert response.status_code == 409 and response.json()["code"] == "model_taken", response.text


def test_a_revision_the_server_lost_is_not_judged_again(server_, world):
    """Правка программы на сервере судится, как и дома (amemo/check/writing.py); потерянная сервером ревизия, которую
    обмен присылает снова (sync.resend_lost), — обмен, а не новый текст: её узнают по resent, а у 0.1.0a19 — по причине
    правки."""
    client = server_()
    headers = auth(world, "member", **{"X-Amemo-Agent": "model:claude"})
    body = batch(fact(label="К" * 81))
    refused = client.post(f"{V1}/submit", json=body, headers=headers)
    assert refused.status_code == 422
    assert "label_long" in [i["code"] for i in refused.json()["issues"] if i["severity"] == "violation"]
    again = client.post(f"{V1}/submit", json={**body, "resent": True}, headers=headers)
    assert again.status_code == 200, again.text
    [record] = again.json()["records"]
    older = {"proposals": [{"target": "atom", "record_id": record["record_id"], "base_revision": 1,
                            "payload": fact(label="Л" * 81)}],
             "reason": f"sent again after the server lost revision {uuid.uuid4()}"}
    assert client.post(f"{V1}/submit", json={**older, "reason": "sent again"}, headers=headers).status_code == 422
    lost = client.post(f"{V1}/submit", json=older, headers=headers)
    assert lost.status_code == 200, lost.text


# --- путь от участника: сервер команды не открывает файл, которого не принимал ---

def _secret(docs):
    (docs / "Заметки").mkdir(exist_ok=True)
    (docs / "Заметки" / "секрет.md").write_text("# Секрет\n\n## Пункт\n\nТайна оператора.\n", encoding="utf-8")
    return "Заметки/секрет.md"


def test_a_member_cannot_make_the_server_read_a_file_by_a_source_path(server_, world, kb, docs):
    client = server_()
    path = _secret(docs)
    payload = fact(label="Ссылка на файл сервера",
                   sources=[{"path": path, "selectors": [{"type": "heading", "value": "Пункт"}],
                             "quote": "Тайна оператора."}])
    response = client.post(f"{V1}/submit", json={"proposals": [{"target": "atom", "payload": payload}]},
                           headers=auth(world, "member"))
    assert response.status_code == 422
    assert any(i["code"] == "source_unresolved" for i in response.json()["issues"])
    assert kb.execute("SELECT 1 FROM object_path WHERE path = %s", (path,)).fetchone() is None
    accepted = client.post(f"{V1}/submit", json=batch(fact(label="Принятый файл")), headers=auth(world, "member"))
    assert accepted.status_code == 200, accepted.text             # файл, принятый службой, — по-прежнему можно


def test_a_member_cannot_make_the_server_read_a_file_by_marking_a_document(server_, world, kb, docs, tmp_path):
    from amemo import api, objects
    from amemo.ocfl_store import ObjectStore
    server_()
    path = _secret(docs)
    with pytest.raises(objects.ObjectError, match="uploaded to the server"):
        api.object_mark(kb, ObjectStore(tmp_path / "objects"), docs, path, "parsed", agent=world["member"]["agent"])
    assert kb.execute("SELECT 1 FROM object_path WHERE path = %s", (path,)).fetchone() is None
