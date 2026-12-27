"""Versions 1 and 10: own records that also came to the server by another way, then connected.

1 — own records imported as a bundle, then connected: one record each in lists, search and the map; one summary;
    «Обновить» for the ones I did not change, undone and done again; «Объединить» for tags; nothing own changes
    without a click. (The check: «Asked: 1 summary, 2 clicks; 4 records keep a strip and never force an answer».)
10 — one Obsidian folder moved at home and on the server, ids differ: one line «Точно такие же, но записаны
    отдельно», one click for all, undo; «это разные» holds after reconnecting. (The check: «Asked: 0 or 1».)
"""
import shutil

from live import WORK, check, log, step, unique
from versions import (body_lines, bulk, edit_note, find, keep, listed, merge, other, pair_of, part, strip,
                      summary, undo, write_note)
import versions


def lines_of(label: str) -> list[str]:
    return [f"{label}: первая строка", f"{label}: вторая строка", f"{label}: третья строка"]


def scenario_1(world):
    def run(w):
        d = w.member("v1d", "Дина", role=None)
        a = w.member("v1a", "Артём")
        n = 24
        labels = [unique(f"Своя запись {i}") for i in range(n)]
        with step("1: Дина writes 24 own notes and the operator imports them into the server"):
            refs = [write_note(d, label, lines_of(label), crystal=d.personal, tags=["фасад"]) for label in labels]
            versions.bundle_to_server(world, d, refs, "v1d")
            a.exchange()
        with step("1: on the server Артём edits 4 of them, 2 that Дина edits too, and tags 2"):
            for i in range(4):                                   # новее в кристалле
                ref = find(a, labels[i])
                edit_note(a, ref, lines=[f"{labels[i]}: облако правит первую"] + lines_of(labels[i])[1:])
            for i in (4, 5):                                     # обе стороны
                ref = find(a, labels[i])
                edit_note(a, ref, lines=[f"{labels[i]}: облако правит первую"] + lines_of(labels[i])[1:])
            for i in (6, 7):                                     # только теги
                edit_note(a, find(a, labels[i]), tags=["фасад", "облако"])
            a.exchange()
        with step("1: Дина edits her own 4 (third line), 5 (first line) and 8 (second line) before connecting"):
            edit_note(d, refs[4], lines=lines_of(labels[4])[:2] + [f"{labels[4]}: дома правит третью"])
            edit_note(d, refs[5], lines=[f"{labels[5]}: дома правит первую"] + lines_of(labels[5])[1:])
            edit_note(d, refs[8], lines=[lines_of(labels[8])[0], f"{labels[8]}: дома правит вторую",
                                         lines_of(labels[8])[2]])
            w.before[d.key] = d.own_rows()                       # what Дина wrote herself is hers; from here no click
            versions.CLICKS[d.key] = versions.Clicks()
        with step("1: Дина connects as the author of these records: the pairs are found, one summary"):
            d.connect(world.server.invite(role="member", author=d.uid))
            d.exchange()
            w.look(d)
            s = summary(d)
            log(f"summary: {s}")
            c = s["counts"]
            check(s["shared"] == n, "the summary does not say all 24 records were already here", s)
            # the check: «Tag changed in the cloud, own untouched: one summary line «только теги»»
            w.expect(c["newer"] == 4 and c["sets_only"] == 2 and c["mine_newer"] == 1 and c["look"] == 2
                     and c["same"] == n - 9, "the summary rows are not what the two sides did "
                     "(4 newer, 2 tags only, 1 mine newer, 2 to look at)", c)
            check(c["newer"] + c["sets_only"] == 6 and c["mine_newer"] == 1 and c["look"] == 2
                  and c["same"] == n - 9, "the summary lost or doubled a record", c)
            check(not s["later"], "the summary does not open by itself", s)
        with step("1: one record each in lists, search and the map; own records unchanged"):
            for label in (labels[0], labels[4], labels[10]):
                for where in ("list", "search", "map"):
                    seen = versions.count_in(d, label, where)
                    check(seen <= 1 and (where == "map" or seen == 1),
                          f"the record «{label}» is shown {seen} times in the {where}", where)
            for i in (0, 10):
                check(body_lines(d, refs[i]) == lines_of(labels[i]), "an own record changed by connecting", i)
            for i in range(9):
                check(pair_of(d, refs[i]), f"own record {i} has no pair with its cloud version", refs[i])
        with step("1: «Обновить» in the summary takes the 4 newer texts; undo brings mine back; again"):
            shown = summary(d)["counts"]["newer"]               # «Обновить» acts on the number shown
            done = bulk(d, "update")
            check(done["summary"]["counts"]["newer"] == 0, "after «Обновить» records are still newer", done)
            for i in range(4):
                check(body_lines(d, refs[i])[0].endswith("облако правит первую"),
                      "«Обновить» did not take the cloud text", i)
            status = d.record(refs[0])["status"]
            check(status != "verified", "«Обновить» made an unread text verified", status)
            check(d.get("/api/v1/review/items", state="queued", limit=500) == [] or
                  not any(i.get("record") in refs for i in d.get("/api/v1/review/items", state="queued", limit=500)),
                  "«Обновить» made review items")
            back = undo(d, refs[:4], changeset=done["changeset_id"])
            check(back["undone"] == shown, f"undo of «Обновить» did not take back all {shown} it updated", back)
            for i in range(4):
                check(body_lines(d, refs[i]) == lines_of(labels[i]), "undo did not bring my text back", i)
            check(summary(d)["counts"]["newer"] == shown, "after undo the updated records are not newer again",
                  summary(d))
            bulk(d, "update")
        with step("1: «Объединить» in the summary for the two that differ only in tags"):
            bulk(d, "merge_sets")
            for i in (6, 7):
                check("облако" in (d.record(refs[i])["payload"].get("tags") or []),
                      "«Объединить» did not take the tag added on the server", i)
        with step("1: the two changed on both sides: a strip each, merged and kept, one click"):
            o4 = other(d, refs[4])
            check(o4 and o4["state"] == "apart_clean", "different lines changed on both sides are not «разные места»",
                  strip(d, refs[4]))
            preview, _ = merge(d, refs[4])
            check(preview["places"] == [], "different lines need a choice", preview["places"])
            got = body_lines(d, refs[4])
            check(got[0].endswith("облако правит первую") and got[2].endswith("дома правит третью"),
                  "the merge lost a side", got)
            o5 = other(d, refs[5])
            check(o5 and o5["state"] == "apart_same" and o5["places"] == 1, "the same line on both sides is not one "
                  "place", strip(d, refs[5]))
            keep(d, refs[5])
            check(body_lines(d, refs[5])[0].endswith("дома правит первую"), "«Оставить мою» changed my text")
            w.look(d)
            check((other(d, refs[5]) or {}).get("kept"), "after «Оставить мою» the strip is still shown")
        world.notes["v1"] = {"d": d, "a": a, "refs": refs, "labels": labels}
    part(world, "1", "own records imported as a bundle, then connected",
         {"v1d": {"summary": 1, "asked": 3, "review": 0}, "v1a": {"asked": 0, "review": 0}}, run)


def vault(folder, notes: dict[str, str]) -> None:
    shutil.rmtree(folder, ignore_errors=True)
    (folder / ".obsidian").mkdir(parents=True)
    for name, body in notes.items():
        (folder / f"{name}.md").write_text(body, encoding="utf-8")


def scenario_10(world):
    def run(w):
        e = w.member("v10e", "Ева", role=None)
        tag = unique("папка")
        # the title of a note is its first heading (notes_md.parse): the same as the file name, so it is found by it
        notes = {f"Заметка {i} {tag}": f"# Заметка {i} {tag}\n\nТекст заметки {i} из папки {tag}.\n" for i in range(6)}
        with step("10: one Obsidian folder moved at home and on the server"):
            folder = WORK / "vault-v10" / "Хранилище"
            vault(folder, notes)
            e.cli("migrate", "obsidian", str(folder), "--name", "Obsidian дома")
            w.before[e.key] = e.own_rows()
            e.connect(world.server.invite(role="member"))
            world.server.run("cp", str(folder), "amemo:/var/lib/amemo/state/vault-v10")
            world.server.amemo("migrate", "obsidian", "/var/lib/amemo/state/vault-v10", "--into", e.team_id)
        with step("10: Ева's exchange: one line «Точно такие же, но записаны отдельно»"):
            e.exchange()
            w.look(e)
            s = summary(e)
            check(s["counts"]["equal"] == len(notes), "the summary does not offer the same notes as one line", s)
            for title in list(notes)[:2]:
                for where in ("search", "list"):
                    log(f"before pairing: «{title}» in {where}: {versions.count_in(e, title, where)}")
        with step("10: «Считать одной записью»: one click for all; undo; again"):
            done = bulk(e, "pair_equal")
            check(done["summary"]["counts"]["equal"] == 0, "after «Считать одной записью» records are still apart",
                  done)
            for title in list(notes)[:2]:
                for where in ("list", "search"):
                    got = versions.count_in(e, title, where)
                    w.expect(got == 1, f"«{title}» is {got} records in the {where} after «Считать одной записью»")
            back = undo(e, pairing=done.get("pairing"))
            check(back["undone"] == len(notes), "undo of pairing did not undo all", back)
            check(summary(e)["counts"]["equal"] == len(notes), "after undo the notes are not offered again")
            bulk(e, "pair_equal")
        with step("10: «это разные» holds after reconnecting"):
            title = list(notes)[0]
            mine = versions.find_own(e, title)
            versions.different(e, mine)
            e.request("DELETE", f"/api/v1/crystals/{e.team_id}/remote")
            e.connect(world.server.invite(member=e.uid))
            e.exchange()
            check(not other(e, mine), "«это разные» did not hold after reconnecting", strip(e, mine))
            check(listed(e, "equal") == [] or mine not in listed(e, "equal"), "a pair marked different is offered "
                  "again")
    part(world, "10", "one Obsidian folder moved twice, ids differ", {"*": {"asked": 1, "review": 0}},
         run)


def run(world):
    scenario_1(world)
    scenario_10(world)
