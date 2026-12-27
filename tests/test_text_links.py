"""Ссылки, которые программа написала в тексте. Недоступный адрес неотличим от отсутствующего."""
import pytest

from amemo import crystals, identity, outgoing, search, sync_ids, visibility
from amemo.catalyst import scope
from amemo.check import Proposal, level1
from amemo.check.report import Report
from amemo.ids import uuid7
from test_service_write import BOT, PERSON
from versions_support import cloud_crystal, twin, write

pytest_plugins = ["test_service_write"]


def ref(rid):
    return f"atm:{rid}"


def thing(kb, title, **fields):
    return write(kb, {"kind": "artifact", "label": {"en": title}, **fields})


def note(root, text):
    return {"kind": "note", "label": {"en": "Service plan"}, "body": {"en": text}, "about": [ref(root)]}


def judge(kb, payload, *, agent=BOT, rid=None, outside=True, tidy=False):
    report = Report()
    proposal = Proposal("atom", {"summary_plain": {"en": "Service"}, "basis": "assumed", **payload}, rid,
                        base_revision=1 if rid else None)
    level1.check(kb, [proposal], [], report, agent=agent, outside=outside, tidy=tidy)
    return report


def test_an_unreadable_link_gets_the_same_refusal_as_a_missing_one(kb):
    root = thing(kb, "North Hall")
    part = thing(kb, "Rotor")
    hidden = thing(kb, "Spare", scope={"visibility": "private"})
    with visibility.using([crystals.main_id(kb)], atoms=[root, hidden]):
        visibility.keep([part, hidden])
        for rid in (hidden, part, uuid7()):
            text = rf"[[{ref(rid)}\|XR-4]]"
            body = {**note(root, "Check"), "description": {"ru": text}}
            issues = [i for i in judge(kb, body).issues if i.code == "ref_unknown"]
            message = f"No such record {ref(rid)}. Use amemo_search or leave plain words."
            assert [(i.severity, i.where, i.message) for i in issues] == [
                ("violation", "items[0]: description.ru", message)]
    assert not judge(kb, note(root, f"[[{ref(part)}|XR-4]]")).has_violations()
    version = scope.settings(kb, PERSON)["version"]
    scope.update(kb, PERSON, {"version": version, "crystal": crystals.main_id(kb), "mode": "deny", "priority": "auto"})
    for who in (PERSON, None):
        with identity.using(who):
            report = judge(kb, note(root, f"[[{ref(part)}]]"))
            assert any(i.code == "ref_unknown" and i.where.endswith("body.en") for i in report.violations())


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
