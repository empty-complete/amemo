"""5000 own records imported as a bundle, then connected: the time of the first exchange, of the summary and of one
bulk update; nothing parked, nothing own changed, one record each (CLOUD_SCALE records, default 5000)."""
import os
import time

from live import check, log, step, unique
from versions import bulk, count_in, edit_note, find, part, summary
import versions


def scenario_scale(world):
    n = int(os.environ.get("CLOUD_SCALE", "5000"))

    def run(w):
        d = w.member("p1d", "Даниил", role=None)
        a = w.member("p1a", "Аркадий")
        tag = unique("масштаб").replace(" ", "-")
        with step(f"scale: Даниил writes {n} own notes"):
            refs = []
            for start in range(0, n, 200):
                batch = [{"target": "atom", "payload": {"kind": "note", "label": {"ru": f"{tag} запись {i}"},
                                                        "summary_plain": {"ru": f"запись {i}"},
                                                        "body": {"ru": f"{tag}: текст записи {i}"}, "basis": "author",
                                                        "tags": [tag]}} for i in range(start, min(n, start + 200))]
                refs += d.write_many(batch, [], d.personal)
            w.before[d.key] = d.own_rows()
            versions.CLICKS[d.key] = versions.Clicks()
        timings = {}
        with step("scale: the operator imports them into the server"):
            t0 = time.monotonic()
            versions.bundle_to_server(world, d, refs, "p1d")
            timings["export and import"] = time.monotonic() - t0
            a.exchange()
            for i in range(20):                                   # 20 newer in the cloud
                edit_note(a, find(a, f"{tag} запись {i}"), lines=[f"{tag}: облако правит {i}"])
            a.exchange()
        with step("scale: Даниил connects: the first exchange"):
            t0 = time.monotonic()
            d.connect(world.server.invite(role="member", author=d.uid))    # the author of the imported records
            d.idle(timeout=900)
            timings["first exchange"] = time.monotonic() - t0
            remote = d.remote()
            check(remote.get("state") in ("in_sync", "ok", "idle", None) and not remote.get("parked"),
                  "the first exchange of 5000 records did not end in sync", remote)
        with step("scale: the summary"):
            t0 = time.monotonic()
            s = summary(d)
            timings["summary"] = time.monotonic() - t0
            log(f"summary: {s}")
            check(s["shared"] == n and s["counts"]["newer"] == 20 and s["counts"]["same"] == n - 20,
                  "the summary of 5000 imported records is not 4980 the same and 20 newer", s)
            w.look(d)
        with step("scale: one bulk «Обновить»"):
            t0 = time.monotonic()
            done = bulk(d, "update")
            timings["bulk update of 20"] = time.monotonic() - t0
            check(done["summary"]["counts"]["newer"] == 0, "the bulk update left newer records", done)
            check(count_in(d, f"{tag} запись 7", "search") == 1, "a record is shown twice after connecting")
        world.notes.setdefault("timings", []).append(
            f"\n### {n} records\n\n| step | seconds |\n|---|---|\n"
            + "\n".join(f"| {k} | {v:.1f} |" for k, v in timings.items()))
    part(world, "scale", f"{n} own records imported, then connected",
         {"p1d": {"asked": 1, "review": 0}, "p1a": {"asked": 0, "review": 0}}, run)


def run(world):
    scenario_scale(world)
