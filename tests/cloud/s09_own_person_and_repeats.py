"""The person of the base joins under the own id, a browser join survives a lost answer, a device link on the wrong id.

loss-3c: the server's base has its own person (it wrote records before the server; here made with amemo identity
adopt on the server). An ordinary invitation refuses this id; only `amemo team invite --member <uid>` on the server
makes an invitation that this id alone accepts, from its own amemo. loss-3d: the browser page sends one person id with
every try, so the same code again after a lost answer gives a new token. simple-5: a device invitation pasted into the
amemo of a computer with another id is refused before the code is used; after «Это я на другой машине» (identity
adopt) the same code works.
"""
import json
import urllib.error
import urllib.request
import uuid

from live import URL, HTTPError, check, step


def _browser_join(code: str, uid: str | None, name: str = "Браузер") -> tuple[int, dict]:
    """POST /api/v1/join as the page /join sends it (web/src/features/team/JoinPage.tsx)."""
    body = {"code": code, "name": name, "device": "browser", **({"uid": uid} if uid else {})}
    req = urllib.request.Request(f"{URL}/api/v1/join", data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "Accept": "application/json",
                                          "Origin": URL, "Sec-Fetch-Site": "same-origin"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def _session(token: str) -> int:
    req = urllib.request.Request(f"{URL}/api/v1/session", headers={"Authorization": f"Bearer {token}",
                                                                    "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code


def _code(link: str) -> str:
    return link.split("#", 1)[1]


def run(world):
    server = world.server
    olya = world.member("olya", "Оля")
    with step("the base of the server has its own person under Olya's id (a personal base that became the server)"):
        server.run("exec", "-T", "-e", "AMEMO_AGENT=person:olya", "amemo", "amemo", "identity", "adopt", olya.uid)
        agent = server.sql(f"SELECT agent FROM person WHERE uid = '{olya.uid}'").strip()
        check(agent == "person:olya", "the server's base has no own person under Olya's id", agent)
    with step("an ordinary invitation does not take this id"):
        code = _code(server.invite(role="member"))
        try:
            olya.post("/api/v1/remotes", {"url": URL, "code": code, "label": "Сервер Оли"})
            check(False, "an ordinary invitation let a second device take the id of the server's own person")
        except HTTPError as e:
            check(e.code == "identity_taken", "the refusal is not identity_taken", e.body)
    with step("amemo team invite --member <uid>: only this id accepts it, the browser is refused"):
        made = json.loads(server.amemo("team", "invite", "--member", olya.uid, "--json").stdout)
        check(made.get("person") == olya.uid and made.get("role") == "admin" and not made.get("link"),
              "the invitation of the server command line is not bound to the person of the base", made)
        for uid in (None, str(uuid.uuid4())):
            status, answer = _browser_join(made["code"], uid)
            check(status == 409 and answer.get("code") == "identity_mismatch",
                  "a browser took the invitation made for the person of the base", (status, answer))
        olya.connect(f"{URL}/join#{made['code']}")
        row = server.sql(f"SELECT m.role || ' ' || p.agent FROM member m JOIN person p ON p.uid = m.person "
                         f"WHERE m.person = '{olya.uid}' AND m.removed_at IS NULL").strip()
        check(row == "admin person:olya", "Olya is not an administrator under the id that wrote the records", row)
        world.report.append("- the person of the server's base joined under the own id with amemo team invite "
                            "--member")
    with step("a browser join whose answer was lost: the same code and id again give a new token"):
        code = _code(server.invite(role="member"))
        page = str(uuid.uuid4())                    # the id the page keeps beside the code for the session
        status, first = _browser_join(code, page, "Вера")
        check(status == 201, "the browser join was refused", first)
        status, second = _browser_join(code, page, "Вера")
        check(status == 201 and second["member"]["uid"] == page and second["token"] != first["token"],
              "the same code from the same page after a lost answer gave no new token", (status, second))
        check(_session(first["token"]) == 401 and _session(second["token"]) == 200,
              "the first, never used token still works or the new one does not")
        status, third = _browser_join(code, str(uuid.uuid4()), "Мэллори")
        check(status == 403 and third.get("code") == "invitation_invalid", "another page took the used code", third)
    with step("a device link pasted into the amemo of another id: refused, the code is kept, adopt, then it works"):
        petr = world.member("petr", "Петя")
        link = server.invite(member=olya.uid)
        try:
            petr.post("/api/v1/remotes", {"url": URL, "code": _code(link), "label": "Олин сервер"})
            check(False, "a device invitation of Olya was accepted under another id")
        except HTTPError as e:
            check(e.code == "identity_mismatch", "the refusal does not name identity_mismatch", e.body)
        unused = server.sql(f"SELECT count(*) FROM invitation WHERE member = '{olya.uid}' AND used_at IS NULL "
                            "AND expires_at > now()").strip()
        check(unused == "1", "the refused device invitation was used up", unused)
        petr.post("/api/v1/identity/adopt", {"uid": olya.uid})
        petr.connect(link)
        tokens = server.sql(f"SELECT count(*) FROM access_token WHERE person = '{olya.uid}' "
                            "AND revoked_at IS NULL").strip()
        check(tokens == "2", "the second computer did not join as Olya's second device", tokens)
