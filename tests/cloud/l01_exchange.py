"""The load of the exchange on a server of 1 GB: three members, 2 000 records once without delay, then 200 records each
at 100 and at 300 ms there and back; light readers page through the log of changes at 300 ms. Times and the memory of
the containers go into the job summary (CLOUD_LOAD_MANY, CLOUD_LOAD_FEW, CLOUD_LOAD_READERS: 2000, 200, 5)."""
import json
import os
import re
import threading
import time

from delay import Delay
from live import DOMAIN, Light, check, log, step, unique


def _write(member, tag: str, who: str, n: int) -> list[str]:
    refs = []
    for start in range(0, n, 200):
        batch = [{"target": "atom", "payload": {"kind": "note", "label": {"ru": f"{tag} {who} {i}"},
                                                "summary_plain": {"ru": f"запись {i}"},
                                                "body": {"ru": f"{tag}: {who}, текст записи {i}"},
                                                "basis": "author", "tags": [tag]}}
                 for i in range(start, min(n, start + 200))]
        refs += member.write_many(batch, [], member.team_id)
    return refs


def _count(member, tag: str, who: str) -> int:
    return int(member.sql(f"SELECT count(DISTINCT a.id) FROM atom a JOIN atom_revision r ON r.atom_id = a.id "
                          f"WHERE a.crystal = '{member.team_id}' AND r.payload->'label'->>'ru' LIKE "
                          f"'{tag} {who} %'").strip() or 0)


def _read_all(reader: Light, tag: str, found: dict, errors: list) -> None:
    """One light reader: every page of /api/v1/sync/changes from the start; the labels of the tag it saw."""
    try:
        after, mark, seen = 0, None, set()
        while True:
            q = f"/api/v1/sync/changes?after={after}&limit=500" + (f"&mark={mark}" if mark else "")
            page = reader.call("GET", q)
            seen |= set(re.findall(re.escape(tag) + r" [a-z0-9]+ \d+", json.dumps(page["documents"],
                                                                                 ensure_ascii=False)))
            after, mark = page["next"], page["mark"]
            if not page["more"]:
                break
        found[reader.name] = seen
    except Exception as e:                                          # noqa: BLE001 — named in the check below
        errors.append(f"{reader.name}: {type(e).__name__}: {e}")


def run(world):
    many = int(os.environ.get("CLOUD_LOAD_MANY", "2000"))
    few = int(os.environ.get("CLOUD_LOAD_FEW", "200"))
    readers = int(os.environ.get("CLOUD_LOAD_READERS", "5"))
    tag = unique("нагрузка").replace(" ", "-")
    server = world.server
    timings: list[tuple[str, float]] = []

    def timed(what: str, action):
        t0 = time.monotonic()
        out = action()
        timings.append((what, time.monotonic() - t0))
        return out

    with step("three members connect: without delay, at 100 ms and at 300 ms"):
        fast = world.member("l1fast", "Фаина")
        d100 = world.member("l1d100", "Демид", delay=100)
        d300 = world.member("l1d300", "Таисия", delay=300)
        for m in (fast, d100, d300):
            timed(f"{m.name}: connect and the first exchange", lambda m=m: m.connect(server.invite(role="member")))
            check(m.remote().get("state") == "in_sync", f"{m.name} is not in sync after connecting", m.remote())
    with step(f"{many} records once, without delay; the others receive them through their delay"):
        timed(f"{fast.name}: writes {many}", lambda: _write(fast, tag, "a", many))
        fast.idle()                            # a part may have left by itself while the rest was written
        timed(f"{fast.name}: sends {many} ({fast.remote()['unsent']} still here)", fast.exchange)
        check(fast.remote()["unsent"] == 0, f"{many} records stay unsent", fast.remote())
        for m in (d100, d300):
            timed(f"{m.name}: receives {many}", m.exchange)
            check(_count(m, tag, "a") == many, f"{m.name} did not receive all {many} records",
                  _count(m, tag, "a"))
    for m, who in ((d100, "b"), (d300, "c")):
        with step(f"{few} records at the delay of {m.name}; the others receive them"):
            timed(f"{m.name}: writes {few}", lambda m=m, who=who: _write(m, tag, who, few))
            timed(f"{m.name}: sends {few}", m.exchange)
            check(m.remote()["unsent"] == 0, f"{few} records of {m.name} stay unsent", m.remote())
            for other in (fast, d100, d300):
                if other is not m:
                    timed(f"{other.name}: receives {few} of {m.name}", other.exchange)
                    check(_count(other, tag, who) == few, f"{other.name} did not receive the {few} records of "
                          f"{m.name}", _count(other, tag, who))
    with step(f"{readers} light readers page through the log of changes at 300 ms, all at once"):
        proxy = Delay(300, allowed={DOMAIN})
        try:
            light = [Light(f"Читатель {i}", ca=server.ca, proxy=("127.0.0.1", proxy.port)) for i in range(readers)]
            for r in light:
                r.join(server.invite(role="reader"))
            found: dict[str, set] = {}
            errors: list[str] = []
            threads = [threading.Thread(target=_read_all, args=(r, tag, found, errors)) for r in light]
            t0 = time.monotonic()
            for t in threads:
                t.start()
            for t in threads:
                t.join(600)
            timings.append((f"{readers} light readers read the whole log", time.monotonic() - t0))
            check(not errors, "a light reader failed", errors)
            want = many + 2 * few
            short = {name: len(seen) for name, seen in found.items() if len(seen) != want}
            check(len(found) == readers and not short, f"a light reader did not see all {want} records", short)
            calls = [t for r in light for t in r.times]
            log(f"light readers: {len(calls)} requests, the slowest {max(calls):.2f} s")
            for r in light:
                r.close()
        finally:
            proxy.close()
    server.peak()
    world.report.append(f"\n### Load of the exchange: {many} once, {few} at 100 and 300 ms\n\n| step | seconds |"
                        "\n|---|---|\n" + "\n".join(f"| {k} | {v:.1f} |" for k, v in timings))
