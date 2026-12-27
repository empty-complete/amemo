"""net-3, review of access («Доступ», «Токены», «Кто приглашает»), point 1: closed is closed. «Закрыть прежние»
removes the codes made with the closed tokens as «Отозвать» does (door-2, rights-1); revoking takes the lock, and
invite, the token for AI, a role, «Приглашают» and a removal check under it that the token is live and the role is
still there (door-3, rights-5); a revoke without an acting token works (door-6, rights-9); the week's chain goes
through members already removed (rights-7). Each test fails without its repair."""
import threading
import uuid

import pytest

from amemo import db, team
from test_service_write import V1
from test_team_invites import world as small_world
from test_team_service import auth

pytest_plugins = ["test_team_service"]          # фикстуры kb, start, world, server_


def bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


# --- door-2, rights-1: «Закрыть прежние» leaves no code behind (over HTTP) ---

def test_closing_the_earlier_computers_deletes_the_codes_made_with_them(server_, world, kb):
    http = server_()
    boris = world["member"]
    kept = http.post(f"{V1}/team/invitations", json={"member": boris["uid"], "days": 30}, headers=auth(world, "member"))
    assert kept.status_code == 201, kept.text
    assert http.put(f"{V1}/team/settings", json={"pass_on": True}, headers=auth(world, "admin")).status_code == 200
    person = http.post(f"{V1}/team/invitations", json={"role": "member"}, headers=auth(world, "member"))
    assert person.status_code == 201, person.text
    closed = http.post(f"{V1}/team/invitations", json={"member": boris["uid"], "hours": 24,
                                                       "close": [boris["token_id"]]}, headers=auth(world, "admin"))
    assert closed.status_code == 201, closed.text
    assert closed.json()["closed"] == [boris["token_id"]] and closed.json()["invitations_deleted"] == 2
    for code in (kept.json()["code"], person.json()["code"]):
        joined = http.post(f"{V1}/join", json={"code": code, "name": "Вор", "device": "чужой"})
        assert joined.status_code == 403 and joined.json()["code"] == "invitation_invalid"
    fresh = http.post(f"{V1}/join", json={"code": closed.json()["code"], "uid": boris["uid"], "device": "новый"})
    assert fresh.status_code == 201, fresh.text


def test_an_administrator_closing_their_own_computers_keeps_the_new_invitation(server_, world, kb):
    http = server_()
    anna = world["admin"]
    made = http.post(f"{V1}/team/invitations", json={"member": anna["uid"], "hours": 2,
                                                     "close": [anna["token_id"]]}, headers=auth(world, "admin"))
    assert made.status_code == 201, made.text
    joined = http.post(f"{V1}/join", json={"code": made.json()["code"], "uid": anna["uid"], "device": "новый"})
    assert joined.status_code == 201, joined.text


# --- door-3, rights-5: nothing is made in the name of a revoked token or a lost role ---

def test_a_request_that_waited_for_its_body_after_a_revoke_makes_nothing(kb):
    w = small_world(kb)
    team.revoke_tokens(kb, [str(w["member_token"])], actor=w["admin"], actor_token=uuid.UUID(w["admin_token"]))
    with pytest.raises(team.TeamError) as e:
        team.invite(kb, member=w["member"], actor=w["member"], token=w["member_token"])
    assert e.value.code == "forbidden"
    with pytest.raises(team.TeamError) as e:
        team.agent_token(kb, w["member"], "Claude", token=w["member_token"])
    assert e.value.code == "forbidden"
    assert kb.execute("SELECT count(*) FROM invitation WHERE by_token = %s", (w["member_token"],)).fetchone()[0] == 0


def test_an_administrator_demoted_meanwhile_changes_nothing(kb):
    w = small_world(kb)
    third = team.join(kb, team.invite(kb, role="admin")["code"], name="Vera", device="laptop")
    vera, vera_token = uuid.UUID(third["member"]["uid"]), uuid.UUID(third["token_id"])
    team.set_role(kb, vera, "member", actor=w["admin"])
    for change in (lambda: team.set_role(kb, vera, "admin", actor=vera, token=vera_token),
                   lambda: team.set_pass_on(kb, True, actor=vera, token=vera_token),
                   lambda: team.remove(kb, w["member"], actor=vera, token=vera_token),
                   lambda: team.revoke_tokens(kb, [str(w["member_token"])], actor=vera, actor_token=vera_token)):
        with pytest.raises(team.TeamError) as e:
            change()
        assert e.value.code == "forbidden"
    assert team.member(kb, vera)["role"] == "member" and team.member(kb, w["member"])["removed_at"] is None
    assert kb.execute("SELECT revoked_at FROM access_token WHERE id = %s", (w["member_token"],)).fetchone() == (None,)


def test_revoking_waits_for_the_lock_of_the_team(kb, dsn):
    w = small_world(kb)
    holder, other = db.connect(dsn), db.connect(dsn)
    done = []
    try:
        with holder.transaction():
            team._lock(holder)
            worker = threading.Thread(target=lambda: done.append(team.revoke_tokens(
                other, [str(w["member_token"])], actor=w["admin"], actor_token=uuid.UUID(w["admin_token"]))))
            worker.start()
            worker.join(0.5)
            assert done == []                       # revoking waits for the lock, as invitations and tokens do
        worker.join(10)
        assert done and done[0]["tokens"][0]["revoked_at"]
    finally:
        holder.close()
        other.close()


# --- door-6, rights-9: a revoke without an acting token closes the token ---

def test_a_revoke_without_an_acting_token_closes_the_token(kb):
    w = small_world(kb)
    out = team.revoke_token(kb, str(w["member_token"]), actor=None)
    assert out["revoked_at"] and out["closed"] is True


# --- rights-7: the week's chain goes through members already removed ---

def test_the_chain_goes_through_a_member_removed_before(kb):
    w = small_world(kb)
    team.set_pass_on(kb, True, actor=w["admin"])
    gleb = team.join(kb, team.invite(kb, role="member", actor=w["member"])["code"], name="Gleb")
    gleb_uid = uuid.UUID(gleb["member"]["uid"])
    dina = team.join(kb, team.invite(kb, role="member", actor=gleb_uid)["code"], name="Dina")
    team.remove(kb, gleb_uid, actor=w["admin"])
    assert [m["uid"] for m in team.chain(kb, w["member"])] == [dina["member"]["uid"]]
    out = team.remove(kb, w["member"], actor=w["admin"], with_chain=True)
    assert out["chain"] == [dina["member"]["uid"]]
