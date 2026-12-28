"""Ссылки, которые программа написала в тексте. Недоступный адрес неотличим от отсутствующего."""
import unicodedata
from types import SimpleNamespace

import pytest

from amemo import canon, check, crystals, identity, outgoing, records, search, sync_ids, team, textform, verbatim
from amemo import api, rights, sync, sync_docs, visibility
from amemo.check import Proposal, level1
from amemo.check.report import Report
from amemo.ids import uuid7
from amemo.service import problems
from test_service_write import BOT, PERSON
from versions_support import cloud_crystal, twin, write

pytest_plugins = ["test_service_write"]


@pytest.fixture(autouse=True)
def _owner():
    """Прямые вызовы проверки — от программы этого человека."""
    with identity.using(PERSON):
        yield


def ref(rid):
    return f"atm:{rid}"


def thing(kb, title, **fields):
    return write(kb, {"kind": "artifact", "label": {"en": title}, **fields})


def note(root, text):
    return {"kind": "note", "label": {"en": "Service plan"}, "body": {"en": text}, "about": [ref(root)]}


def judge(kb, payload, *, agent=BOT, rid=None, outside=True, tidy=False, crystal=None):
    report = Report()
    proposal = Proposal("atom", {"summary_plain": {"en": "Service"}, "basis": "assumed", **payload}, rid,
                        base_revision=1 if rid else None)
    level1.check(kb, [proposal], [], report, agent=agent, outside=outside, tidy=tidy, crystal=crystal)
    return report


def test_an_unreadable_link_gets_the_same_refusal_as_a_missing_one(kb):
    root = thing(kb, "North Hall")
    part = thing(kb, "Rotor")
    hidden = thing(kb, "Spare", scope={"visibility": "private"})
    with visibility.using([crystals.main_id(kb)], atoms=[root, hidden]):
        visibility.keep([part, hidden])
        for rid in (hidden, part, uuid7()):
            text = rf"[[{ref(root)}|Hall]]: [[{ref(rid)}\|XR-4]]"
            body = {**note(root, "Check"), "description": {"ru": text}}
            issues = [i for i in judge(kb, body).issues if i.code == "ref_unknown"]
            message = "No such record: link 2 in this text. Use amemo_search or leave plain words."
            assert [(i.severity, i.where, i.message) for i in issues] == [
                ("violation", "items[0]: description.ru", message)]
            assert str(rid) not in str(issues)
    main = crystals.main_id(kb)
    text = f"[[{ref(part)}|XR-4]]"
    rights.choose(kb, PERSON, "catalyst", seen=rights.version(kb, PERSON), crystal=main, mode="deny")
    assert not judge(kb, note(root, text)).has_violations()
    assert level1.catalyst_text(kb, text) == "XR-4"
    renamed = f"[[{ref(part)}|Rotor]]"
    assert level1.catalyst_text(kb, f"{renamed} and {text}", text) == f"{renamed} and XR-4"
    with identity.using(None):
        assert any(i.code == "ref_unknown" for i in judge(kb, note(root, text)).violations())
    rights.choose(kb, PERSON, "bot", seen=rights.version(kb, PERSON), crystal=main, mode="deny")
    assert any(i.code == "ref_unknown" and i.where.endswith("body.en")
               for i in judge(kb, note(root, text)).violations())


def test_a_cloud_link_uses_the_visible_cloud_row_and_never_an_unpublished_id(kb, store, docs):
    lab = cloud_crystal(kb)
    mine = thing(kb, "North Hall")
    there = twin(kb, mine, lab)
    unpublished = thing(kb, "South Hall")
    linked = {**note(there, rf"[[{ref(mine)}\|Hall]]"), "basis": "assumed", "summary_plain": {"en": "Check."}}
    done = check.submit(kb, store, docs, [Proposal("atom", linked)], agent=BOT, crystal=lab, outside=True)
    assert done.state == "approved", done.report
    row = kb.execute("SELECT payload FROM atom_revision WHERE id = %s", (done.records[0]["revision_id"],))
    assert row.fetchone()[0]["body"]["en"] == rf"[[{ref(there)}\|Hall]]"
    with visibility.using([lab]):
        assert any(i.code == "ref_unknown" for i in judge(kb, linked, crystal=lab).violations())
    report = judge(kb, note(there, f"[[{ref(unpublished)}]]"), crystal=lab)
    assert any(i.code == "ref_unknown" for i in report.violations())
    team.init(kb)
    for rid in (mine, there):
        report = judge(kb, note(mine, f"[[{ref(rid)}]]"))
        assert any(i.code == "ref_unknown" for i in report.violations()) == (rid == there)


def test_a_text_of_catalyst_for_a_cloud_crystal_keeps_only_the_links_that_open_there(kb):
    lab = cloud_crystal(kb)
    mine, unpublished = thing(kb, "North Hall"), thing(kb, "South Hall")
    there = twin(kb, mine, lab)
    kept = f"[[{ref(mine)}|North]], [[{ref(there)}|north]] and "
    text = f"{kept}[[{ref(unpublished)}|South]]"
    assert level1.catalyst_text(kb, text) == level1.catalyst_text(kb, text, text, crystal=lab) == text
    assert level1.catalyst_text(kb, text, crystal=lab) == f"{kept}South"


def test_only_new_links_of_a_program_are_checked(kb):
    root = thing(kb, "North Hall")
    missing = f"[[atm:{uuid7()}]]"
    old = note(root, missing)
    rid = write(kb, old)
    for report in (judge(kb, old, agent=PERSON), judge(kb, old, outside=False),
                   judge(kb, note(root, f"`{missing}`\n\n~~~\n{missing}\n~~~")),
                   judge(kb, note(root, f"{missing} was here."), rid=rid)):
        assert all(i.code != "ref_unknown" for i in report.issues)
    added = judge(kb, note(root, f"{missing} and {missing}"), rid=rid)
    assert [i.code for i in added.violations()] == ["ref_unknown"]
    assert "link 2 in this text" in added.violations()[0].message
    kept = note(root, "[[@gate|Cafe\u0301]]")
    retained = judge(kb, {**kept, "body": {"en": "[[@gate|Cafe\u0301]] stays."}}, rid=write(kb, kept))
    assert not retained.has_violations()
    link_in_text = f"[[atm:{uuid7()}|https://example.org/part]]"
    assert [i.code for i in judge(kb, note(root, link_in_text)).violations()] == ["ref_unknown"]
    card = {**old, "kind": "document", "bib": {"type": "document"}}
    for report in (judge(kb, old, outside=False, tidy=True), judge(kb, card)):
        assert any(i.code == "ref_unknown" for i in report.violations())


def test_search_and_vectors_read_the_words_of_the_link_in_both_languages():
    addr = ref(uuid7())
    payload = {"body": {"ru": f"Вал [[{addr}|XR-7]]"}, "description": {"en": rf"Rotor [[{addr}\|XR-7]]"}}
    text = search.search_text(payload, "atom")
    assert text.document == "Вал XR-7 Rotor XR-7"
    assert text.weighted["B"] == ("Вал XR-7",) and text.english["C"] == ("Rotor XR-7",)
    assert addr not in search.shown_text(payload, "atom", "en")


def test_link_scanner_keeps_plain_mentions_code_and_formulas():
    literal = ("@gate `[[@gate|G-4]]` ``[[@gate|`]]`` $[[@gate|G-4]]$\n"
               "```[[@gate|G-4]]``` and $x +\n[[@gate|G-4]]$\n"
               "~~~md\n[[@gate|G-4]]\n~~~\n```\n[[@gate|G-4]]\n```\n$$\n[[@gate|G-4]]\n$$")
    text = literal + "\n\nCheck [[ @gate |G-4]]."
    assert list(textform.links({"body": {"en": text}})) == [("body", "en", text.rindex("@gate"), "@gate", "G-4", 1)]
    assert textform.link_words(text) == literal + "\n\nCheck G-4."


def forwarding(monkeypatch, crystal):
    features = {"propose", "withdraw", "branches", "merge", "name", "agent_token", "pass_on", "keys",
                "same", "about", "neighbours", "cards", "signatures", "live", "together", "people", "ask",
                "files_optional", "join_key", "together_alone"}   # 0.1.0a19
    sent = []
    monkeypatch.setattr(api, "_sync_route", lambda *a: (SimpleNamespace(crystal=crystal), True))
    monkeypatch.setattr(sync, "server_has", lambda conn, crystal, feature: feature in features)
    monkeypatch.setattr(sync, "server_numbers", lambda conn, proposals: proposals)
    monkeypatch.setattr(sync, "forward", lambda *a, **kw: sent.append(a[4]) or {})
    monkeypatch.setattr(api, "_catch_up", lambda *a: None)
    return features, sent


@pytest.mark.parametrize("agent", [PERSON, BOT])
def test_forwarding_checks_the_new_addresses_of_a_program_against_the_cloud_crystal(kb, monkeypatch, agent):
    lab = cloud_crystal(kb)
    mine, unpublished = thing(kb, "North Hall"), thing(kb, "South Hall")
    there = twin(kb, mine, lab)
    old = f"[[{ref(unpublished)}|South]]"
    original = note(there, old)
    rid = write(kb, original, crystal=lab)
    _, sent = forwarding(monkeypatch, lab)

    def edit(text):
        payload = {**original, "body": {"en": text}}
        proposal = {"target": "atom", "record_id": str(rid), "base_revision": 1, "payload": payload}
        api.submit(kb, None, None, agent=agent, proposals=[proposal], outside=agent == BOT)

    if agent == PERSON:                 # their own text is never sent back over a link
        edit(f"{old} and {old}")
        assert len(sent) == 1
        return
    with pytest.raises(problems.Problem) as refused:
        edit(f"{old} and {old}")
    assert refused.value.code == "check_rejected"
    assert refused.value.extra["issues"] == [{
        "code": "ref_unknown", "severity": "violation", "ref": "proposals[0]", "path": "body.en",
        "message": "No such record: link 2 in this text. Use amemo_search or leave plain words."}]
    assert not sent
    edit(f"{old} stays. [[{ref(mine)}|North]] and [[{ref(there)}|North]].")
    assert len(sent) == 1


def test_forwarding_a_batch_link_requires_server_support(monkeypatch):
    features, sent = forwarding(monkeypatch, uuid7())
    payload = {"kind": "note", "description": {"en": r"[[ @gate\|G-4]]"}, "about": ["@gate"]}
    edit = {"target": "atom", "record_id": str(uuid7()), "base_revision": 1, "payload": {"kind": "note"}}
    note = {"target": "atom", "payload": payload}
    gate = {"target": "atom", "payload": {"ref": "@gate", "kind": "artifact", "label": {"en": "Gate G-4"}}}
    with pytest.raises(api.BadRequest, match="Create it in this crystal, then link it by its atm: id"):
        api.submit(None, None, None, agent=BOT, proposals=[edit, note, gate], outside=True)
    assert not sent
    code = {**payload, "description": {"en": "`[[@gate|G-4]]`"}}
    api.submit(None, None, None, agent=BOT, proposals=[edit, {**note, "payload": code}, gate], outside=True)
    features.update(sync_docs.FEATURES)
    api.submit(None, None, None, agent=BOT, proposals=[edit, note, gate], outside=True)
    assert len(sent) == 2


def test_an_old_server_allows_a_literal_batch_link_kept_from_the_base_revision(kb, monkeypatch):
    lab = cloud_crystal(kb)
    old = "[[@gate|G-4]]"
    original = {"kind": "note", "label": {"en": "Inspection"}, "body": {"en": f"{old}\n\nCheck."}}
    rid = write(kb, original, crystal=lab)
    write(kb, {**original, "body": {"en": "Another version."}}, record_id=rid, crystal=lab)
    _, sent = forwarding(monkeypatch, lab)

    def edit(link):
        payload = {**original, "body": {"en": f"{link}\n\nCheck again."}}
        proposal = {"target": "atom", "record_id": str(rid), "base_revision": 1, "payload": payload}
        api.submit(kb, None, None, agent=BOT, proposals=[proposal], outside=True)

    edit(old)
    for changed in ("[[@gate|G-5]]", f"{old} {old}"):
        with pytest.raises(api.BadRequest, match="This server needs the record first"):
            edit(changed)
    assert len(sent) == 1
    assert sent[0]["proposals"][0]["payload"]["body"]["en"] == f"{old}\n\nCheck again."


def test_an_old_unresolved_link_is_repaired_when_the_batch_has_its_target(kb):
    old = {"kind": "note", "label": {"en": "Service"}, "body": {"en": "[[@gate|G-4]]"}, "basis": "assumed"}
    rid = write(kb, old)
    edit = Proposal("atom", {**old, "summary_plain": {"en": "Check the gate."}}, rid, base_revision=1)
    gate = Proposal("atom", {"ref": "@gate", "kind": "artifact", "label": {"en": "Gate G-4"}})
    report = Report()
    batch = level1.check(kb, [edit, gate], [], report, agent=BOT, outside=True)
    assert not report.has_violations() and batch.items[0].text_refs == {("body", "en"): [(2, "@gate", "@gate")]}


def test_batch_link_in_the_stored_text_hash_exact_copy_and_undo(kb, store, docs):
    gate = {"ref": "@gate", "kind": "artifact", "label": {"en": "Gate G-4, Reed Lock"}, "codes": ["G-4"]}
    text = "Cafe\u0301 @gate [[@gate|G-4]] and `[[@gate|code]]`.\n\n| Part |\n|---|\n| [[@gate\\|G-4]] |"
    plan = {"kind": "note", "label": {"en": "Service"}, "summary_plain": {"en": "Inspect the gate."},
            "body": {"en": text}, "about": ["@gate"], "basis": "assumed"}
    proposals = [Proposal("atom", plan), Proposal("atom", gate)]
    preview = Report()
    batch = level1.check(kb, proposals, [], preview, agent=BOT, outside=True)
    assert not preview.has_violations() and batch.items[0].payload["body"]["en"] == text
    done = check.submit(kb, store, docs, proposals, agent=BOT, outside=True)
    assert done.state == "approved", done.report
    rid, part = (r["record_id"] for r in done.records)
    exact = text.replace("[[@gate|G-4", f"[[{ref(part)}|G-4").replace(r"[[@gate\|", rf"[[{ref(part)}\|")

    def stored():
        rev, body, digest = kb.execute("SELECT id, payload, content_hash FROM atom_current WHERE atom_id = %s",
                                       (rid,)).fetchone()
        assert body["about"] == [ref(part)]
        assert body["body"]["en"] == unicodedata.normalize("NFC", exact)
        assert digest == canon.content_hash(body)
        assert verbatim.overlay(kb, "atom", rev, body)["body"]["en"] == exact
    stored()
    edit = records.commit(kb, [records.Item("atom", note(part, "New text"), rid)], agent=PERSON)
    records.revert(kb, edit.changeset_id, agent=PERSON)
    stored()


def test_an_invalid_batch_item_needs_repair_without_a_second_refusal_for_its_links(kb):
    gate = Proposal("atom", {"ref": "@gate", "kind": "artifact", "label": 17})
    plan = Proposal("atom", {"kind": "note", "label": {"en": "Service"}, "summary_plain": {"en": "Inspect."},
                             "body": {"en": "[[@gate|G-4]]"}, "about": ["@gate"], "basis": "assumed"})
    report = Report()
    level1.check(kb, [plan, gate], [], report, agent=BOT, outside=True)
    assert any(i.code == "schema" and i.where.startswith("@gate") for i in report.violations())
    assert all(i.code != "ref_unknown" for i in report.issues)


def test_missing_batch_link_is_refused_only_to_a_program(kb, store, docs):
    payload = {"kind": "note", "label": {"en": "Service"}, "summary_plain": {"en": "Inspect the gate."},
               "body": {"en": "[[@gate|G-4]]"}, "basis": "assumed"}
    private = {"ref": "@gate", "kind": "artifact", "label": {"en": "Gate G-4"}, "scope": {"visibility": "private"}}
    report = Report()
    level1.check(kb, [Proposal("atom", payload), Proposal("atom", private)], [], report, agent=BOT, outside=True)
    assert any(i.code == "ref_unknown" and i.details["link"] == 1 for i in report.violations())
    for who, received in [(BOT, False), (PERSON, False), (BOT, True)]:
        done = check.submit(kb, store, docs, [Proposal("atom", payload)], agent=who, outside=True, received=received)
        if who == BOT and not received:
            assert done.state == "rejected"
            assert any(i["code"] == "ref_unknown" and i["details"]["link"] == 1 for i in done.report["issues"])
        else:
            assert done.state == "approved", done.report
            row = kb.execute("SELECT payload FROM atom_revision WHERE id = %s", (done.records[0]["revision_id"],))
            assert row.fetchone()[0]["body"] == payload["body"]


@pytest.mark.parametrize("field", ["body", "description"])
def test_catalyst_resolves_batch_links_in_either_field(kb, store, docs, field):
    gate = {"ref": "@gate", "kind": "artifact", "label": {"en": "Gate G-4, Reed Lock"}}
    body = {"kind": "note", "label": {"en": "Service"}, "summary_plain": {"en": "Inspect the gate."},
            field: {"ru": "[[@gate|G-4]]", "en": "[[@gate]]"}, "basis": "assumed"}
    done = check.submit(kb, store, docs, [Proposal("atom", gate), Proposal("atom", body)], agent=BOT, tidy=True)
    assert done.state == "approved", done.report
    to = ref(done.records[0]["record_id"])
    row = kb.execute("SELECT payload FROM atom_revision WHERE id = %s", (done.records[1]["revision_id"],))
    assert row.fetchone()[0][field] == {"ru": f"[[{to}|G-4]]", "en": f"[[{to}]]"}


def test_a_table_link_travels_by_id_and_the_preview_knows_escaped_bars(kb):
    lab = cloud_crystal(kb)
    mine = thing(kb, "Green Wheel")
    cloud = twin(kb, mine, lab)
    ids = sync_ids.Ids(kb, None, lab)
    local = {"body": {"en": rf"[[{ref(cloud)}\|XR-7]]"}}
    sent = {"body": {"en": rf"[[{ref(mine)}\|XR-7]]"}}
    assert ids.body_out(local) == sent and ids.body_in(sent) == local
    personal = thing(kb, "Blue Wheel")
    mentioned, count = outgoing._mentions(kb, {"body": {"en": r"[[Blue Wheel\|XR-7]]"}}, crystal=lab, together=set())
    assert count == 1 and mentioned[0]["ref"] == ref(personal)
