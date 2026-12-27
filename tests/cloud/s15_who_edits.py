"""Who edits (net-7): one presses the pencil, the others see the line within 2 s, a reader too, and nothing but the id
of the record went to the server.

Anna and Boris are members, Vera reads. Each own amemo holds one stream per server; the tabs of the app are streams
of the own amemo (GET /api/v1/live?crystal=…). Anna's pencil is a POST of her tab: the id of her record and on. The
first event of the server's own stream comes through Caddy within a second.
"""
import json
import threading
import time
import urllib.request

from live import URL, check, step, wait


class Tab:
    """A tab of the app: the stream of the own amemo, read in a thread, every event kept with its time."""

    def __init__(self, member, crystal: str):
        self.member, self.events, self.tab = member, [], None
        req = urllib.request.Request(f"{member.base}/api/v1/live?crystal={crystal}", headers={
            "Accept": "text/event-stream", "Sec-Fetch-Site": "same-origin", "Cookie": member.cookie or ""})
        self.response = urllib.request.urlopen(req, timeout=60)
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        event, data = "message", []
        try:
            for raw in self.response:
                line = raw.decode().rstrip("\r\n")
                if line == "":
                    if data:
                        body = json.loads("\n".join(data))
                        if event == "tab":
                            self.tab = body["tab"]
                        self.events.append((time.monotonic(), event, body))
                    event, data = "message", []
                elif line.startswith("event:"):
                    event = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].strip())
        except (OSError, AttributeError, ValueError):   # the tab was closed while its thread was reading
            pass

    def editing(self, record: str):
        """The people the last editing event (or hello) names for the record."""
        people = None
        for _, event, body in self.events:
            if event == "hello":
                people = next((r["people"] for r in body.get("editing", []) if r["record"] == record), people)
            elif event == "editing" and body.get("record") == record:
                people = body["people"]
        return people

    def close(self):
        self.response.close()


def _local(member, crystal: str, label: str) -> str:
    return member.sql(f"SELECT id FROM atom WHERE crystal = '{crystal}' AND id IN (SELECT atom_id FROM atom_revision "
                      f"WHERE payload->'label'->>'ru' = '{label}')").strip()


def run(world):
    team = world.team("Анна", "Борис", readers=("Вера",))
    anna, boris = team.members
    vera = team.readers[0]
    with step("a record of the cloud crystal is on every computer"):
        anna.write("Точка росы", crystal=anna.team_id)
        anna.exchange()
        for m in (boris, vera):
            m.exchange()
            check(m.count("Точка росы", crystal=m.team_id) == 1, f"{m.name} has not the record", m.crystals())
        features = anna.sql(f"SELECT value FROM meta WHERE key = 'versions_features:{anna.team_id}'")
        check("live" in features, "the server does not offer the channel", features)
    with step("the first event of the server's stream comes through Caddy within a second"):
        token = boris.sql("SELECT token FROM remote LIMIT 1").strip()
        began = time.monotonic()
        req = urllib.request.Request(URL + "/api/v1/live", headers={"Authorization": f"Bearer {token}",
                                                                    "Accept": "text/event-stream"})
        with urllib.request.urlopen(req, timeout=30) as r:
            first = b""
            while not first.startswith(b"event:"):
                first = r.readline()
            took = time.monotonic() - began
        check(first.strip() == b"event: hello" and took < 1.0, "hello did not come at once through Caddy",
              (first, took))
        check(r.headers.get("Cache-Control", "").find("no-transform") >= 0, "the stream may be transformed",
              dict(r.headers))
    tabs = {m.key: Tab(m, m.team_id) for m in (anna, boris, vera)}
    try:
        mine = _local(anna, anna.team_id, "Точка росы")
        theirs = {m.key: _local(m, m.team_id, "Точка росы") for m in (boris, vera)}
        wait("Anna's tab knows its id", lambda: tabs[anna.key].tab, timeout=20)
        with step("Anna presses the pencil: Boris and Vera see «Анна правит» within 2 s"):
            began = time.monotonic()
            anna.request("POST", "/api/v1/live", {"crystal": anna.team_id, "tab": tabs[anna.key].tab,
                                                  "type": "editing", "record": mine, "on": True}, ok=(204,))
            for m in (boris, vera):
                wait(f"{m.name} sees Anna", lambda m=m: tabs[m.key].editing(theirs[m.key]), timeout=10, every=0.1)
                people = tabs[m.key].editing(theirs[m.key])
                at = next(t for t, e, b in tabs[m.key].events if e == "editing")
                check(people[0]["name"] == "Анна" and at - began < 2.0, f"{m.name} did not see Anna in time",
                      (people, at - began))
                check("device" not in people[0], "the computer of another is shown", people)
            world.report.append(f"- who edits: the line reached Boris and Vera in {at - began:.2f} s")
        with step("only the id went to the server, never a text of the record"):
            logged = json.dumps(anna.calls[-1]["body"], ensure_ascii=False)
            check("Точка росы" not in logged, "the pencil sent the text", logged)
        with step("Anna closes the editor: the line goes away"):
            anna.request("POST", "/api/v1/live", {"crystal": anna.team_id, "tab": tabs[anna.key].tab,
                                                  "type": "editing", "record": mine, "on": False}, ok=(204,))
            wait("Boris sees nobody", lambda: tabs[boris.key].editing(theirs[boris.key]) == [], timeout=10, every=0.1)
        with step("Boris's own amemo exchanges at once after Anna's save (look)"):
            anna.edit(f"atm:{mine}", 1, "Точка росы, поправлено")
            began = time.monotonic()
            wait("Boris has the new text", lambda: boris.count("Точка росы, поправлено", crystal=boris.team_id) == 1,
                 timeout=25, every=0.5)
            world.report.append(f"- look: Boris had Anna's save after {time.monotonic() - began:.1f} s "
                                "(the pause of the exchange is 30 s)")
    finally:
        for t in tabs.values():
            t.close()
