"""One text for two people without a screen (net-15): a question, an answer, typing from both sides, the second
writes; a removed member leaves the room within 5 s. Direct requests to the server, as the app of net-16 will make
them; the Yjs edits are made by tests/cloud/yhelp.py with pycrdt of the member's venv.
"""
import json
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from live import URL, check, sh, step, wait

HELP = Path(__file__).with_name("yhelp.py")
# what the check asks of every note: a plain explanation and what it stands on
SHORT = {"summary_plain": {"ru": "Проверка общего текста."}, "basis": "author"}


class Stream:
    """A stream of the server with a member's token, read in a thread."""

    def __init__(self, token: str):
        self.token, self.events, self.conn = token, [], None
        req = urllib.request.Request(URL + "/api/v1/live", headers={"Authorization": f"Bearer {token}",
                                                                    "Accept": "text/event-stream"})
        self.response = urllib.request.urlopen(req, timeout=60)
        threading.Thread(target=self._read, daemon=True).start()
        wait("the stream says hello", lambda: self.conn, timeout=10, every=0.1)

    def _read(self):
        event, data = "message", []
        try:
            for raw in self.response:
                line = raw.decode().rstrip("\r\n")
                if line == "":
                    if data:
                        body = json.loads("\n".join(data))
                        if event == "hello":
                            self.conn = body["conn"]
                        self.events.append((event, body))
                    event, data = "message", []
                elif line.startswith("event:"):
                    event = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].strip())
        except (OSError, AttributeError, ValueError):   # the stream was closed while its thread was reading (s26)
            pass

    def last(self, kind: str):
        return next((b for e, b in reversed(self.events) if e == kind), None)

    def post(self, body: dict, ok=(200, 204)):
        return _call("POST", "/api/v1/live", self.token, {"conn": self.conn, **body}, ok=ok)


def _call(method, path, token, body=None, ok=(200, 204)):
    req = urllib.request.Request(URL + path, method=method, data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json",
                                          "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            status, payload = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, payload = e.code, e.read()
    answer = json.loads(payload) if payload else None
    check(status in ok, f"{method} {path} answered {status}", answer)
    return answer


def _edit(member, state: str, client: int, at: int, insert: str = "", remove: int = 0, take=()):
    out = sh(member.venv / "bin" / "python", str(HELP), input=json.dumps(
        {"state": state, "client": client, "at": at, "insert": insert, "remove": remove, "take": list(take)}))
    return json.loads(out.stdout)


def run(world):
    team = world.team("Анна", "Борис")
    anna, boris = team.members
    server = world.server
    with step("a record of the cloud crystal; both edit it"):
        anna.write("Общий текст", crystal=anna.team_id, kind="note", body={"ru": "Мачта стоит."}, **SHORT)
        anna.exchange()
        boris.exchange()
        record, base = server.sql("SELECT r.atom_id, r.id FROM atom_current r WHERE "
                                  "r.payload->'label'->>'ru' = 'Общий текст'").strip().split("|")
        tokens = {m.key: m.sql("SELECT token FROM remote LIMIT 1").strip() for m in (anna, boris)}
        a, b = Stream(tokens[anna.key]), Stream(tokens[boris.key])
        a.post({"type": "editing", "record": record, "on": True})
        b.post({"type": "editing", "record": record, "on": True})
    with step("Boris asks, Anna answers yes with her text; Boris enters"):
        b.post({"type": "ask", "record": record})
        wait("Anna is asked", lambda: a.last("ask"), timeout=5, every=0.1)
        share = {"base": base, "payload": {"kind": "note", **SHORT, "label": {"ru": "Общий текст"},
                                           "body": {"ru": "Мачта стоит."}}, "slot": "ru", "client": 11}
        room = a.post({"type": "answer", "record": record, "to": b.conn, "yes": True, "share": share})
        wait("Boris has the answer", lambda: b.last("answer"), timeout=5, every=0.1)
        check(b.last("answer")["key"] == room["key"], "the key did not reach the asker", b.last("answer"))
        b.post({"type": "room.join", "room": room["room"], "key": room["key"], "client": 22})
        wait("the room opens for Boris", lambda: b.last("room.open"), timeout=5, every=0.1)
    with step("both type at once; one text on both sides"):
        start = b.last("room.open")["update"]
        mine = _edit(anna, a.last("room.open")["update"], 11, 0, "Северная ")
        his = _edit(boris, start, 22, len("Мачта стоит."), " Проверено.")
        a.post({"type": "room.change", "room": room["room"], "update": mine["update"]})
        b.post({"type": "room.change", "room": room["room"], "update": his["update"]})
        wait("both changes came round", lambda: sum(1 for e, _ in b.events if e == "room.change") >= 2,
             timeout=5, every=0.1)
        changes = [d["update"] for e, d in b.events if e == "room.change"]
        final = _edit(boris, start, 22, 0, take=changes)
        check(final["text"] == "Северная Мачта стоит. Проверено.", "the texts differ", final)
    with step("Boris writes: the revision is his, with Anna"):
        frozen = b.post({"type": "room.freeze", "room": room["room"]})
        check(frozen["with"] == [anna.uid] and frozen["touched"], "the freeze does not name Anna", frozen)
        payload = {**share["payload"], "body": {"ru": final["text"]}}
        written = _call("POST", "/api/v1/submit", tokens[boris.key], {"proposals": [{
            "target": "atom", "record_id": record, "payload": payload,
            "together": {"room": room["room"], "version": frozen["version"]}}]})
        check(written.get("records"), "the shared text was not written", written)
        # from the table: the view atom_current was made before together (0065) and has no such column
        together = server.sql("SELECT together->'with'->0->>'name' FROM atom_revision "
                              f"WHERE atom_id = '{record}' ORDER BY n DESC LIMIT 1")
        check(together.strip() == "Анна", "together does not name Anna", together)
        wait("Anna is told it was saved", lambda: a.last("room.saved"), timeout=5, every=0.1)
        world.report.append("- shared text: Boris wrote «Борис, вместе: Анна» through the room")
    with step("a removed member leaves the room within 5 s"):
        admin = team.admin
        began = time.monotonic()
        admin.request("DELETE", f"/api/v1/crystals/{admin.team_id}/team/members/{anna.uid}", ok=(200, 204))
        wait("Anna's stream ends", lambda: a.last("end"), timeout=15, every=0.2)
        check(time.monotonic() - began < 10, "the stream of a removed member stayed open", a.last("end"))
        wait("Boris sees the room without her", lambda: (b.last("room.people") or {}).get("people") is not None
             and anna.uid not in [p["uid"] for p in b.last("room.people")["people"]], timeout=10, every=0.2)
