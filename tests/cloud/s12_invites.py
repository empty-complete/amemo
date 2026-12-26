"""Tokens and who invites (net-3): a member invites a member, a revoked computer, removal with the week's chain.

«Приглашают: все»: an administrator switches it on in their own amemo, a member invites a new person, the
administrator sees «Новый участник» after the next exchange; a member may not invite above their role. A revoked
computer: its token for AI and its unused invitation are closed with it, and the token for AI no longer opens the
server. «Исключить» with «Вошли за 7 дней»: the person and the one they brought today go in one request.
"""
import json
import urllib.error
import urllib.request

from live import URL, HTTPError, check, log, step


def _server(method: str, path: str, token: str):
    """A request straight to the server with a bearer token (as an agent would make it)."""
    req = urllib.request.Request(URL + path, method=method, headers={"Authorization": f"Bearer {token}",
                                                                     "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        return e.code, None


def _team(member, path: str) -> str:
    return f"/api/v1/crystals/{member.team_id}/team/{path}"


def run(world):
    server = world.server
    admin = world.members.get("alex")                 # the first administrator (s01)
    if admin is None:                                 # a range that begins after s01: they connect here
        admin = world.member("alex", "Алекс")
        admin.connect(world.notes["admin_link"])
    with step("the administrator switches «Приглашают» to «все» in their own amemo"):
        before = admin.get(_team(admin, "settings"))
        check(before.get("pass_on") is False, "«Приглашают» is not «администраторы» by default", before)
        admin.request("PUT", _team(admin, "settings"), {"pass_on": True})
    hana = world.member("hana", "Хана")
    with step("a member invites a new person; the administrator sees «Новый участник»"):
        hana.connect(server.invite(role="member"))
        made = hana.post(_team(hana, "invitations"), {"role": "member", "days": 1})
        link = made.get("link") or f"{URL}/join#{made['code']}"
        ivan = world.member("ivan", "Иван")
        ivan.connect(link)
        by = server.sql(f"SELECT invited_by FROM member WHERE person = '{ivan.uid}'").strip()
        check(by == hana.uid, "the new person is not recorded as invited by the member", by)
        mine = hana.get(_team(hana, "members"))["members"]
        check({m["uid"] for m in mine} == {hana.uid, ivan.uid}, "the member sees more than themselves and their own",
              mine)
        admin.exchange()
        point = admin.remote().get("team") or {}
        check(point.get("name") == "Иван" and isinstance(point.get("joined"), int),
              "the administrator's crystal does not name the new member after the exchange", point)
        world.report.append("- «Приглашают: все»: a member invited Ivan, the administrator's state names him")
    with step("a member may not invite above their own role"):
        try:
            ivan.post(_team(ivan, "invitations"), {"role": "admin"})
            refused = None
        except HTTPError as e:
            refused = e
        check(refused is not None and refused.status == 403, "a member invited an administrator",
              refused and refused.body)
    with step("a revoked computer: its token for AI and its unused invitation are closed with it"):
        ai = hana.post(_team(hana, "tokens"), {"agent": True, "name": "Claude"})
        status, seen = _server("GET", "/api/v1/session", ai["token"])
        check(status == 200 and seen and str(seen.get("agent", "")).startswith("model:"),
              "the token for AI does not open the server as a model", seen)
        status, _ = _server("GET", "/api/v1/team/members", ai["token"])
        check(status == 403, "the token for AI reads the members", status)
        pending = hana.post(_team(hana, "invitations"), {"role": "reader", "days": 1})
        device = hana.remote()["device"]
        # what the window of «Отозвать» sends: the computer and everything that came from it by via, read from the list
        listed = admin.get(_team(admin, "tokens") + "?all=true")["tokens"]
        came, grew = {device}, True
        while grew:
            grew = False
            for t in listed:
                if t.get("via") in came and t["id"] not in came and not t.get("revoked_at"):
                    came.add(t["id"])
                    grew = True
        check(ai["token_id"] in came, "the list does not name the token for AI as come from the computer", listed)
        out = admin.post(_team(admin, "tokens/revoke"), {"tokens": sorted(came)})
        log(f"revoked: {json.dumps(out, ensure_ascii=False)[:400]}")
        check(all(t["closed"] for t in out["tokens"]), "the revoked tokens are not closed", out)
        left = server.sql(f"SELECT count(*) FROM invitation WHERE id = '{pending['id']}'").strip()
        check(left == "0", "the unused invitation of the revoked computer is still there", left)
        status, _ = _server("GET", "/api/v1/session", ai["token"])
        check(status == 401, "the token for AI of the revoked computer still opens the server", status)
        hana.exchange(ok=(200, 409))
        check(hana.remote()["state"] == "revoked", "the revoked computer does not show «доступ закрыт»",
              hana.remote())
        world.report.append("- a revoked computer: its token for AI and its invitation are closed")
    with step("«Исключить» with «Вошли за 7 дней»: the member and the one they brought go together"):
        gone = admin.request("DELETE", _team(admin, f"members/{hana.uid}"), params={"chain": "1"})
        check(gone.get("chain") == [ivan.uid], "the removal did not take the person brought this week", gone)
        rows = server.sql(f"SELECT count(*) FROM member WHERE person IN ('{hana.uid}', '{ivan.uid}') "
                          "AND removed_at IS NOT NULL").strip()
        check(rows == "2", "not both are removed", rows)
        ivan.exchange(ok=(200, 409))
        check(ivan.remote()["state"] == "revoked", "the person removed with the chain still exchanges", ivan.remote())
        admin.request("PUT", _team(admin, "settings"), {"pass_on": False})
        world.report.append("- removal with the week's chain: two members in one request")
