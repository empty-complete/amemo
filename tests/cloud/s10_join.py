"""Joining without dead ends (net-1): a lost join answer, the preview line of an author, a name changed everywhere.

join-3: the server accepted the code, but the answer broke on the way back; amemo asks again after 2 s with the same
code and the same device and is connected, no new code. join-1: an ordinary invitation refuses a known id before the
code is used, an author invitation shows «Вы автор N записей» to that id only. Name: a name changed in the own amemo
with everywhere goes to the server with the next exchange.
"""
from live import URL, HTTPError, check, log, step


def _code(link: str) -> str:
    return link.split("#", 1)[1]


def run(world):
    server = world.server
    erin = world.member("erin", "Эрин", wire=True)
    with step("the answer of the join is lost: amemo asks again with the same code and is connected"):
        link = server.invite(role="member")
        erin.wire.drop("/api/v1/join")
        mark = erin.wire.mark()
        made = erin.connect(link)
        sent = [p for m, p in erin.wire.requests(mark) if m == "POST" and p.startswith("/api/v1/join")
                and "preview" not in p]
        check(erin.wire.dropped == ["/api/v1/join"], "the recorder did not lose the first join answer",
              erin.wire.dropped)
        check(len(sent) == 2, "amemo did not ask the server again after the lost answer", sent)
        check(made["made"]["role"] == "member" and erin.remote()["state"] == "in_sync",
              "after a lost answer the member is not connected", made)
        tokens = server.sql(f"SELECT count(*) FROM access_token WHERE person = '{erin.uid}'").strip()
        revoked = server.sql(f"SELECT count(*) FROM access_token WHERE person = '{erin.uid}' "
                             "AND revoked_at IS NOT NULL").strip()
        log(f"tokens of Erin: {tokens}, revoked {revoked}")
        check(server.sql(f"SELECT count(*) FROM access_token WHERE person = '{erin.uid}' AND revoked_at IS NULL "
                         "AND last_used_at IS NOT NULL").strip() == "1",
              "the repeated join did not give exactly one working token")
        world.report.append(f"- a lost join answer: amemo asked again ({len(sent)} joins), one working token")
    with step("the author of exchanged records: an ordinary code refuses, an author invitation names the count"):
        gleb = world.member("gleb", "Глеб")
        # Gleb's id is known to the server as an author: a person row without an agent and without a member row,
        # what an import or an exchange leaves for the author of records (s08 takes the whole bundle path)
        server.sql(f"INSERT INTO person (uid, name) VALUES ('{gleb.uid}', 'Глеб до сервера') ON CONFLICT DO NOTHING")
        ordinary = server.invite(role="reader")
        seen = gleb.post("/api/v1/remotes/preview", {"url": URL, "code": _code(ordinary)})
        check("you" not in seen, "the preview of an ordinary code tells a known id that it is an author", seen)
        try:
            gleb.post("/api/v1/remotes", {"url": URL, "code": _code(ordinary), "name": gleb.name})
            refused = None
        except HTTPError as e:
            refused = e
        check(refused is not None and refused.code == "identity_taken", "an ordinary code took a known id",
              refused and refused.body)
        author = server.invite(role="member", author=gleb.uid)
        seen = gleb.post("/api/v1/remotes/preview", {"url": URL, "code": _code(author)})
        check(isinstance(seen.get("you"), dict) and "author" in seen["you"],
              "the preview of an author invitation does not tell the author", seen)
        gleb.connect(author)
        row = server.sql(f"SELECT m.role FROM member m WHERE m.person = '{gleb.uid}' AND m.removed_at IS NULL").strip()
        check(row == "member", "Gleb is not a member under his id", row)
        used = server.sql("SELECT count(*) FROM invitation WHERE used_at IS NULL AND role = 'reader' "
                          "AND expires_at > now()").strip()
        check(int(used) >= 1, "the refused ordinary code was used up", used)
    with step("a name changed everywhere reaches the server with the next exchange"):
        name = "Эрин Новая"
        erin.request("PATCH", "/api/v1/identity", {"name": name, "everywhere": True})
        erin.exchange()
        there = server.sql(f"SELECT name FROM person WHERE uid = '{erin.uid}'").strip()
        check(there == name, "the name changed everywhere is not on the server", there)
        logged = server.sql(f"SELECT count(*) FROM access_log WHERE action = 'name_change' "
                            f"AND person = '{erin.uid}'").strip()
        check(logged == "1", "the access log has no name_change row for Erin", logged)
