"""Versions 2, 9, 11 and 12: one record, my version and the cloud one, edited on both sides.

The own version comes from «Вести свою версию» on a cloud record (a pair from the first click).
2 — both sides edited: different places merge with one click, the result first; the same place is one choice;
    «Оставить мою» is one click; nothing preselected, nothing forced, both parents in the graph.
9 — retired on one side, alive on the other: one quiet line, «Отклонить и мою» only offered, the bulk leaves it.
11 — split or merged on one side: the pair stays with the parent, the parts do not follow; a cloud merge shows
    «есть новее» on the survivor and «выведена» on the other; never followed into another crystal.
12 — daily edits by someone, my answer is always «Оставить мою»: one strip in all, then only a dot.
"""
import json
import re

from live import HTTPError, check, log, step, unique
from versions import (body_lines, bulk, clicked, edit_note, graph, keep, merge, other, own, part, strip, summary, take,
                      write_note)
import versions


def three(label: str) -> list[str]:
    return [f"{label}: раз", f"{label}: два", f"{label}: три"]


def pair(w, a, b, label: str) -> tuple[str, str]:
    """A writes a cloud note; B gets it and starts an own version of it. → (cloud ref on B, own ref)."""
    cloud_a = write_note(a, label, three(label))
    a.exchange()
    b.exchange()
    cloud_b = cloud_a                                       # the server's id is free on B: the same id
    mine = own(b, cloud_b)
    check(mine != cloud_b, "«Вести свою версию» did not make an own record", mine)
    return cloud_a, mine


def split_text(payload: dict) -> str:
    """The text a split indexes (link_review.revision_text): every language slot of label, summary_plain, body and
    description in that order, a repeated piece read once, joined by blank lines."""
    pieces: list[str] = []
    for name in ("label", "summary_plain", "body", "description"):
        value = payload.get(name)
        for text in (value.values() if isinstance(value, dict) else [value] if isinstance(value, str) else []):
            if text and text not in pieces:
                pieces.append(text)
    return "\n\n".join(pieces)


def merged_record(m, survivor: str, retired: str) -> dict:
    """«Объединить записи» (POST /merges): the survivor stays, the other is superseded; conflicts — survivor's."""
    body = {"survivor": survivor, "retired": retired}
    try:
        return m.post("/api/v1/merges", body)
    except HTTPError as e:
        conflicts = (e.body or {}).get("conflicts") if isinstance(e.body, dict) else None
        if e.status != 409 or not conflicts:
            raise
        keys = conflicts if isinstance(conflicts, list) else list(conflicts)
        names = [c.get("field") if isinstance(c, dict) else c for c in keys]
        return m.post("/api/v1/merges", body | {"choices": {n: "survivor" for n in names}})


def scenario_2(world):
    def run(w):
        a, b = w.member("v2a", "Анна"), w.member("v2b", "Борис")
        x, y, z = (unique(t) for t in ("Журнал узла", "Расчёт стойки", "Заметка о кронштейне"))
        with step("2: Анна writes three cloud notes, Борис keeps his own version of each"):
            (xa, xm), (ya, ym), (za, zm) = pair(w, a, b, x), pair(w, a, b, y), pair(w, a, b, z)
        with step("2: different places: Анна the first line, Борис the third"):
            edit_note(a, xa, lines=[f"{x}: раз от Анны"] + three(x)[1:])
            edit_note(b, xm, lines=three(x)[:2] + [f"{x}: три от Бориса"])
            a.exchange()
            b.exchange()
            w.look(b)
            o = other(b, xm)
            check(o and o["state"] == "apart_clean", "different lines on both sides are not «изменили разные места»",
                  strip(b, xm))
            preview, done = merge(b, xm)
            check(preview["places"] == [], "different places were not joined by themselves", preview)
            got = body_lines(b, xm)
            check(got == [f"{x}: раз от Анны", f"{x}: два", f"{x}: три от Бориса"], "the merge lost a side", got)
            g = graph(b, xm)
            check(any(n["merge"] and len(n["parents"]) == 2 for n in g["nodes"]), "the graph has no merge with two "
                  "parents", g["nodes"][:4])
            check((other(b, xm) or {}).get("state") in ("mine_newer", "same"), "after the merge the strip still asks",
                  strip(b, xm))
        with step("2: the same place: both changed the second line; one choice, nothing preselected"):
            edit_note(a, ya, lines=[three(y)[0], f"{y}: два от Анны", three(y)[2]])
            edit_note(b, ym, lines=[three(y)[0], f"{y}: два от Бориса", three(y)[2]])
            a.exchange()
            b.exchange()
            w.look(b)
            o = other(b, ym)
            check(o and o["state"] == "apart_same" and o["places"] == 1, "one line changed by both is not one place",
                  strip(b, ym))
            # the merge names the text the preview showed (result.digest): without it — version_moved;
            # with it and no choice for the open place — choice_missing; nothing is written either way
            shown = versions.merge_preview(b, ym)
            asked = {"with": o["head"], "heads": shown["heads"], "choices": []}
            for body, status, code in ((asked, 409, "version_moved"),
                                       (asked | {"digest": shown["result"]["digest"]}, 400, "choice_missing")):
                try:
                    b.post(f"/api/v1/records/{ym}/versions/merge", body)
                    check(False, "a merge without a choice for the open place was written", body)
                except HTTPError as e:
                    check(e.status == status and e.code == code, f"a merge without a choice is not refused as {code}",
                          e.body)
            check(body_lines(b, ym) == [three(y)[0], f"{y}: два от Бориса", three(y)[2]],
                  "a refused merge changed my text", body_lines(b, ym))
            preview, _ = merge(b, ym, choose=lambda place: "both")
            got = body_lines(b, ym)
            check(f"{y}: два от Анны" in got and f"{y}: два от Бориса" in got, "«оба» did not keep both lines", got)
        with step("2: «Оставить мою» is one click and changes nothing of mine"):
            edit_note(a, za, lines=[f"{z}: новое от Анны"])
            a.exchange()
            b.exchange()
            w.look(b)
            before = body_lines(b, zm)
            keep(b, zm)
            check(body_lines(b, zm) == before, "«Оставить мою» changed my text")
            check((other(b, zm) or {}).get("kept"), "after «Оставить мою» the strip is still shown", strip(b, zm))
    part(world, "2", "both sides edited the same record",
         {"v2b": {"asked": 3, "review": 0}, "v2a": {"asked": 0, "review": 0}}, run)


def scenario_9_11(world):
    def run(w):
        a, b = w.member("v9a", "Алла"), w.member("v9b", "Богдан")
        names = [unique(t) for t in ("Узел A", "Узел B", "Узел C", "Узел D", "Узел E")]
        pairs = [pair(w, a, b, n) for n in names]
        (aa, am), (ba, bm), (ca, cm), (da, dm), (ea, em) = pairs
        with step("9/11: on the server Алла merges B into A: own A sees newer, own B sees «выведена»"):
            # Богдан's B differs from the cloud B: with equal texts the state is SAME, which comes before CLOUD
            # RETIRED in the state machine of the check (3 before 4)
            edit_note(b, bm, lines=three(names[1]) + [f"{names[1]}: дома"])
            merged_record(a, aa, ba)
            a.exchange()
            b.exchange()
            w.look(b)
            ob = other(b, bm)
            log("the merged-away record on the server: " + world.server.sql(
                "SELECT a.status, (SELECT count(*) FROM link l WHERE l.src_atom = a.id OR l.dst_atom = a.id) FROM atom a WHERE a.id = "
                f"'{ba.removeprefix('atm:')}'").strip() + "; at Богдан's: " + b.sql(
                f"SELECT status FROM atom WHERE id = '{ba.removeprefix('atm:')}'").strip())
            w.expect(ob and ob["state"] == "retired", "a cloud record merged away is not one quiet line «выведена»",
                     strip(b, bm))
            check(not strip(b, bm).get("can", {}).get("update"), "«Обновить» is offered for a retired cloud version")
            check(b.record(bm)["status"] not in ("rejected", "superseded", "deprecated"), "my record was retired "
                  "with the cloud one")
            oa = other(b, am)
            check(oa and oa["state"] in ("newer", "apart_clean"), "the survivor of a cloud merge is not newer", oa)
        with step("9: my own C is merged into my own D at home: nothing on C, the bulk leaves it"):
            merged_record(b, dm, cm)
            clicked(b, dm, cm)
            edit_note(a, ca, lines=[f"{names[2]}: облако правит"])
            a.exchange()
            b.exchange()
            w.look(b)
            oc = other(b, cm)
            check(not oc or oc["state"] in ("own_retired",), "my retired record still has a strip", strip(b, cm))
            run_ = bulk(b, "update")
            check(body_lines(b, cm)[0] != f"{names[2]}: облако правит", "the bulk «Обновить» revived my retired "
                  "record", run_)
        with step("11: my E is split into parts: the pair stays with the parent, the parts do not follow"):
            view = b.record(em)
            # the person marks two lines of the text as parts (the split dialog sends their spans in the full text
            # of the revision: label, summary, body and description, a repeated piece once, blank lines between)
            full = split_text(view["payload"])
            spans = [(full.index(line), full.index(line) + len(line)) for line in three(names[4])[:2]]
            preview = b.post(f"/api/v1/records/{em}/split/preview", {
                "revision": view["revision"], "parts": [{"start": s0, "end": s1} for s0, s1 in spans]})
            log(f"split preview: {str(preview)[:300]}")
            parts = [{"start": p["start"], "end": p["end"]} for p in preview["parts"]]
            done = b.post(f"/api/v1/records/{em}/split", {"parts": parts, "revision": view["revision"]})
            clicked(b, em, *re.findall(r"atm:[0-9a-f-]{36}", json.dumps(done)))
            edit_note(a, ea, lines=[f"{names[4]}: облако правит раз"] + three(names[4])[1:])
            a.exchange()
            b.exchange()
            w.look(b)
            oe = other(b, em)
            check(oe and oe.get("parts", 0) >= 1, "the strip of a split record does not say it has parts",
                  strip(b, em))
            take(b, em)
            check(body_lines(b, em)[0].endswith("облако правит раз"), "«Обновить» did not update the parent")
        log(f"summary after 9/11: {summary(b)}")
    part(world, "9+11", "retired, split or merged on one side",
         {"v9b": {"asked": 2, "review": 0}, "v9a": {"asked": 0, "review": 0}}, run)


def scenario_12(world):
    def run(w):
        a, b = w.member("v12a", "Ася"), w.member("v12b", "Богдана")
        label = unique("Дневник объекта")
        cloud, mine = pair(w, a, b, label)
        for day in range(1, 6):
            with step(f"12: day {day}: Ася edits the cloud text, Богдана looks"):
                edit_note(a, cloud, lines=three(label) + [f"день {day}"])
                a.exchange()
                b.exchange()
                w.look(b)
                s = strip(b, mine)
                if day == 1:
                    check((s.get("other") or {}).get("state") == "newer", "day 1: no strip «есть новее»", s)
                    keep(b, mine)
                else:
                    check((s.get("other") or {}).get("kept") and s.get("dot"), f"day {day}: after «Оставить мою» "
                          "there is more than a dot", s)
        rows = b.sql(f"SELECT answer, count(*) FROM version_answer WHERE pair IN (SELECT id FROM version_pair "
                     f"WHERE mine = '{mine.removeprefix('atm:')}') GROUP BY 1 ORDER BY 1").strip()
        keeps = [r for r in rows.splitlines() if r.startswith("keep|")]
        check(keeps == ["keep|1"], "more than one answer «Оставить мою» was stored for five days", rows)
        check(body_lines(b, mine) == three(label), "my text changed while I kept mine")
    part(world, "12", "daily edits by someone, my answer is always «Оставить мою»",
         {"v12b": {"asked": 1, "review": 0}, "v12a": {"asked": 0, "review": 0}}, run)


def run(world):
    scenario_2(world)
    scenario_9_11(world)
    scenario_12(world)
