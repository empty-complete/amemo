"""The person of the base joins under the own id, a browser join survives a lost answer, a device link on the wrong id.

loss-3c: the server's base has its own person (it wrote records before the server; here made with amemo identity
adopt on the server). An ordinary invitation refuses this id; only `amemo team invite --author <uid>` on the server
makes an invitation that this id alone accepts, from its own amemo. loss-3d: the browser page sends no person id (the
server gives one) and keeps the code and the name of the browser, so the same code again after a lost answer gives a
new token. F3 («Доступ», lines 95 and 435): a device link pasted into an amemo of another id with no connections is
taken with one press and the id comes from the server; with connections under its own id it is refused before the
code is used (identity_remote).
"""
import json
import urllib.error
import urllib.request
import uuid

from live import URL, HTTPError, check, health, log, step, wait


def _browser_post(path: str, body: dict) -> tuple[int, dict]:
    """POST as the page /join sends it (web/src/features/team/JoinPage.tsx)."""
    req = urllib.request.Request(f"{URL}{path}", data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "Accept": "application/json",
                                          "Origin": URL, "Sec-Fetch-Site": "same-origin"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def _browser_join(code: str, uid: str | None, name: str = "Браузер") -> tuple[int, dict]:
    return _browser_post("/api/v1/join", {"code": code, "name": name, "device": "browser",
                                          **({"uid": uid} if uid else {})})


def _page_join(code: str, device: str, name: str) -> tuple[int, dict]:
    """What the page does (JoinPage.tsx): the preview first (no id, the name of this browser, by which a repeat
    after a lost answer is known), then the join under that name."""
    status, seen = _browser_post("/api/v1/join/preview", {"code": code, "device": device})
    if status != 200:
        return status, seen
    return _browser_post("/api/v1/join", {"code": code, "name": name, "device": device})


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
            check(e.code == "identity_taken" and isinstance(e.body, dict) and e.body.get("reason") == "known",
                  "the refusal is not identity_taken (known)", e.body)
    with step("amemo team invite --author <uid>: only this id accepts it, the browser is refused"):
        made = json.loads(server.amemo("team", "invite", "--role", "admin", "--author", olya.uid,
                                       "--json").stdout)
        check(made.get("author") == olya.uid and made.get("role") == "admin",
              "the invitation of the server command line is not made for the person of the base", made)
        for uid in (None, str(uuid.uuid4())):
            status, answer = _browser_join(made["code"], uid)
            check(status == 409 and answer.get("code") == "identity_mismatch",
                  "a browser took the invitation made for the person of the base", (status, answer))
        olya.connect(f"{URL}/join#{made['code']}")
        row = server.sql(f"SELECT m.role || ' ' || p.agent FROM member m JOIN person p ON p.uid = m.person "
                         f"WHERE m.person = '{olya.uid}' AND m.removed_at IS NULL").strip()
        check(row == "admin person:olya", "Olya is not an administrator under the id that wrote the records", row)
        world.report.append("- the person of the server's base joined under the own id with amemo team invite "
                            "--author")
    with step("the service starts again after the person of the base has joined"):
        server.run("restart", "amemo")
        wait("the server answers again after the restart", lambda: health(), timeout=120)
        olya.exchange()
    with step("a browser join whose answer was lost: the same code and browser again give a new token"):
        code = _code(server.invite(role="member"))
        device = "Браузер · v3ra01"                 # the name the page keeps for this browser
        status, first = _page_join(code, device, "Вера")
        check(status == 201, "the browser join was refused", first)
        status, second = _page_join(code, device, "Вера")
        check(status == 201 and second["member"]["uid"] == first["member"]["uid"]
              and second["token"] != first["token"],
              "the same code from the same browser after a lost answer gave no new token", (status, second))
        check(_session(first["token"]) == 401 and _session(second["token"]) == 200,
              "the first, never used token still works or the new one does not")
        status, third = _page_join(code, "Браузер · m4ll0r", "Мэллори")
        check(status == 403 and third.get("code") == "invitation_invalid", "another browser took the used code",
              third)
    with step("a removed member comes back through the browser page with the readmission link"):
        vera = second["member"]["uid"]
        server.amemo("team", "remove", vera)
        link = server.invite(member=vera)
        status, back = _page_join(_code(link), "Браузер · v3ra02", "Вера снова")
        check(status == 201 and back["member"]["uid"] == vera and back["member"]["name"] == "Вера снова",
              "the browser page could not take the readmission link", (status, back))
        check(_session(back["token"]) == 200, "the token of the readmitted member does not work")
        status, again = _page_join(_code(server.invite(member=vera)), "Браузер · v3ra03", "Вера")
        check(status == 201 and again["member"]["uid"] == vera,
              "the browser page could not take a device invitation of a member", (status, again))
        world.report.append("- a removed member came back through the browser page; a device link works there too")
    with step("a device link in the amemo of another id: «Вы там: Оля», one press, the id comes from the server"):
        # «Доступ», lines 95 and 435 (F3): a computer with no connections under its own id adopts the member's uid;
        # its records made before move with the person
        petr = world.member("petr", "Петя")
        before = petr.write("Запись Пети до ссылки", crystal=petr.personal)
        link = server.invite(member=olya.uid)
        made = petr.connect(link)
        check((made["preview"].get("member") or {}).get("uid") == olya.uid,
              "the preview of a device link does not name Olya", made["preview"])
        me = petr.get("/api/v1/identity")
        check(me.get("uid") == olya.uid, "the second computer did not take Olya's id from the server", me)
        tokens = server.sql(f"SELECT count(*) FROM access_token WHERE person = '{olya.uid}' "
                            "AND revoked_at IS NULL").strip()
        check(tokens == "2", "the second computer did not join as Olya's second device", tokens)
        check(petr.has(before), "the record made before the link is gone", before)
        log(f"the record made before: {json.dumps(petr.record(before), ensure_ascii=False)[:300]}")
        world.report.append("- a device link in an amemo of another id: one press, the id came from the server")
    with step("a device link in an amemo that has this crystal under its own id: refused, the code is kept"):
        # the stand has one cloud crystal, so «already connected» comes first; the refusal for connections to other
        # crystals under the own id (identity_remote) is proven in tests/test_join_review.py
        ruth = world.member("ruth", "Рут")
        ruth.connect(server.invite(role="member"))
        link = server.invite(member=olya.uid)
        try:
            ruth.post("/api/v1/remotes", {"url": URL, "code": _code(link), "label": "Олин сервер"})
            check(False, "a device link of Olya was accepted by a computer with connections under its own id")
        except HTTPError as e:
            check(e.code == "already_connected", "the refusal does not name already_connected", e.body)
        unused = server.sql(f"SELECT count(*) FROM invitation WHERE member = '{olya.uid}' AND used_at IS NULL "
                            "AND expires_at > now()").strip()
        check(unused == "1", "the refused device invitation was used up", unused)
