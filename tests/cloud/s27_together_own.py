"""One text for two people through each person's own amemo (read-2 live-2): every message of the shared editor goes
from a tab to its own amemo and through its relay to the server, as the app does. Without the relay's answer the
one who says yes never had {room, key} and the one who saves never had the frozen version. s23 and s26 talk to the
server directly; this one never does.
"""
import json
from pathlib import Path

from live import check, sh, step, wait
from s15_who_edits import Tab, _local
from s23_room import SHORT

HELP = Path(__file__).with_name("yhelp.py")


def _edit(member, state: str, client: int, at: int, insert: str = "", take=()):
    out = sh(member.venv / "bin" / "python", str(HELP), input=json.dumps(
        {"state": state, "client": client, "at": at, "insert": insert, "remove": 0, "take": list(take)}))
    return json.loads(out.stdout)


def _last(tab: Tab, kind: str):
    return next((b for _, e, b in reversed(tab.events) if e == kind), None)


def run(world):
    team = world.team("Анна", "Борис")
    anna, boris = team.members
    with step("a record of the cloud crystal on both computers; both edit it in a tab of the own amemo"):
        anna.write("Вместе через своё", crystal=anna.team_id, kind="note", body={"ru": "Начало."}, **SHORT)
        anna.exchange()
        boris.exchange()
        ra, rb = _local(anna, anna.team_id, "Вместе через своё"), _local(boris, boris.team_id, "Вместе через своё")
        base_a = anna.record(f"atm:{ra}")["revision_id"]
        ta, tb = Tab(anna, anna.team_id), Tab(boris, boris.team_id)
        wait("both tabs have their id", lambda: ta.tab and tb.tab, timeout=10, every=0.1)
        wait("both own amemos hold the channel", lambda: (_last(ta, "hello") or {}).get("live")
             and (_last(tb, "hello") or {}).get("live"), timeout=15, every=0.2)

        def say(member, tab, body, ok=(200, 204)):
            return member.request("POST", "/api/v1/live", {"crystal": member.team_id, "tab": tab.tab, **body}, ok=ok)
        say(anna, ta, {"type": "editing", "record": f"atm:{ra}", "on": True})
        say(boris, tb, {"type": "editing", "record": f"atm:{rb}", "on": True})
    with step("Boris asks; Anna says yes in her tab and gets {room, key} back through her own amemo"):
        wait("Boris sees Anna edit", lambda: tb.editing(rb), timeout=10, every=0.2)
        say(boris, tb, {"type": "ask", "record": f"atm:{rb}"})
        wait("Anna's tab is asked", lambda: _last(ta, "ask"), timeout=5, every=0.1)
        share = {"base": base_a, "payload": {"kind": "note", **SHORT, "label": {"ru": "Вместе через своё"},
                                             "body": {"ru": "Начало."}}, "slot": "ru", "client": 41}
        room = say(anna, ta, {"type": "answer", "record": f"atm:{ra}", "to": _last(ta, "ask")["conn"], "yes": True,
                              "share": share})
        check(isinstance(room, dict) and room.get("room") and room.get("key"),
              "the own amemo lost the answer of the server", room)
        wait("Boris's tab has the answer", lambda: _last(tb, "answer"), timeout=5, every=0.1)
        check(_last(tb, "answer").get("key") == room["key"], "the asker got another key", _last(tb, "answer"))
        say(boris, tb, {"type": "room.join", "room": room["room"], "key": room["key"], "client": 42})
        wait("the room opens in Boris's tab", lambda: _last(tb, "room.open"), timeout=5, every=0.1)
        refused = say(boris, tb, {"type": "room.join", "room": room["room"], "key": "wrong", "client": 42},
                      ok=(403,))
        check((refused or {}).get("code") == "bad_key", "a refusal of the server lost its code", refused)
    with step("a reference to a personal record never goes into the shared text; a [[link]] goes by its name"):
        mine = anna.write("Личная заметка Анны", crystal=anna.personal, kind="note", **SHORT)
        say(anna, ta, {"type": "room.at", "room": room["room"], "hold": ["about"]})
        refused = say(anna, ta, {"type": "room.set", "room": room["room"], "key": "about", "value": [mine]},
                      ok=(422,))
        check((refused or {}).get("code") == "personal_reference", "a private id went into the shared text", refused)
        check(mine.split(":")[1] not in world.server.sql("SELECT string_agg(payload::text, '') FROM atom_revision"),
              "the server holds the id of a personal record")
        say(anna, ta, {"type": "room.at", "room": room["room"], "hold": []})
        anna.write("Парус", crystal=anna.team_id, kind="note", **SHORT)
        anna.exchange()
        boris.exchange()
        sail = _local(boris, boris.team_id, "Парус")
    with step("both type; Boris saves through his own amemo: the frozen version comes back, the revision names Anna"):
        start = _last(tb, "room.open")["update"]
        # a revision names only those whose letters are in it: Anna types too
        hers = _edit(anna, start, 41, 0, "Северное. ")
        say(anna, ta, {"type": "room.change", "room": room["room"], "update": hers["update"]})
        wait("Boris's tab has Anna's letters", lambda: (_last(tb, "room.change") or {}).get("update")
             == hers["update"], timeout=5, every=0.1)
        his = _edit(boris, start, 42, len(hers["text"]), " Вместе. [[Парус]]", take=[hers["update"]])
        say(boris, tb, {"type": "room.change", "room": room["room"], "update": his["update"]})
        wait("Anna's tab has Boris's letters", lambda: (_last(ta, "room.change") or {}).get("update")
             == his["update"], timeout=5, every=0.1)
        frozen = say(boris, tb, {"type": "room.freeze", "room": room["room"]})
        check(isinstance(frozen, dict) and isinstance(frozen.get("version"), int),
              "the own amemo lost the frozen version", frozen)
        payload = {**share["payload"], "body": {"ru": his["text"]}}
        boris.request("POST", "/api/v1/submit", {"proposals": [{
            "target": "atom", "record_id": rb, "payload": payload,
            "together": {"room": room["room"], "version": frozen["version"]}}],
            # the page sends the [[links]] of the text resolved by name on this computer, as a plain save does
            "links": [{"src": f"atm:{rb}", "dst": f"atm:{sail}", "rel": "see_also"}]})
        boris.exchange()
        # from the table: the view atom_current was made before together (0065) and has no such column
        together = world.server.sql("SELECT together->'with'->0->>'name' FROM atom_revision WHERE "
                                    "payload->'label'->>'ru' = 'Вместе через своё' ORDER BY n DESC LIMIT 1")
        check(together.strip() == "Анна", "the revision written through the own amemo does not name Anna", together)
        linked = world.server.sql(
            "SELECT count(*) FROM link l JOIN atom_current s ON s.atom_id = l.src_atom "
            "JOIN atom_current d ON d.atom_id = l.dst_atom WHERE s.payload->'label'->>'ru' = 'Вместе через своё' "
            "AND d.payload->'label'->>'ru' = 'Парус'")
        check(linked.strip() == "1", "the [[link]] of the shared text is not a link on the server", linked)
        world.report.append("- shared text through the own amemo: yes, typing and saving went through the relay")
    ta.close(), tb.close()
