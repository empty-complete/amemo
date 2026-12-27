"""Version 7: a tag renamed on many records on one side.

Renamed at home, the cloud unchanged: «своя идёт дальше» for all, asked 0. The cloud also edited some of them: each is
a strip of its own (texts changed on both sides are opened one by one) and merges with one click after replaying the
rename, no place to choose. A tag added in the cloud, mine untouched: one summary line
«разные только теги» and one click. (Asked: 1 summary and 5 strips; nothing lost.)
"""
from live import check, step, unique
from versions import bulk, clicked, edit_note, find, listed, merge, merge_preview, other, part, strip, summary, write_note
import versions


def scenario_7(world):
    def run(w):
        t = w.member("v7t", "Тимур", role=None)
        a = w.member("v7a", "Агата")
        old, new, extra = unique("стекло").replace(" ", "-"), unique("остекление").replace(" ", "-"), "алюминий"
        labels = [unique(f"Витраж {i}") for i in range(30)]
        sets = [unique(f"Профиль {i}") for i in range(10)]
        with step("7: Тимур's 40 notes come to the server by a bundle, then he connects"):
            refs = [write_note(t, x, [f"{x}: про #{old}", "вторая строка"], crystal=t.personal, tags=[old])
                    for x in labels]
            refs += [write_note(t, x, [f"{x}: профиль"], crystal=t.personal, tags=["профиль"]) for x in sets]
            versions.bundle_to_server(world, t, refs, "v7t")
            t.connect(world.server.invite(role="member", author=t.uid))
            t.exchange()
            check(summary(t)["counts"]["same"] == 40, "the imported notes are not all «одинаковые»", summary(t))
            bulk(t, "later")
        with step("7: Тимур renames the tag at home: «своя идёт дальше» for all 30, nothing asked"):
            done = t.post("/api/v1/tags/rename", {"from": old, "to": new})
            clicked(t, *refs[:30])
            check(done["changed"] == 30, "the rename did not change the 30 own notes", done)
            t.exchange()
            w.look(t)
            states = {(other(t, r) or {}).get("state") for r in refs[:30]}
            check(states == {"mine_newer"}, "after renaming a tag at home the notes are not «своя идёт дальше»", states)
        with step("7: Агата edits 5 of them in the cloud: they merge after replaying the rename, no place"):
            a.exchange()
            for x in labels[:5]:
                edit_note(a, find(a, x), lines=[f"{x}: про #{old}", "вторая строка от Агаты"])
            a.exchange()
            t.exchange()
            w.look(t)
            # texts changed on both sides are opened one by one, also when one side is only a rename (the
            # coordinator's decision of 2026-12-25): each shows the rename replayed, no place, one click
            for r in refs[:5]:
                preview = merge_preview(t, r)
                check(preview["places"] == [], "a renamed tag made the text of a cloud edit a place to choose",
                      preview["places"])
                merge(t, r)
                got = t.record(r)["payload"]
                check(new in (got.get("tags") or []) and "вторая строка от Агаты" in got["body"]["ru"]
                      and f"#{new}" in got["body"]["ru"], "the merge lost the rename or the cloud edit", got)
        with step("7: Агата adds a tag to the 10 «Профиль» notes: one summary line «только теги», one click"):
            for x in sets:
                edit_note(a, find(a, x), tags=["профиль", extra])
            a.exchange()
            t.exchange()
            w.look(t)
            c = summary(t)["counts"]
            check(c["sets_only"] == 10 and c["newer"] == 0 and len(listed(t, "sets_only")) == 10,
                  "the tag-only differences are not one summary row «Разные только теги»", c)
            bulk(t, "merge_sets")
            check(all(extra in (t.record(r)["payload"].get("tags") or []) for r in refs[30:]),
                  "«Объединить» did not take the tag", strip(t, refs[30]))
    part(world, "7", "a tag renamed on many records on one side", {"v7t": {"summary": 1, "strip": 5, "asked": 6, "review": 0},
                                                                    "v7a": {"asked": 0, "review": 0}},
         run)


def run(world):
    scenario_7(world)
