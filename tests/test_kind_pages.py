"""What the person adds to a kind out of the box (amemo/kind_pages.py): a starting text and text properties of their
own, laid over the shipped kind in their own crystals only; and the starting text a pack brings (amemo/forms.py)."""
import uuid

import pytest
import yaml

from amemo import crystals, db, forms, kind_pages, mine, records, visibility
from amemo.ontology import registry
from amemo.records import Item
from maintenance_support import cloud
from ontology_support import activate_library
from test_mine import MODEL, PERSON, inspection

URGENT = {"property": "srochnost", "label": {"ru": "Срочность"}}


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def library(conn, code) -> dict:
    [view] = forms.views(conn, code=code, library=True)
    return view


def change(conn, code, *, agent=PERSON, **body) -> dict:
    """What the settings do: read the kind, send the change back with its stamp."""
    return kind_pages.put(conn, code, {"stamp": library(conn, code)["stamp"], **body}, agent=agent)


def seen(conn, code, crystal=None) -> tuple:
    [view] = forms.views(conn, code=code, crystal=crystal)
    return view.get("start"), view.get("added")


def kept(conn) -> dict:
    row = conn.execute("SELECT value FROM meta WHERE key='kind_pages'").fetchone()
    return row[0] if row else {}


def test_the_persons_text_and_lines_lie_over_the_shipped_kind(kb):
    lab = uuid.UUID(crystals.create(kb, "Мастерская", agent=PERSON)["id"])
    note = records.commit(kb, [Item("atom", {"kind": "note", "label": {"ru": "Мачта"}})], agent=PERSON)
    copy = uuid.UUID(cloud(kb, f"atm:{note.revisions[0].record_id}"))
    schemas = [registry.state(kb, home) for home in (None, lab, copy)]
    before = library(kb, "decision")
    assert before["added"] == [] and "start" not in before and not before["editable"]
    view = change(kb, "decision", start={"ru": "\n## Решили\n\n"}, added=[URGENT])
    assert (view["start"], view["added"]) == ({"ru": "## Решили"}, [URGENT])
    assert (view["label"], view["form"]) == (before["label"], before["form"])           # the kind itself is as it came
    for home in (None, lab):
        assert seen(kb, "decision", home) == ({"ru": "## Решили"}, [URGENT])
    assert seen(kb, "decision", copy) == (None, None)                 # there the kind of the server acts alone
    # it lies beside the packs and the schemas, so an update does not take it away and an exchange does not carry it
    assert [registry.state(kb, home) for home in (None, lab, copy)] == schemas
    db.prepare(kb)
    assert seen(kb, "decision") == ({"ru": "## Решили"}, [URGENT])
    # each part alone: what a change does not name stays
    assert change(kb, "decision", start=None)["added"] == [URGENT]
    change(kb, "decision", added=[])
    assert kept(kb) == {} and library(kb, "decision") == before


def test_a_call_that_may_not_read_the_main_crystal_gets_the_shipped_kind(kb):
    """The text is the person's own: a grant of one other crystal does not open it."""
    lab = uuid.UUID(crystals.create(kb, "Мастерская", agent=PERSON)["id"])
    change(kb, "note", start={"ru": "## Что видел"})
    with visibility.using([lab]):
        assert seen(kb, "note", lab)[0] is None and "start" not in forms.templates_of(kb, crystal=lab).get("note", {})
    with visibility.using([lab, crystals.main_id(kb)]):
        assert seen(kb, "note", lab)[0] == {"ru": "## Что видел"}


def test_a_change_that_does_not_pass_writes_nothing(kb):
    mine.put(kb, "walk", inspection(), agent=PERSON)
    change(kb, "decision", added=[URGENT])
    before, stamp = kept(kb), library(kb, "decision")["stamp"]
    refused = [
        ("exists", "walk", {"start": {"ru": "## Ход"}}, PERSON),                # an own kind has its own template
        ("not_found", "walks", {}, PERSON),
        ("forbidden", "decision", {"start": None}, MODEL),
        ("invalid", "decision", {"text": {"ru": "## Ход"}}, PERSON),
        ("changed", "decision", {"stamp": "0" * 64, "start": {"ru": "## Ход"}}, PERSON),
        ("invalid", "deviation", {"start": {"ru": "## Ход"}}, PERSON),          # its text is asked for by lines
    ]
    for code, kind, body, agent in refused:
        with pytest.raises(mine.MineError) as e:
            kind_pages.put(kb, kind, {"stamp": library(kb, kind)["stamp"] if kind != "walks" else "", **body},
                           agent=agent)
        assert e.value.code == code, (kind, body)
    for body, path in [
        ({"start": {"ru": "<private>код</private>"}}, "start.ru"),
        ({"added": [{"property": "srochnost", "label": {"ru": "<private>Срочность"}}]}, "added[0].label.ru"),
        ({"added": [{"property": "Срочность", "label": {"ru": "Срочность"}}]}, "added[0].property"),
        ({"added": [URGENT, URGENT]}, "added[1].property"),
        ({"added": [{"property": "srochnost"}]}, "added[0]"),
        ({"added": [{**URGENT, "label": {"ru": " "}}]}, "added[0].label"),
    ]:
        with pytest.raises(mine.MineError) as e:
            change(kb, "decision", **body)
        assert e.value.code == "invalid" and [i["path"] for i in e.value.issues] == [path]
    assert kept(kb) == before and library(kb, "decision")["stamp"] == stamp


# --- a text that comes with a pack ---

def _pack(root, version: str, start: dict, *, line: str | None = None):
    """A pack with the kind «Замер», which has a starting text."""
    fields = [{"path": "body"}, *([{"path": "qualifiers"}] if line else [])]
    ui = [{"path": "body", "hint": start}]
    if line:
        ui.append({"path": f"qualifiers[property={line}]", "type": "text"})
    files = {
        "pack.yaml": {"name": "field_work", "version": version},
        "vocab/kind.yaml": {"scheme": "kind", "concepts": [{"code": "reading", "label": {"ru": "замер"}}]},
        "templates/reading.yaml": {"code": "reading", "version": version, "target": "atom", "applies_to": "reading",
                                   "fields": fields, "ui": {"fields": ui}},
    }
    if line:
        files["vocab/property.yaml"] = {"scheme": "property", "concepts": [{"code": line, "label": {"ru": "погода"}}]}
    for name, data in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(yaml.safe_dump(data, allow_unicode=True), encoding="utf-8")


def test_the_shipped_text_comes_from_the_pack_of_now_and_the_persons_lies_over_it(pg, monkeypatch, tmp_path):
    monkeypatch.setenv("AMEMO_PACKS", str(tmp_path))
    _pack(tmp_path, "1.0.0", {"ru": "## Прибор"})
    db.prepare(pg)
    assert seen(pg, "reading") == ({"ru": "## Прибор"}, [])
    assert "start" not in change(pg, "reading", start=None)           # no text, on purpose
    assert kept(pg) == {"reading": {"start": {}}} and seen(pg, "reading")[0] is None
    change(pg, "reading", start={"ru": "## Прибор"})                  # the shipped one again is nothing to keep
    assert kept(pg) == {}
    # the schema of the crystal is pinned, its texts follow the pack, as its names do; a line the pack brought itself
    # since is not shown twice
    change(pg, "reading", added=[{"property": "weather", "label": {"ru": "Погода"}}])
    pinned = registry.state(pg, None)
    _pack(tmp_path, "1.1.0", {"ru": "## Прибор и место"}, line="weather")
    db.prepare(pg)
    assert registry.state(pg, None) == pinned
    assert seen(pg, "reading") == ({"ru": "## Прибор и место"}, [{"property": "weather", "label": {"ru": "Погода"}}])
    activate_library(pg)
    assert seen(pg, "reading") == ({"ru": "## Прибор и место"}, [])


# --- the list of the settings and what an agent reads ---

def test_the_library_lists_each_kind_once_and_counts_every_own_crystal(kb):
    lab = crystals.create(kb, "Мастерская", agent=PERSON)["id"]
    mine.put(kb, "walk", inspection(), agent=PERSON)
    ids = [records.commit(kb, [Item("atom", {"kind": "walk", "label": {"ru": f"Обход {n}"}})], agent=PERSON,
                          crystal=home).revisions[0].record_id for n, home in enumerate((None, lab, lab))]
    records.set_status(kb, "atom", ids[-1], "deprecated", agent=PERSON)
    listed = forms.views(kb, library=True)
    codes = [v["code"] for v in listed]
    assert codes[0] == "walk" and len(codes) == len(set(codes)) and {"object", "formula", "note"} <= set(codes)
    walk = listed[0]
    assert (walk["records"], walk["away"], walk["editable"]) == (2, 1, True) and "added" not in walk
    assert not [v["code"] for v in listed[1:] if v["editable"] or "added" not in v]
    [here] = forms.views(kb, code="walk")                             # a list of one crystal counts that crystal
    assert here["records"] == 1 and not {"stamp", "away"} & here.keys()
    # the stamp follows the kind and not its records
    records.set_status(kb, "atom", ids[-1], "draft", agent=PERSON)
    assert library(kb, "walk") == {**walk, "records": 3, "away": 0}


def test_an_agent_reads_the_text_and_the_lines_with_their_places(kb):
    mine.put(kb, "walk", {**inspection(), "start": {"ru": "## Ход осмотра"}}, agent=PERSON)
    change(kb, "decision", added=[URGENT])
    filled = forms.templates_of(kb)
    assert filled["walk"] == {"start": {"ru": "## Ход осмотра"}, "properties": [
        {"path": "qualifiers[property=what_found]", "label": {"ru": "Что нашли", "en": "Found"}, "type": "text"}]}
    assert filled["decision"]["properties"][-1] == {
        "path": "qualifiers[property=srochnost]", "label": {"ru": "Срочность"}, "type": "text"}
    assert "start" not in filled["decision"] and "note" not in filled      # nothing to fill in, nothing said
