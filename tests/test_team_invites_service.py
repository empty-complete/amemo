"""«Токены» и «Кто приглашает» на сервере команды (http_team, session.Guard, access.HTTP; «Доступ», «Токены», «Кто
приглашает», «Агенты»): с токеном агента каждая строка Rule.person отвечает 403, с заголовком и без; отзыв списком;
«Приглашают»; участник видит свои строки; исключение с цепочкой; прежние запросы клиента 0.1.0a18 отвечают как раньше."""
import re
import uuid

import pytest

import contract
from amemo import team
from amemo.service import access, session
from test_service_write import V1
from test_team_service import ORIGIN, allowed, auth, code, refused

pytest_plugins = ["test_team_service"]          # фикстуры kb, start, world, server_


def agent_token(client, world, role: str = "member", name: str = "Claude") -> dict:
    made = client.post(f"{V1}/team/tokens", json={"agent": True, "name": name}, headers=auth(world, role))
    assert made.status_code == 201, made.text
    contract.component("TeamAgentToken", made.json())
    return made.json()


def bearer(token: str, **extra) -> dict:
    return {"Authorization": f"Bearer {token}", **ORIGIN, **extra}


def _url(path: str) -> str:
    url = path.replace("{path:path}", "a")
    url = re.sub(r"{(\w+)(:\w+)?}", lambda _: str(uuid.uuid4()), url)
    return url


PERSON_ROWS = sorted((m, p) for (m, p), r in access.HTTP.items() if r.person and r.role not in (access.OFF,
                                                                                            access.NONE))


@pytest.mark.parametrize("header", [None, "model:helper"])
def test_an_agent_token_is_refused_on_every_person_row(server_, world, header):
    """«Агенты»: токен для AI — модель на каждом запросе, и без X-Amemo-Agent (model:member.<имя>)."""
    client = server_()
    token = agent_token(client, world, "admin")["token"]           # администратор: роль проходит, отказ — «модель»
    extra = {"X-Amemo-Agent": header} if header else {}
    assert PERSON_ROWS
    for method, path in PERSON_ROWS:
        # an upload is checked for multipart/form-data before the role (session.Guard): it gets a file, so the
        # answer is the refusal of the model, not 415
        body = {"files": {"file": ("a.zip", b"x")}} if path in session.UPLOADS else {"json": {}}
        response = client.request(method, _url(path), headers=bearer(token, **extra), **body)
        assert refused(response) and "not by a model" in response.json()["detail"], (method, path, response.text)
    # то, что модели участника можно, — можно: чтение
    assert allowed(client.get(f"{V1}/records", headers=bearer(token, **extra)))


def test_the_session_of_an_agent_token_writes_as_the_member_model(server_, world):
    client = server_()
    token = agent_token(client, world)["token"]
    seen = client.get(f"{V1}/session", headers=bearer(token)).json()
    assert seen["agent"] == "model:member.boris", seen


def test_an_agent_token_neither_makes_another_nor_revokes(server_, world):
    client = server_()
    made = agent_token(client, world)
    assert refused(client.post(f"{V1}/team/tokens", json={"agent": True, "name": "X"}, headers=bearer(made["token"])))
    assert refused(client.post(f"{V1}/team/tokens/revoke", json={"tokens": [made["token_id"]]},
                               headers=bearer(made["token"])))
    bad = client.post(f"{V1}/team/tokens", json={"agent": False, "name": "X"}, headers=auth(world, "member"))
    assert bad.status_code == 400


def test_revoking_a_list_over_http(server_, world, kb):
    client = server_()
    made = agent_token(client, world)
    listed = client.get(f"{V1}/team/tokens", headers=auth(world, "member")).json()
    contract.component("TeamTokenList", listed)
    ai = next(t for t in listed["tokens"] if t["id"] == made["token_id"])
    assert ai["agent"] is True and ai["device"] == "Agent · Claude" and ai["via"] == world["member"]["token_id"]
    # чужой токен участник не отзывает — и весь список не трогается
    mixed = client.post(f"{V1}/team/tokens/revoke", json={"tokens": [made["token_id"], world["admin"]["token_id"]]},
                        headers=auth(world, "member"))
    assert refused(mixed)
    assert team.authenticate(kb, made["token"]) is not None
    out = client.post(f"{V1}/team/tokens/revoke", json={"tokens": [made["token_id"]]}, headers=auth(world, "member"))
    assert out.status_code == 200 and out.json()["tokens"][0]["closed"] is True
    assert client.get(f"{V1}/session", headers=bearer(made["token"])).status_code == 401


def test_who_invites_is_an_administrators_setting(server_, world):
    client = server_()
    got = client.get(f"{V1}/team/settings", headers=auth(world, "reader"))
    assert got.status_code == 200 and got.json() == {"pass_on": False}
    contract.component("TeamSettings", got.json())
    assert refused(client.put(f"{V1}/team/settings", json={"pass_on": True}, headers=auth(world, "member")))
    assert client.put(f"{V1}/team/settings", json={"pass_on": True}, headers=auth(world, "admin")).json() == {
        "pass_on": True}
    assert client.put(f"{V1}/team/settings", json={"pass_on": "yes"}, headers=auth(world, "admin")).status_code == 400
    state = client.get(f"{V1}/sync/state", headers=auth(world, "admin")).json()
    assert state["pass_on"] is True and state["team"] == {"joined": None, "name": None, "asks": 0}
    assert {"agent_token", "pass_on"} <= set(state["features"])
    assert "team" not in client.get(f"{V1}/sync/state", headers=auth(world, "member")).json()


def test_a_member_who_may_not_invite_is_refused_and_one_who_may_sees_their_own(server_, world, kb):
    client = server_()
    asked = client.post(f"{V1}/team/invitations", json={"role": "reader"}, headers=auth(world, "member"))
    assert refused(asked) and code(asked) == "forbidden"
    client.put(f"{V1}/team/settings", json={"pass_on": True}, headers=auth(world, "admin"))
    above = client.post(f"{V1}/team/invitations", json={"role": "admin"}, headers=auth(world, "member"))
    assert refused(above)
    made = client.post(f"{V1}/team/invitations", json={"role": "member"}, headers=auth(world, "member"))
    assert made.status_code == 201
    joined = client.post(f"{V1}/join", json={"code": made.json()["code"], "name": "Gleb"}, headers=ORIGIN)
    assert joined.status_code == 201
    mine = client.get(f"{V1}/team/members", headers=auth(world, "member")).json()
    contract.component("TeamMemberList", mine)
    assert {m["name"] for m in mine["members"]} == {"Boris", "Gleb"}
    assert next(m for m in mine["members"] if m["name"] == "Gleb")["invited_by_name"] == "Boris"
    invitations = client.get(f"{V1}/team/invitations", headers=auth(world, "member")).json()["invitations"]
    assert [i["id"] for i in invitations] == [made.json()["id"]]
    state = client.get(f"{V1}/sync/state", headers=auth(world, "admin")).json()
    assert state["team"]["name"] == "Gleb"
    # Гостю тоже: «Приглашают: все» — любой участник, роль не выше своей (читатель — читателя)
    reader = client.post(f"{V1}/team/invitations", json={"role": "member"}, headers=auth(world, "reader"))
    assert refused(reader)
    assert client.post(f"{V1}/team/invitations", json={"role": "reader"},
                       headers=auth(world, "reader")).status_code == 201


def test_the_sixth_person_a_day_waits_until_tomorrow(server_, world, kb, monkeypatch):
    client = server_()
    client.put(f"{V1}/team/settings", json={"pass_on": True}, headers=auth(world, "admin"))
    monkeypatch.setattr(team.limits, "JOINS_A_DAY", 1)
    codes = [client.post(f"{V1}/team/invitations", json={"role": "reader"}, headers=auth(world, "member")).json()[
        "code"] for _ in range(2)]
    assert client.post(f"{V1}/join", json={"code": codes[0], "name": "One"}, headers=ORIGIN).status_code == 201
    late = client.post(f"{V1}/join", json={"code": codes[1], "name": "Two"}, headers=ORIGIN)
    assert late.status_code == 429 and code(late) == "too_many" and int(late.headers["Retry-After"]) > 3600


def test_removal_with_the_chain_over_http(server_, world, kb):
    client = server_()
    client.put(f"{V1}/team/settings", json={"pass_on": True}, headers=auth(world, "admin"))
    made = client.post(f"{V1}/team/invitations", json={"role": "reader"}, headers=auth(world, "member")).json()
    gleb = client.post(f"{V1}/join", json={"code": made["code"], "name": "Gleb"}, headers=ORIGIN).json()
    out = client.delete(f"{V1}/team/members/{world['member']['uid']}?chain=1", headers=auth(world, "admin"))
    assert out.status_code == 200 and out.json()["chain"] == [gleb["member"]["uid"]]
    contract.component("TeamMember", out.json())
    assert client.get(f"{V1}/session", headers=bearer(gleb["token"])).status_code == 401


def test_an_administrator_device_invitation_closes_the_earlier_ones(server_, world, kb):
    client = server_()
    made = client.post(f"{V1}/team/invitations", json={"member": world["member"]["uid"],
                                                       "close": [world["member"]["token_id"]]},
                       headers=auth(world, "admin"))
    assert made.status_code == 201 and made.json()["closed"] == [world["member"]["token_id"]]
    contract.component("TeamInvitationMade", made.json())
    assert client.get(f"{V1}/session", headers=auth(world, "member")).status_code == 401


def test_the_requests_of_a_client_of_0_1_0a18_answer_as_before(server_, world, kb):
    """Прежний клиент: GET /team/tokens, DELETE /team/tokens/{id}, приглашение без close, состояние обмена — те же
    поля; новые поля он не читает. Настоящий клиент 0.1.0a18 против этого сервера — tests/cloud/u01_from_a18.py."""
    client = server_()
    listed = client.get(f"{V1}/team/tokens", headers=auth(world, "member")).json()
    assert {"id", "person", "device", "created_at", "last_used_at", "revoked_at"} <= set(listed["tokens"][0])
    own = client.post(f"{V1}/team/invitations", json={"member": world["member"]["uid"]}, headers=auth(world, "member"))
    assert own.status_code == 201
    state = client.get(f"{V1}/sync/state", headers=auth(world, "member")).json()
    assert {"format", "base", "crystal", "last", "mark", "role"} <= set(state)
    gone = client.delete(f"{V1}/team/tokens/{world['reader']['token_id']}", headers=auth(world, "admin"))
    assert gone.status_code == 200 and gone.json()["revoked_at"] and gone.json()["closed"] is True
    contract.component("TeamToken", gone.json())
