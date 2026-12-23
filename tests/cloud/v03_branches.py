"""Versions 3, 5, 6 and 8: versions sent to the server, branches, readers and two own computers.

5 — a reader keeps an own version: compares and takes at home, nothing to send, nothing leaves («Asked: 0»).
6 — three people keep three branches: one item per explicit proposal, each accepted one merged with the main
    version of that moment; everybody's line is in the main text; at most one strip per person.
3 — a month apart, a third person continued my branch: on return two lines, main and «вашу ветку продолжила …».
8 — one person, two own computers and one server: one summary per computer; the second computer's branch does not
    hide the first («другое устройство»); a repeated bundle upload makes no review items.
"""
from live import HTTPError, check, log, step, unique
from versions import (answer_proposal, body_lines, edit_note, graph, own, part, send, send_preview, strip,
                      summary, write_note)
import versions


def three(label: str) -> list[str]:
    return [f"{label}: раз", f"{label}: два", f"{label}: три"]


def proposals(m, ref: str) -> list[dict]:
    items = m.get("/api/v1/review/items", record=ref, limit=200) or []
    return [i for i in items if i["state"] in ("queued", "claimed")]


def scenario_5(world):
    def run(w):
        a, r = w.member("v5a", "Арина"), w.member("v5r", "Роман", role="reader")
        label = unique("Норма на анкер")
        with step("5: Роман, a reader, keeps his own version of a cloud note"):
            cloud = write_note(a, label, three(label))
            a.exchange()
            r.exchange()
            mine = own(r, cloud)
            s = strip(r, mine)
            check(not s.get("can", {}).get("send") and s.get("send_off") == "reader", "a reader is offered "
                  "«Отправить»", s)
        with step("5: he edits it; sending is refused and nothing leaves"):
            edit_note(r, mine, lines=three(label)[:2] + [f"{label}: три у Романа"])
            mark = r.wire.mark()
            try:
                send(r, mine)
                check(False, "a reader sent a version")
            except HTTPError as e:
                check(e.status == 403 or "reader" in str(e.body), "sending as a reader is not refused plainly", e.body)
            except Exception as e:                       # the preview already says blocked
                log(f"refused before sending: {e}")
            r.exchange()
            pushed = [p for m_, p in r.wire.requests(mark) if m_ == "POST" and ("/push" in p or "/submit" in p)]
            check(not pushed, "the reader's amemo pushed something to the server", pushed)
            check(not r.wire.contains(f"{label}: три у Романа", since=mark), "the reader's own text crossed the wire")
        with step("5: Арина edits the cloud note; Роман takes it at home"):
            edit_note(a, cloud, lines=[f"{label}: раз от Арины"] + three(label)[1:])
            a.exchange()
            r.exchange()
            w.look(r)
            versions.merge(r, mine)
            got = body_lines(r, mine)
            check(got[0].endswith("раз от Арины") and got[2].endswith("три у Романа"), "the reader's merge lost a "
                  "side", got)
    part(world, "5", "a reader keeps an own version",
         {"v5r": {"summary": 0, "strip": 1, "review": 0}, "v5a": {"summary": 0, "strip": 0, "review": 0}}, run)


def scenario_6(world):
    def run(w):
        a = w.member("v6a", "Алиса")
        people = [w.member(k, n) for k, n in (("v6b", "Бэлла"), ("v6c", "Вера"), ("v6d", "Глеб"))]
        label = unique("Общий расчёт")
        with step("6: three people keep three versions of one cloud note, each changes another line"):
            cloud = write_note(a, label, three(label) + [f"{label}: четыре"])
            a.exchange()
            mine = {}
            for i, m in enumerate(people):
                m.exchange()
                mine[m.key] = own(m, cloud)
                lines = three(label) + [f"{label}: четыре"]
                lines[i] = f"{lines[i]} — правка {m.name}"
                edit_note(m, mine[m.key], lines=lines)
        with step("6: each sends a proposal: one item per explicit proposal, the main text does not change"):
            for m in people:
                preview = send_preview(m, mine[m.key])
                check(preview["changes"], f"the preview of {m.name} says nothing changes", preview)
                send(m, mine[m.key])
            a.exchange()
            items = proposals(a, cloud)
            check(len(items) == 3, "three proposals are not three items", items)
            check(body_lines(a, cloud) == three(label) + [f"{label}: четыре"], "a sent version changed the main text "
                  "before anyone accepted it")
        with step("6: Алиса accepts them one by one: each is merged with the main version of that moment"):
            for item in items:
                answer_proposal(a, cloud, item["id"], "accept")
                a.exchange()
            got = body_lines(a, cloud)
            for i, m in enumerate(people):
                check(f"— правка {m.name}" in got[i], f"the line of {m.name} is not in the main text", got)
        with step("6: each person sees at most one strip"):
            for m in people:
                m.exchange()
                w.look(m)
    part(world, "6", "three people keep three branches",
         {"*": {"summary": 0, "strip": 1, "review": 3}, "v6a": {"summary": 0, "strip": 0, "review": 3}}, run)


def scenario_3(world):
    def run(w):
        a, b, c = w.member("v3a", "Альберт"), w.member("v3b", "Белла"), w.member("v3c", "Виктор")
        label = unique("Узел примыкания")
        with step("3: Белла sends her version, then disconnects for a month"):
            cloud = write_note(a, label, three(label))
            a.exchange()
            b.exchange()
            mine = own(b, cloud)
            edit_note(b, mine, lines=three(label) + [f"{label}: добавила Белла"])
            sent = send(b, mine)
            log(f"sent: {sent}")
            b.request("DELETE", f"/api/v1/crystals/{b.team_id}/remote")
        with step("3: Виктор continues Белла's branch: an own version from her dot, sent on its basis"):
            c.exchange()
            g = graph(c, cloud)
            branch = next((ln for ln in g["versions"] if ln["kind"] == "branch"), None)
            check(branch and (branch.get("who") or {}).get("name") == b.name, "Виктор does not see Белла's branch",
                  g["versions"])
            theirs = own(c, cloud, from_=branch["head"])
            edit_note(c, theirs, lines=body_lines(c, theirs) + [f"{label}: продолжил Виктор"])
            send(c, theirs)
        with step("3: Белла connects again: main and «вашу ветку продолжил Виктор», one strip at most"):
            b.connect(world.server.invite(member=b.uid))
            b.exchange()
            w.look(b)
            g = graph(b, mine)
            lines = [(ln["kind"], (ln.get("who") or {}).get("name")) for ln in g["versions"]]
            log(f"Белла's lines: {lines}")
            check(("cloud", None) in [(k, None) for k, _ in lines], "Белла does not see the main version", lines)
            check(any(k == "branch" and who == c.name for k, who in lines) or any(
                n["who"].get("name") == c.name for n in g["nodes"]), "Белла does not see that Виктор continued her "
                "branch", lines)
            check(body_lines(b, mine)[-1].endswith("добавила Белла"), "Белла's own text changed while away")
    part(world, "3", "a month apart, a third person continued my branch",
         {"v3b": {"summary": 1, "strip": 1, "review": 1}, "*": {"summary": 0, "strip": 1, "review": 2}}, run)


def scenario_8(world):
    def run(w):
        d1 = w.member("v8d", "Фёдор", role=None)
        labels = [unique(f"Своё на двух {i}") for i in range(6)]
        with step("8: Фёдор's records on his desktop, the same ones copied to his laptop by a bundle"):
            refs = [write_note(d1, label, three(label), crystal=d1.personal) for label in labels]
            versions.bundle_to_server(world, d1, refs, "v8d")
            d2 = w.world.member("v8l", "Фёдор", wire=True)
            d2.cli("identity", "adopt", d1.uid)
            d2.stop()
            d2.start()
            from live import WORK
            d2.cli("import", str(WORK / "v8d.zip"), "--apply")
            w.adopt(d2)
        with step("8: both computers connect, the laptop with a device invitation: one summary each"):
            d1.connect(world.server.invite(role="member"))
            d2.connect(world.server.invite(member=d1.uid))
            for m in (d1, d2):
                m.exchange()
                w.look(m)
                s = summary(m)
                check(s["shared"] == len(labels), f"{m.name} ({m.key}): the summary does not find the records", s)
        with step("8: both send their version of one record: two lines, the second does not hide the first"):
            for m, word in ((d1, "стол"), (d2, "ноутбук")):
                mine = versions.find_own(m, labels[0])
                edit_note(m, mine, lines=three(labels[0]) + [f"с компьютера: {word}"])
                send(m, mine)
            d1.exchange()
            g = graph(d1, versions.find_own(d1, labels[0]))
            mine_lines = [ln for ln in g["versions"] if ln["kind"] == "branch"]
            check(len(mine_lines) >= 1 and any(ln.get("other_device") for ln in mine_lines),
                  "the laptop's branch is not shown as «другое устройство» beside the desktop's", g["versions"])
        with step("8: the laptop uploads the same bundle again: no review item per record"):
            before = int(world.server.sql("SELECT count(*) FROM review_item WHERE state IN ('queued', 'claimed')")
                         .strip() or 0)
            versions.bundle_to_server(world, d1, refs, "v8d-again")
            after = int(world.server.sql("SELECT count(*) FROM review_item WHERE state IN ('queued', 'claimed')")
                        .strip() or 0)
            check(after - before < len(labels), "a repeated bundle upload made a review item per record",
                  {"before": before, "after": after})
    part(world, "8", "two own computers and one server, one person",
         {"*": {"summary": 1, "strip": 1, "review": 2}}, run)


def run(world):
    scenario_5(world)
    scenario_6(world)
    scenario_3(world)
    scenario_8(world)
