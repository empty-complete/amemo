"""Имя в тексте ведёт к одной видимой вещи внутри объекта. Скрытая строка не меняет ни одного ответа."""
import pytest

import contract
from amemo import api, crystals, records, text_names, visibility
from amemo.ids import uuid7
from merge_support import link
from test_service_write import V1, problem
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
    thing(kb, "Foreign", other_root, crystal=lab, codes=["XR-8", "XR-7"])
    rid = write(kb, {**note(root, "XR-7 XR-8"), "about": [ref(root), ref(other_root)]})
    response = start(person=True).get(V1 + PATH.format(ref=ref(rid)))
    assert contract.check(response, PATH) == {"XR-7": ref(part)}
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
