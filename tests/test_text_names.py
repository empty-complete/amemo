"""Имя в тексте ведёт к одной видимой вещи внутри объекта. Скрытая строка не меняет ни одного ответа."""
import pytest

import contract
from amemo import api, crystals, identity, outgoing, records, search, sync_ids, text_names, visibility
from amemo.catalyst import scope
from amemo.check import Proposal, level1
from amemo.check.report import Report
from amemo.ids import uuid7
from merge_support import link
from test_service_write import BOT, PERSON, V1, problem
from test_team_service import auth
from versions_support import cloud_crystal, twin, write

pytest_plugins = ["test_team_service"]

PATH = "/records/{ref}/names"
PRIVATE = {"visibility": "private"}


def ref(rid):
    return f"atm:{rid}"


def thing(kb, title, parent=None, *, crystal=None, kind="artifact", **fields):
    rid = write(kb, {"kind": kind, "label": {"en": title}, **fields}, crystal=crystal)
    if parent:
        link(kb, "part_of", rid, parent)
    return rid


def note(root, text, title="Service plan"):
    return {"kind": "note", "label": {"en": title}, "body": {"en": text}, "about": [ref(root)]}


def read(kb, root, text, title="Service plan"):
    return api.record_names(kb, ref(write(kb, note(root, text, title))))


def test_whole_names_in_the_written_form_only():
    keys = {text_names.key(k) for k in ("РТ-7", "Плата РТ-7", "RF-5")}
    text = ("РТ-70 АРТ-7 **РТ-7**/2 РТ-7–5 РТ-7−2 РТ-7…8 РТ-7.2 РТ-7, 2, 3 РТ-7 и 2 RF-5 and 6\n"
            "РТ7 и **рт‑7**, Плата РТ-7. RF−5!\n\n## РТ-7\n`РТ-7` $РТ-7$ [РТ-7](https://b.test) [[A|РТ-7]]")
    hits = text_names.matches(text_names.bare(text), keys)
    assert list(hits) == ["рт‑7", "Плата РТ-7", "RF−5"]
    assert set(hits.values()) == keys


def test_exactly_one_in_the_object_or_nothing(kb):
    root = thing(kb, "Mill Yard")
    text = "Rotor, Blue Wheel, XR-7, XR-8 and XR-9"
    assert read(kb, root, text) == {}
    part = thing(kb, "Rotor", root, aliases=["Blue Wheel"], codes=["xr-7", "Not in the text"])
    thing(kb, "Manual", root, kind="document", codes=["XR-8"])
    thing(kb, "Memo", root, kind="note", codes=["XR-9"])
    assert read(kb, root, text) == {"Blue Wheel": ref(part), "XR-7": ref(part)}
    second = thing(kb, "New rotor", root, codes=["XR–7"])
    assert read(kb, root, text) == {"Blue Wheel": ref(part)}
    kb.execute("UPDATE atom SET status = 'rejected' WHERE id = %s", (second,))
    assert read(kb, root, text) == {"Blue Wheel": ref(part), "XR-7": ref(part)}
    only = write(kb, {"kind": "artifact", "label": {"en": "XR-9"}, "body": {"en": "XR-9"}, "about": [ref(root)]})
    link(kb, "part_of", only, root)
    assert api.record_names(kb, ref(only)) == {}


def test_down_three_or_only_direct_siblings_of_one_parent(kb):
    yard = thing(kb, "Mill Yard")
    mill = thing(kb, "Mill", yard)
    barn = thing(kb, "Barn", yard)
    wheel = thing(kb, "Wheel", mill)
    hub = thing(kb, "Hub", wheel, codes=["XR-2"])
    thing(kb, "Pin", hub, codes=["XR-3"])
    thing(kb, "Gate", barn, codes=["XR-4"])
    plate = thing(kb, "Plate", mill, codes=["XR-5"])
    assert read(kb, yard, "XR-2 XR-3") == {"XR-2": ref(hub)}
    assert read(kb, mill, "XR-4") == {}                          # не спускаться в соседнее здание
    assert read(kb, wheel, "XR-5") == {"XR-5": ref(plate)}
    link(kb, "part_of", wheel, barn)
    assert read(kb, wheel, "XR-5") == {}
    assert read(kb, wheel, "XR-2") == {"XR-2": ref(hub)}


def test_the_other_object_is_named_in_the_text_or_the_title(kb):
    first = thing(kb, "North Hall")
    second = thing(kb, "East Hall", codes=["EC-4"], aliases=["Annex"])
    part = thing(kb, "North wheel", first, codes=["XR-7"])
    branch = thing(kb, "Wing", second)
    thing(kb, "East wheel", branch, aliases=["xr-7"])
    assert read(kb, first, "Fit XR-7.") == {"XR-7": ref(part)}
    assert read(kb, first, "Fit XR-7 in the Annex.") == {}
    assert read(kb, first, "Fit XR-7.", "EC-4") == {}
    assert read(kb, first, "East Hall\n\nXR-7") == {}


def test_person_sees_only_the_version_in_this_crystal_even_with_both_roots(kb, start):
    lab = cloud_crystal(kb)
    root = thing(kb, "North Hall")
    part = thing(kb, "North wheel", root, codes=["XR-7"])
    other_root, other_part = twin(kb, root, lab), twin(kb, part, lab)
    link(kb, "part_of", other_part, other_root)
    private = thing(kb, "My spare", root, codes=["XR-9"], scope=PRIVATE)
    thing(kb, "Foreign", other_root, crystal=lab, codes=["XR-8", "XR-7"])
    rid = write(kb, {**note(root, "XR-7 XR-8 XR-9"), "about": [ref(root), ref(other_root)]})
    response = start(person=True).get(V1 + PATH.format(ref=ref(rid)))
    assert contract.check(response, PATH) == {"XR-7": ref(part), "XR-9": ref(private)}
    assert response.headers["cache-control"] == "no-store"


def hidden_graph(kb, crystal=None):
    root = thing(kb, "North Hall", crystal=crystal)
    part = thing(kb, "Wheel", root, crystal=crystal, codes=["XR-7"])
    visible = thing(kb, "Motor", root, crystal=crystal)
    hidden = thing(kb, "Secret", root, crystal=crystal, codes=["XR-7", "XR-8"], scope=PRIVATE)
    link(kb, "part_of", visible, hidden)                   # скрытый второй родитель не мешает подняться
    thing(kb, "Inner", hidden, crystal=crystal, codes=["XR-9"])
    other = thing(kb, "East Hall", crystal=crystal, scope=PRIVATE)
    thing(kb, "East wheel", other, crystal=crystal, codes=["XR-7"])
    rid = write(kb, note(visible, "XR-7 XR-8 XR-9", "East Hall"), crystal=crystal)
    return rid, part, hidden


def check_page(client, rid, part, hidden, headers=None):
    def get(atom):
        return client.get(V1 + PATH.format(ref=ref(atom)), headers=headers)

    assert contract.check(get(rid), PATH) == {"XR-7": ref(part)}
    for missing in (hidden, uuid7()):
        problem(get(missing), 404, "not_found", PATH)


def test_copy_of_a_cloud_crystal_gives_a_member_no_sign_of_a_hidden_record(kb, start):
    graph = hidden_graph(kb, cloud_crystal(kb))
    check_page(start(person=True), *graph)


def test_on_the_server_a_reader_sees_the_same_thing(kb, server_, world):
    graph = hidden_graph(kb)
    check_page(server_(), *graph, headers=auth(world, "reader"))


def test_a_program_sees_neither_a_private_record_nor_one_outside_its_selection(kb, start):
    graph = hidden_graph(kb)
    check_page(start(), *graph)
    root = thing(kb, "Workshop")
    part = thing(kb, "Rotor", root, codes=["XR-7"])
    other = thing(kb, "Rotor B", root, codes=["XR-7"])
    rid = write(kb, note(root, "XR-7"))
    with visibility.using([crystals.main_id(kb)], atoms=[root, part, rid]):
        visibility.keep([other])                           # право сохранить старую ссылку не даёт права читать
        assert api.record_names(kb, ref(rid)) == {"XR-7": ref(part)}
        with pytest.raises(records.RecordNotFound):
            api.record_names(kb, ref(other))
    version = scope.settings(kb, PERSON)["version"]
    scope.update(kb, PERSON, {"version": version, "crystal": crystals.main_id(kb), "mode": "deny", "priority": "auto"})
    for who in (PERSON, None):
        with identity.using(who), pytest.raises(records.RecordNotFound):
            api.record_names(kb, ref(rid), program=True)
    assert api.record_names(kb, ref(rid)) == {}


def judge(kb, payload, *, agent=BOT, rid=None, outside=True, tidy=False):
    report = Report()
    proposal = Proposal("atom", {"summary_plain": {"en": "Service"}, "basis": "assumed", **payload}, rid,
                        base_revision=1 if rid else None)
    level1.check(kb, [proposal], [], report, agent=agent, outside=outside, tidy=tidy)
    return report


def test_a_program_gets_up_to_three_links_to_write_and_a_wrong_name_is_only_advice(kb):
    root = thing(kb, "North Hall")
    part = thing(kb, "Rotor", root, codes=["XR-7", "XR-8", "XR-9", "XR-10"])
    report = judge(kb, note(root, "XR-7 xr-7 XR-8 XR-9 XR-10"))
    assert not report.has_violations()
    assert [i.message for i in report.issues if i.code == "name_bare" and i.severity == "info"] == [
        f"Write [[{ref(part)}|XR-{n}]]." for n in (7, 8, 9)]
    assert "name_bare" in report.summary()
    text = rf"[[{ref(part)}\|xr–7]] [[{ref(part)}|XR-4]] [[{ref(part)}|the rotor]]"
    report = judge(kb, note(root, text))
    assert not report.has_violations()
    assert [i.code for i in report.issues if i.code.startswith("name_")] == ["name_other"]
    assert "Rotor" in report.summary() and "XR-4" in report.summary()


def test_no_advice_for_hidden_things_and_the_same_refusal_as_for_a_missing_link(kb):
    root = thing(kb, "North Hall")
    part = thing(kb, "Rotor", root, codes=["XR-7"])
    hidden = thing(kb, "Hidden wheel", root, codes=["XR-7", "XR-8"], scope=PRIVATE)
    with visibility.using([crystals.main_id(kb)]):
        visibility.keep([hidden])
        report = judge(kb, note(root, "XR-7 XR-8"))
        assert [i.message for i in report.issues if i.code == "name_bare"] == [f"Write [[{ref(part)}|XR-7]]."]
        for rid in (hidden, uuid7()):
            text = rf"[[{ref(rid)}\|XR-4]]"
            body = {**note(root, "Check"), "description": {"ru": text}}
            issues = [i for i in judge(kb, body).issues if i.code in ("ref_unknown", "name_other")]
            message = f"No such record {ref(rid)}. Use amemo_search or leave plain words."
            assert [(i.severity, i.where, i.message) for i in issues] == [
                ("violation", "items[0]: description.ru", message)]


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
