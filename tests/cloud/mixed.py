"""Actions shared by the mixed versions and upgrade scenarios."""
import json
import os
import urllib.request

from live import URL, Member, Server, sh, unique


def upgrade_member(member: Member) -> None:
    """The build may still have the release's version number."""
    member.stop()
    sh(member.venv / "bin" / "pip", "install", "-q", "--disable-pip-version-check", "--force-reinstall",
       os.environ["CLOUD_WHEEL"])
    member.start()


def upgrade_server(server: Server) -> None:
    """The documented update, keeping the operator's .env.team, volumes and backup."""
    sh("git", "-C", server.repo, "checkout", "-q", "--detach", os.environ["CLOUD_SHA"])
    server.prepare(keep_env=True)
    server.build()
    server.amemo("backup", "create")
    server.up()


def server_call(method: str, path: str, token: str, body=None, *, page=False):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(URL + path, data=data, method=method, headers={
        "Authorization": f"Bearer {token}", "Accept": "application/json",
        **({"Origin": URL} if page else {}),
        **({"Content-Type": "application/json"} if data else {})})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read() or b"null")


def token_of(member: Member) -> str:
    return member.sql("SELECT token FROM remote ORDER BY name LIMIT 1").strip()


def report(title: str, **fields) -> dict:
    return {"type": "report", "title": title, "authority": "Лаборатория", "language": "ru", **fields}


def server_card(admin: Member) -> tuple[str, dict]:
    """Only on the server's own page can a person put an abstract on the server (session.from_copy)."""
    title = unique("Отчёт на сервере")
    bib = report(title, abstract=unique("Аннотация на сервере"), note=unique("На полке"))
    payload = {"kind": "document", "label": {"ru": title}, "bib": bib}
    made = server_call("POST", "/api/v1/submit", token_of(admin),
                       {"proposals": [{"target": "atom", "payload": payload}]}, page=True)
    return f"atm:{made['records'][0]['record_id']}", bib


def edit_title(member: Member, ref: str, title: str) -> dict:
    """The whole card as the editor saves it. The service fills the origins of the fields."""
    view = member.record(ref)
    payload = {k: v for k, v in view["payload"].items() if k != "bib_by"}
    payload["bib"] = {**payload["bib"], "title": title}
    return member.post("/api/v1/submit", {"proposals": [{"target": "atom", "record_id": ref.removeprefix("atm:"),
                                                        "base_revision": view["revision"], "payload": payload}]})
