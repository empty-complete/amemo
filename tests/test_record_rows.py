"""The rows and the closed lines of links on the page of a record (0.1.0a20): the other end of a link comes with what
its row shows, the mentions come counted in one request, and nothing of a record this reader may not see."""
import json
import uuid

import pytest

from amemo import api, crystals, db, merges, records, visibility
from merge_support import link
from versions_support import cloud_crystal, twin, write

PERSON = "person:ann"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def body(label: str, *values: dict, kind: str = "fact", **fields) -> dict:
    content = {"content": {"values": [{"property": "load", **v} for v in values]}} if values else {}
    return {"kind": kind, "label": {"ru": label}, **content, **fields}


def ref(record_id) -> str:
    return f"atm:{record_id}"


def test_the_other_end_of_a_link_comes_with_what_its_row_shows(kb):
    thing = write(kb, body("Кабина", kind="artifact"))
    speed = write(kb, body("Скорость", {"amount": 0.5, "unit": "m/s"}, {"amount": 5, "unit": "m/s"}, tags=["ход"]),
                  status="verified")
    mass = write(kb, body("Масса", {"unit": "kg", "value_state": "unknown"}))     # named, the value is not known
    for one in (speed, mass):
        link(kb, "see_also", one, thing)
    ends = {x["other"]["ref"]: x["other"] for x in api.links(kb, ref(thing))}
    assert ends == {
        ref(speed): {"ref": ref(speed), "label": "Скорость", "kind": "fact", "status": "verified", "tags": ["ход"],
                     "value": {"amount": 0.5, "unit": "m/s"}},
        ref(mass): {"ref": ref(mass), "label": "Масса", "kind": "fact", "status": "draft", "tags": []}}
    listed = {i["ref"]: i.get("value") for i in api.record_list(kb, kind="fact")["items"]}
    assert listed == {ref(speed): {"amount": 0.5, "unit": "m/s"}, ref(mass): None}

    twice = write(kb, body("Масса", kind="fact"))
    merges.merge(kb, mass, twice, agent=PERSON)
    [gone] = [x["other"] for x in api.links(kb, ref(mass)) if x["rel"] == "merged_into"]
    assert (gone["ref"], gone["status"], gone["merged"]) == (ref(twice), "superseded", True)
    # step 2 of a search is for an agent: it stays as short as it was
    assert set(api.timeline(kb, ref(thing))["links"][0]["other"]) == {"ref", "label", "kind"}


def test_the_closed_lines_of_mentions_come_in_one_request(kb):
    thing = write(kb, body("Кабина", kind="artifact", tags=["кабина"]))

    def about(label: str, kind: str = "fact", **fields):
        return write(kb, body(label, kind=kind, about=[ref(thing)], **fields))

    tags = (["кабина", "зима"], ["кабина", "зима", "ночь"], ["ночь", "зима"], ["разное"])
    facts = [about(f"Факт {n}", tags=t) for n, t in enumerate(tags)]
    twin(kb, facts[0], cloud_crystal(kb))                          # with its version in a cloud crystal: once
    about("Решение", "decision")
    about("Паспорт кабины", "document", bib={"type": "report", "title": "Паспорт кабины"})
    link(kb, "see_also", about("Связанный факт", tags=["ночь"]), thing)        # stands among the links

    page = api.record_list(kb, about=ref(thing), limit=1)
    assert page["kinds"] == [{"kind": "fact", "count": 4, "tags": ["зима", "ночь"]},
                             {"kind": "decision", "count": 1, "tags": []},
                             {"kind": "document", "count": 1, "tags": []}]
    assert (len(page["items"]), page["total"]) == (1, 6)           # the list itself is as it was
    records.set_status(kb, "atom", facts[3], "deprecated", agent=PERSON)
    assert api.record_list(kb, about=ref(thing), status=["draft"])["kinds"][0]["count"] == 3
    for asked in ({"about": ref(thing), "kind": "fact"}, {"about": ref(thing), "cursor": page["next_cursor"]}, {}):
        assert "kinds" not in api.record_list(kb, **asked)


def test_nothing_of_a_hidden_record_comes_through_a_link_or_a_count(kb):
    thing = write(kb, body("Кабина", kind="artifact"))
    lab = uuid.UUID(crystals.create(kb, "lab", agent=PERSON)["id"])
    secret = body("Оклад", {"amount": 12345.5, "unit": "kg"}, about=[ref(thing)], tags=["тайна"])
    hidden = [write(kb, secret, crystal=lab), write(kb, {**secret, "scope": {"visibility": "private"}})]
    for one in hidden:
        link(kb, "see_also", one, thing)
        write(kb, body("Открытый факт", about=[ref(thing), ref(one)]))
    with visibility.using([crystals.main_id(kb)]):
        links, page = api.links(kb, ref(thing)), api.record_list(kb, about=ref(thing))
        ends = api._labels(kb, [ref(one) for one in hidden], end=True)
    assert links == [] and page["kinds"] == [{"kind": "fact", "count": 2, "tags": []}] and page["total"] == 2
    assert ends == {ref(one): {"ref": ref(one), "label": ref(one)} for one in hidden}
    shown = json.dumps([links, page, ends], ensure_ascii=False)
    assert not [word for word in ("Оклад", "тайна", "12345.5") if word in shown]
