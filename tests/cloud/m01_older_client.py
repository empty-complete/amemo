"""A member on 0.1.0a19 joins a cloud crystal made by this build.

The schema names the released core (packs.SAME_CODES). Object and formula arrive as definitions of the crystal
itself, so a19 can read both. It also understands proposals, but never names the home fields of a card it omits.
"""
from live import check, check_own_rows_kept, step, unique
from mixed import edit_title, report, server_card
from versions import body_lines, count_in, edit_note, graph, own, part, send, strip, write_note


def cards(old, new):
    with step("each member writes a document card: the title crosses, the abstract stays on that computer"):
        for sender, reader in ((new, old), (old, new)):
            title, secret = unique(f"Отчёт {sender.name}"), unique("Личная аннотация")
            ref = sender.write(title, bib=report(title, abstract=secret))
            sender.exchange()
            reader.exchange()
            got = reader.record(ref)["payload"]["bib"]
            check(got["title"] == title and "abstract" not in got, "the other copy got the wrong card", got)
            check(sender.record(ref)["payload"]["bib"].get("abstract") == secret,
                  f"{sender.name} lost the abstract of a new card")
            check(not sender.wire.contains(secret), f"the abstract of {sender.name} left the computer")
    with step("a19 edits a card written on the server: the server keeps every field the edit left out"):
        ref, bib = server_card(new)
        old.exchange()
        before = old.record(ref)["payload"]["bib"]
        check(bib.items() <= before.items(), "the card on a19 lacks the server's own fields", before)
        title = unique("Название от Олега")
        edit_title(old, ref, title)
        old.exchange()
        new.exchange()
        for member in (new, old):
            got = member.record(ref)["payload"]["bib"]
            check({**bib, "title": title}.items() <= got.items(),
                  f"{member.name} lost the title, abstract or note after the a19 edit", got)
        check(not any(old.wire.contains(bib[k]) for k in ("abstract", "note")),
              "the edit sent the server's home fields back instead of leaving them out")


def run(world):
    def scenario(w):
        new = w.member("m1n", "Нина", link=world.notes["admin_link"])
        label, theirs = unique("Запись до входа"), unique("Запись Олега")
        lines = [f"{label}: раз", f"{label}: два"]
        with step("the administrator allows facts and formulas and writes a note before Олег joins"):
            path = f"/api/v1/crystals/{new.team_id}/kinds"
            kinds = new.get(path)
            new.request("PUT", path, {"allowed": [*kinds["allowed"], "fact", "formula"],
                                      "personal": kinds["personal"], "changed_at": kinds["changed_at"]})
            cloud = write_note(new, label, lines)
            new.exchange()
        with step("a19 reads the note at the first exchange and writes a note and a fact"):
            old = w.member("m1o", "Олег", venv="old")
            check(body_lines(old, cloud) == lines, "a19 did not get the note on joining")
            ref = write_note(old, theirs, [f"{theirs}: текст"])
            fact = unique("Высота мачты")
            measured = old.write(fact, kind="fact", summary_plain={"ru": fact}, basis="author")
            old.exchange()
            new.exchange()
            check(body_lines(new, ref) == [f"{theirs}: текст"], "the note written on a19 did not arrive")
            got = new.record(measured)["payload"]
            check(got["kind"] == "fact" and got["label"]["ru"] == fact, "the fact written on a19 did not arrive", got)
        with step("a19 receives the object and formula of this crystal and keeps its records"):
            before = old.own_rows()
            made = {}
            for kind, word in (("object", "Мачта"), ("formula", "Площадь")):
                name = unique(word)
                made[kind] = (name, new.write(name, kind=kind, summary_plain={"ru": name}, basis="author"))
            new.exchange()
            old.exchange()
            for kind, (name, record) in made.items():
                got = old.record(record)["payload"]
                check(got["kind"] == kind and got["label"]["ru"] == name and old.count(name) == 1,
                      f"a19 did not get one {kind} with its text", got)
            check(body_lines(old, ref) == [f"{theirs}: текст"]
                  and old.record(measured)["payload"]["label"]["ru"] == fact,
                  "Олег lost his note or fact when he received the new kinds")
            check_own_rows_kept(before, old.own_rows(), "a19 received new kinds", may_add=False)
        with step("Нина proposes her own version: a19 sees one record, the proposal and the unchanged main text"):
            mine = own(new, cloud)
            edit_note(new, mine, lines=[lines[0], f"{label}: два от Нины"])
            item = send(new, mine)["proposal"]
            old.exchange()
            check(count_in(old, label, "list") == 1, "a19 shows the record twice after a proposal")
            check(body_lines(old, cloud) == lines, "a proposal changed the main text for a19")
            nodes = graph(old, cloud)["nodes"]
            check(item and any(n["proposal"] == item and "accept" in n["can"] for n in nodes),
                  "a19 does not offer a decision on the proposed version", nodes)
        with step("Олег edits the main text while Нина's proposal waits"):
            changed = [f"{label}: раз от Олега", lines[1]]
            edit_note(old, cloud, lines=changed)
            old.exchange()
            new.exchange()
            w.look(new)
            v = strip(new, mine)
            check(body_lines(new, cloud) == changed and v["other"]["proposal"] == item and v["can"]["merge"],
                  "Нина cannot merge the a19 edit while her proposal waits", v)
        cards(old, new)
        for member in (old, new):
            remote = member.remote()
            check(remote["state"] == "in_sync" and not remote["rejected"], "the exchange stopped", remote)

    part(world, "mixed 1", "a19 with the new server", {"*": {"asked": 2, "review": 1}}, scenario)
