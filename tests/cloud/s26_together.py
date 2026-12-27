"""One text for two people through breaks (net-16), with requests as the app of the shared editor makes them: a break
of 10 s catches up without losing a letter; a break longer than the room lives brings the text back whole, and the
second one who comes back doubles no letter of it; a role taken away while typing ends the text for that person and
the room goes on. The Yjs edits are made by tests/cloud/yhelp.py with pycrdt of the member's venv, as in s23.

The long break needs the short times of the stand (AMEMO_LIVE_TIMES with room=…); without them that step is skipped
and the report says so.
"""
import os
import time

from live import check, step, wait
from s23_room import SHORT, Stream, _call, _edit


def _times() -> dict[str, float]:
    out = {}
    for part in (os.environ.get("AMEMO_LIVE_TIMES") or "").split(","):
        name, _, value = part.partition("=")
        try:
            out[name.strip()] = float(value)
        except ValueError:
            continue
    return out


def _back(stream, record: str, base: str, key: str, opened: dict, state: str, client: int):
    """room.resume with the whole document, as the app comes back into a room it had open (opened: its room.open)."""
    return stream.post({"type": "room.resume", "record": record, "key": key, "origin": opened["origin"],
                        "client": client, "share": {"state": state, "base": base, "fields": opened["fields"],
                                                    "slot": opened["slot"], "room": opened["room"],
                                                    "version": opened["version"]}})


def run(world):
    team = world.team("Анна", "Борис")
    anna, boris = team.members
    server = world.server
    with step("a record of the cloud crystal; both edit it; a room from Anna's yes"):
        anna.write("Через разрывы", crystal=anna.team_id, kind="note", body={"ru": "Начало."}, **SHORT)
        anna.exchange()
        boris.exchange()
        record, base = server.sql("SELECT r.atom_id, r.id FROM atom_current r WHERE "
                                  "r.payload->'label'->>'ru' = 'Через разрывы'").strip().split("|")
        tokens = {m.key: m.sql("SELECT token FROM remote LIMIT 1").strip() for m in (anna, boris)}
        a, b = Stream(tokens[anna.key]), Stream(tokens[boris.key])
        a.post({"type": "editing", "record": record, "on": True})
        b.post({"type": "editing", "record": record, "on": True})
        b.post({"type": "ask", "record": record})
        wait("Anna is asked", lambda: a.last("ask"), timeout=5, every=0.1)
        room = a.post({"type": "answer", "record": record, "to": b.conn, "yes": True, "slot": "ru"})
        for stream, client in ((a, 31), (b, 32)):
            stream.post({"type": "room.join", "room": room["room"], "key": room["key"], "client": client})
        wait("the room opens for both", lambda: a.last("room.open") and b.last("room.open"), timeout=5, every=0.1)
        opened = b.last("room.open")
    with step("Boris loses the connection for 10 s and types meanwhile; he catches up, nothing is lost"):
        b.response.close()
        anna_edit = _edit(anna, a.last("room.open")["update"], 31, len("Начало."), " Анна без Бориса.")
        a.post({"type": "room.change", "room": room["room"], "update": anna_edit["update"]})
        offline = _edit(boris, opened["update"], 32, 0, "Борис офлайн. ")
        time.sleep(10)
        b = Stream(tokens[boris.key])
        b.post({"type": "editing", "record": record, "on": True})
        _back(b, record, base, room["key"], opened, offline["state"], 32)
        wait("the room opens again for Boris", lambda: b.last("room.open"), timeout=5, every=0.1)
        # from 0: a document that came back
        wait("Anna has Boris's offline letters", lambda: (a.last("room.change") or {}).get("from") == 0,
             timeout=5, every=0.1)
        frozen = b.post({"type": "room.freeze", "room": room["room"]})
        merged = _edit(boris, b.last("room.open")["update"], 32, 0)
        check(merged["text"] == "Борис офлайн. Начало. Анна без Бориса.",
              "a letter was lost or doubled in the break", merged)
        check(frozen["version"] >= 2, "the room did not count both changes", frozen)
        world.report.append("- shared text: a break of 10 s caught up, both sides' letters kept")
    times, client = _times(), 32
    if "room" not in times:
        world.report.append("- shared text: the long break was skipped (no AMEMO_LIVE_TIMES room= on this stand)")
    else:
        with step("both gone longer than the room lives: Boris comes back with his whole text, then Anna with hers"):
            text = merged["text"]
            a.response.close()
            b.response.close()
            time.sleep(times["room"] + times.get("silence", 5) + 10)
            b = Stream(tokens[boris.key])
            gone = b.post({"type": "room.join", "room": room["room"], "key": room["key"], "client": 33},
                          ok=(404,))
            check(gone and gone.get("code") == "no_room", "the room outlived its time", gone)
            _back(b, record, base, room["key"], opened, merged["state"], 33)
            wait("a room again from Boris's text", lambda: b.last("room.open"), timeout=5, every=0.1)
            back = _edit(boris, b.last("room.open")["update"], 33, 0)
            check(back["text"] == text, "the text that came back is not whole", back)
            a, client = Stream(tokens[anna.key]), 33
            # an older copy: Boris's words are not in it
            _back(a, record, base, room["key"], opened, anna_edit["state"], 34)
            wait("the room opens for Anna", lambda: a.last("room.open"), timeout=5, every=0.1)
            hers = _edit(anna, a.last("room.open")["update"], 34, 0)
            check(hers["text"] == text, "an older copy that came back changed the text", hers)
            world.report.append("- shared text: after the room closed both came back, each letter once")
    with step("Boris's role is taken away while typing: his changes are refused, the room goes on for Anna"):
        current = b.last("room.open")
        admin = team.admin
        admin.request("PATCH", f"/api/v1/crystals/{admin.team_id}/team/members/{boris.uid}", {"role": "reader"},
                      ok=(200, 204))
        late = _edit(boris, current["update"], client, 0, "Поздно. ")

        def refused():
            answer = _call("POST", "/api/v1/live", tokens[boris.key],
                           {"conn": b.conn, "type": "room.change", "room": current["room"], "update": late["update"]},
                           ok=(204, 403, 404, 409))
            return answer is not None and answer.get("code") in ("forbidden", "no_stream", "not_in_room", "no_room")
        wait("the server refuses the reader's typing", refused, timeout=15, every=0.5)
        check(not server.sql(f"SELECT 1 FROM atom_revision WHERE atom_id = '{record}' AND "
                             "payload->'body'->>'ru' LIKE 'Поздно.%'").strip(),
              "a refused change reached a revision")
        world.report.append("- shared text: a role taken away ended the typing of that person")
