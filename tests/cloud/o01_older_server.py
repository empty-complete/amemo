"""Members of this build with the released server of 0.1.0a19.

They can propose versions. Reopening a decision, publishing an unknown kind and an unsafe card edit stop here.
"""
import json

from live import ROOT, HTTPError, check, check_own_rows_kept, step, unique
from mixed import edit_title, server_card
from versions import (answer_proposal, body_lines, clicked, edit_note, graph, other, own, part, send, strip, take,
                      write_note)


def publish(w, member):
    with step("a19 lacks object and formula: the whole selection stays in the person's crystal"):
        home = member.post("/api/v1/crystals", {"name": unique("Свой кристалл")})["id"]
        label = unique("Заметка рядом")
        note = write_note(member, label, [label], crystal=home)
        w.secrets[member.key].append(label)
        path = f"/api/v1/crystals/{member.team_id}/publish"
        digest = member.post(path + "/preview", {"refs": [note]})["digest"]
        for kind, word in (("object", "объект"), ("formula", "формула")):
            name = unique(word)
            ref = member.write(name, kind=kind, crystal=home, summary_plain={"ru": name}, basis="author")
            clicked(member, ref)
            w.secrets[member.key].append(name)
            before = member.own_rows()
            # Even a click with the earlier preview of the note must name the missing kind before anything moves.
            for suffix, extra in (("/preview", {}), ("", {"digest": digest})):
                problem = member.request("POST", path + suffix, {"refs": [note, ref], **extra}, ok=(409,))
                check(problem["code"] == "kind_missing" and problem["kind"] == kind
                      and problem["kind_label"] == {"ru": word, "en": kind}
                      and problem["crystal"] == member.team()["name"] and not problem.get("own"),
                      f"the refusal does not name {kind} and the cloud crystal", problem)
            member.exchange()
            check_own_rows_kept(before, member.own_rows(), f"publishing {kind}", may_add=False)


def card(admin, member):
    with step("a title edit that would erase the server's abstract is refused here in plain words"):
        ref, bib = server_card(admin)
        member.exchange()
        before = member.record(ref)
        check(bib.items() <= before["payload"]["bib"].items(), "the server's card arrived incomplete", before)
        attempted = unique("Новое название")
        try:
            edit_title(member, ref, attempted)
            check(False, "the edit of a card with an abstract on a19 was allowed")
        except HTTPError as e:
            check(e.status == 409 and e.code == "card_home_old", "the edit failed for another reason", e.body)
            for lang, words in (("ru", "Обновите сервер. Ничего не изменено."),
                                ("en", "Update the server. Nothing was changed.")):
                messages = json.loads((ROOT / "web/src/i18n" / f"{lang}.json").read_text(encoding="utf-8"))
                check(messages["error"]["code"][e.code] == words, f"the refusal in {lang} lost its words")
        member.exchange()
        admin.exchange()
        check(not member.wire.contains(attempted), "the refused title left the computer")
        for reader in (member, admin):
            got = reader.record(ref)
            check(got["revision"] == before["revision"] and got["payload"] == before["payload"],
                  f"the refused edit changed the card of {reader.name}", got)


def negotiated(world, member):
    features = set(json.loads(member.sql(f"SELECT value FROM meta WHERE key = 'versions_features:{member.team_id}'")))
    check({"propose", "branches", "cards"} <= features
          and not features.intersection({"reopen", "batch_text_links", "card_home", "catalyst"}),
          "the copy did not remember the capabilities of a19", sorted(features))
    responses = member.wire.responses()
    check(("GET", "/api/v1/sync/state", 200) in responses, "no exchange was recorded")
    # /needs is outside FEATURES. refresh_needs explicitly accepts this probe's 404 from a19.
    probe = ("GET", "/api/v1/needs", 404)
    errors = [r for r in responses if r[2] >= 400 and r != probe]
    check(not errors, f"requests from {member.name} failed on a19", errors)
    check(not member.wire.contains('"home_removed"'), "a card edit named fields a19 cannot keep")
    world.report.append(f"- {member.name} on a19: {len(responses)} responses, {responses.count(probe)} "
                        "GET /needs probes answered 404, no other HTTP errors")


def run(world):
    def scenario(w):
        m = w.member("o1m", "Мария", link=world.notes["admin_link"])
        n = w.member("o1n", "Нестор")
        label, reply = unique("Запись на старом сервере"), unique("Ответ Нестора")
        with step("both members write through a19 and read each other's notes"):
            cloud = write_note(m, label, [f"{label}: раз"])
            m.exchange()
            n.exchange()
            check(body_lines(n, cloud) == [f"{label}: раз"], "Нестор did not get the note")
            back = write_note(n, reply, [reply])
            n.exchange()
            m.exchange()
            check(body_lines(m, back) == [reply], "Мария did not get the answer")
        with step("a19 takes a proposal and a decision, reopening it stops at the member"):
            mine = own(n, cloud)
            check(graph(n, mine)["server"] == "ok", "a19 was mistaken for a server without versions")
            edit_note(n, mine, lines=[f"{label}: раз", "моя строка"])
            item = send(n, mine)["proposal"]
            m.exchange()
            check(item and any(x["proposal"] == item for x in graph(m, cloud)["nodes"]),
                  "Мария did not get the proposal")
            check(body_lines(m, cloud) == [f"{label}: раз"], "a proposal replaced the main text")
            answer_proposal(m, cloud, item, "branch")
            path = f"/api/v1/records/{cloud}/versions/proposals/{item}"
            problem = m.request("POST", path, {"answer": "reopen"}, ok=(409,))
            check(problem["code"] == "server_too_old", "reopening the decision gave the wrong refusal", problem)
            check(not any(p.endswith(f"/versions/proposals/{item}") for _, p in m.wire.requests()),
                  "the request to reopen reached a19")
        with step("Мария edits the main text, Нестор takes it and keeps his earlier line in the history"):
            edit_note(m, cloud, lines=[f"{label}: раз от Марии"])
            m.exchange()
            n.exchange()
            w.look(n)
            check((other(n, mine) or {}).get("state") in ("apart_clean", "apart_same", "newer"),
                  "the cloud edit is not seen against my version", strip(n, mine))
            take(n, mine)
            check(body_lines(n, mine) == [f"{label}: раз от Марии"], "«Обновить» did not take the cloud text")
            history = n.sql(f"SELECT payload FROM atom_revision WHERE atom_id = '{mine.removeprefix('atm:')}'")
            check("моя строка" in history, "my earlier text is gone from the history")
        publish(w, n)
        card(m, n)
        with step("the server gets no failing requests for features it lacks"):
            for member in (n, m):
                negotiated(world, member)

    part(world, "mixed 2", "the new client with a19", {"*": {"asked": 1, "review": 0}}, scenario)
