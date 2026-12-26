"""A server base and a member base made by 0.1.0a18 are updated to this build: the member first, then the server."""
import json
import os
import urllib.request

from live import URL, HTTPError, Member, check, log, sh, step, unique, wait


def server_call(method: str, path: str, token: str, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(URL + path, data=data, method=method, headers={
        "Authorization": f"Bearer {token}", "Accept": "application/json",
        **({"Content-Type": "application/json"} if data else {})})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read() or b"null")


def token_of(member: Member) -> str:
    return member.sql("SELECT token FROM remote ORDER BY name LIMIT 1").strip()


def run(world):
    server = world.server
    p = Member("pavel", "Павел", world.venvs["a18"])
    q = Member("quinn", "Квинн", world.venvs["a18q"])
    world.members.update(pavel=p, quinn=q)
    team_labels = [unique("Запись a18"), unique("Ещё запись a18")]
    own_label = unique("Своя запись a18")
    with step("0.1.0a18: P is the first administrator, Q a member; both write into the cloud crystal"):
        for m in (p, q):
            m.create_database()
            for d in ("home", "state", "objects", "docs", "backups"):
                (m.home / d).mkdir(parents=True, exist_ok=True)
            m.cli("init")
        p.cli("remote", "add", URL, input=world.notes["admin_link"].split("#", 1)[1] + "\n")
        q.cli("remote", "add", URL, input=server.invite(role="member").split("#", 1)[1] + "\n")
        for m, label in ((p, team_labels[0]), (q, team_labels[1])):
            server_call("POST", "/api/v1/submit", token_of(m),
                        {"proposals": [{"target": "atom", "payload": {"kind": "document", "label": {"ru": label}}}]})
        batch = json.dumps({"proposals": [{"target": "atom", "payload": {"kind": "document",
                                                                          "label": {"ru": own_label}}}]})
        p.cli("submit", "-", input=batch)
        own_before = p.sql("SELECT count(*) FROM atom").strip()
    with step("P updates first (pip install --force-reinstall of this build, the same version number): the app says the server is old"):
        sh(p.venv / "bin" / "pip", "install", "-q", "--disable-pip-version-check", "--force-reinstall",
           os.environ["CLOUD_WHEEL"])
        p.start()
        listed = p.crystals()
        log(json.dumps(listed, ensure_ascii=False)[:2000])
        unfinished = listed.get("unfinished") or []
        check(unfinished, "after the update the connection made by 0.1.0a18 is not listed as one to finish", listed)
        name = unfinished[0]["name"]
        try:
            p.post("/api/v1/remotes/finish", {"name": name})
            said = "finished against the old server"
        except HTTPError as e:
            said = f"{e.status} {e.code}: {e.body.get('detail') if isinstance(e.body, dict) else e.body}"
            check(e.code == "server_old", "finishing the connection against a server of 0.1.0a18 fails without "
                  "saying that the server must be updated", e.body)
        check("older amemo" in (p.team() or {}).get("remote", {}).get("error", "") or any(
            "older amemo" in (u.get("error") or "") for u in p.crystals().get("unfinished") or []),
              "the crystals list does not say that the server must be updated", p.crystals())
        world.report.append(f"- member updated, server on 0.1.0a18: {said}")
        check(p.sql("SELECT count(*) FROM atom").strip() >= own_before, "updating the member lost records")
    with step("the operator updates the server as in «Updating»: git pull (checkout of this build), build, backup, up"):
        sh("git", "-C", server.repo, "checkout", "-q", "--detach", os.environ["CLOUD_SHA"])
        server.prepare(keep_env=True)
        server.build()
        server.amemo("backup", "create")
        server.up()
    with step("Q stays on 0.1.0a18: its token still works against the updated server"):
        seen = server_call("GET", "/api/v1/session", token_of(q))
        log(f"Q on 0.1.0a18 against this server: {json.dumps(seen, ensure_ascii=False)[:500]}")
        label = unique("Запись Q после обновления сервера")
        server_call("POST", "/api/v1/submit", token_of(q),
                    {"proposals": [{"target": "atom", "payload": {"kind": "document", "label": {"ru": label}}}]})
        team_labels.append(label)
        # net-3: the client of 0.1.0a18 against a server with tokens for AI and «Приглашают»: its own check of the
        # connection (GET /session) and its device list answer as before
        checked = q.cli("remote", "list", "--check").stdout
        log(f"0.1.0a18 remote list --check: {checked.strip()[:400]}")
        check("member" in checked and "connected" in checked,
              "0.1.0a18 does not see its connection and role on the updated server", checked)
        mine = server_call("GET", "/api/v1/team/tokens", token_of(q))
        check(mine["tokens"] and {"id", "device", "revoked_at"} <= set(mine["tokens"][0]),
              "the device list of 0.1.0a18 lost its fields", mine)
        world.report.append("- member on 0.1.0a18, server updated: the token works, writing through HTTP works, "
                            "remote list --check sees the connection")
    with step("P finishes the connection: every record written under 0.1.0a18 arrives, nothing is lost"):
        listed = p.crystals()
        pending = listed.get("unfinished") or []
        if pending:
            p.post("/api/v1/remotes/finish", {"name": pending[0]["name"]})
        crystal = wait("the connected crystal appears", lambda: next(
            (c for c in p.crystals()["crystals"] if c.get("remote")), None), timeout=60)
        p.team_id = crystal["id"]
        p.idle()
        p.exchange()
        for label in team_labels:
            check(p.count(label) == 1, f"the record «{label}» written under 0.1.0a18 is not in the copy once",
                  p.remote())
        check(p.count(own_label, "*") == 1, "the personal record written under 0.1.0a18 is lost or doubled")
        check(server.sql("SELECT count(*) FROM atom").strip() != "0", "the updated server has no records")
    with step("Q updates too and connects its kept connection"):
        q.stop()
        sh(q.venv / "bin" / "pip", "install", "-q", "--disable-pip-version-check", "--force-reinstall",
           os.environ["CLOUD_WHEEL"])
        q.start()
        pending = q.crystals().get("unfinished") or []
        check(pending, "the connection Q made under 0.1.0a18 is not offered to finish", q.crystals())
        q.post("/api/v1/remotes/finish", {"name": pending[0]["name"]})
        crystal = wait("the connected crystal of Q appears", lambda: next(
            (c for c in q.crystals()["crystals"] if c.get("remote")), None), timeout=60)
        q.team_id = crystal["id"]
        q.idle()
        for label in team_labels:
            check(q.count(label) == 1, f"Q does not have «{label}» once after updating", q.remote())

