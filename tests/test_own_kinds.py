"""Own kinds in own crystals (amemo/ontology/own.py): what a person saves in the settings works in every crystal of
theirs at once, and a base of an earlier release gets what its crystals lack at the first start."""
import logging
import os
import time

import pytest
import yaml
from psycopg.types.json import Jsonb

from amemo import crystals, db, forms, mine, records, team, vocab
from amemo.ontology import artifact, own, registry
from amemo.ontology.lock import make_lock
from amemo.records import Item
from conftest import app_connect
from maintenance_support import cloud, historical_definition
from ontology_support import activate_library, kinds_in, release_a19, schema, uploaded
from test_crystal_ontology import install
from test_mine import PACKS, PERSON, inspection, sent_back

BOX = {"object", "formula"}
GIT = {"kind": "git", "url": "https://github.com/example/schemas", "commit": "a" * 40, "path": "ontology.json"}


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def note(conn, kind="note", crystal=None):
    done = records.commit(conn, [Item("atom", {"kind": kind, "label": {"ru": "Мачта"}})], agent=PERSON, crystal=crystal)
    return done.revisions[0].record_id


def workshop(conn) -> str:
    """A second crystal of the person."""
    return crystals.create(conn, "Мастерская", agent=PERSON)["id"]


def first_kinds(conn) -> set[str]:
    """The kinds a new crystal begins with."""
    pin, = conn.execute("SELECT value FROM meta WHERE key='initial_crystal_lock'").fetchone()
    doc = registry.document(conn, pin["ontology"]["sha256"])
    return {c["code"] for c in doc["concepts"] if c["scheme"] == "kind"}


def everything(conn) -> tuple:
    """Every schema of the base, with the number of its changes."""
    return (conn.execute("SELECT * FROM crystal_ontology ORDER BY crystal").fetchall(),
            conn.execute("SELECT value FROM meta WHERE key='initial_crystal_lock'").fetchone(),
            conn.execute("SELECT count(*) FROM ontology_history").fetchone())


# --- a save and a deletion ---

def test_a_saved_kind_is_in_every_own_crystal_until_it_is_deleted(kb):
    lab, copy = workshop(kb), cloud(kb, f"atm:{note(kb)}")
    team_schema = registry.state(kb, copy)
    view = mine.put(kb, "walk", {**inspection(), "start": {"ru": "## Ход осмотра"}}, agent=PERSON)
    later = crystals.create(kb, "Склад", agent=PERSON)["id"]
    for home in (None, lab, later):
        [here] = forms.views(kb, code="walk", crystal=home)
        assert (here["label"], here["start"], here["form"]) == (view["label"], view["start"], view["form"])
        assert registry.concept(kb, home, "property", "what_found")
    mine.delete(kb, "walk", agent=PERSON)
    assert not [home for home in (None, lab, later) if "walk" in kinds_in(kb, home)] and "walk" not in first_kinds(kb)
    assert registry.state(kb, copy) == team_schema                  # what a server decides is not touched


def test_a_save_over_five_crystals_and_a_start_that_finds_nothing_to_add(kb):
    """The two times are for the log of CI: the person waits for the first, every start of a base for the second."""
    for name in ("Лаборатория", "Мастерская", "Склад", "Архив"):
        crystals.create(kb, name, agent=PERSON)
    began = time.perf_counter()
    mine.put(kb, "walk", inspection(), agent=PERSON)
    print(f"a save of a kind, five own crystals: {time.perf_counter() - began:.3f} s")
    homes, before = own.homes(kb), everything(kb)
    assert len(homes) == 5 and all("walk" in kinds_in(kb, home) for home in homes)
    began = time.perf_counter()
    own.upgrade(kb)
    print(f"a start that adds no kinds, five own crystals: {time.perf_counter() - began:.3f} s more")
    assert everything(kb) == before


def test_a_crystal_where_the_code_is_another_kind_is_left_alone(kb):
    """«Исследование» brings an `experiment` of its own."""
    view, lab = mine.put(kb, "experiment", inspection(), agent=PERSON), workshop(kb)
    install(kb, lab, {"builtin": "research"})
    before = registry.state(kb, lab)
    mine.put(kb, "experiment", sent_back(view, label={"ru": "Проба"}), agent=PERSON)
    assert registry.concept(kb, None, "kind", "experiment")[0]["label"] == {"ru": "Проба"}
    mine.delete(kb, "experiment", agent=PERSON)
    assert "experiment" not in kinds_in(kb) and registry.state(kb, lab) == before
    for code in ("experiment", "hypothesis"):                       # nor does a new kind take such a code
        with pytest.raises(mine.MineError) as e:
            mine.put(kb, code, inspection(), agent=PERSON)
        assert e.value.code == "exists"


def test_a_crystal_keeps_its_rules_when_the_library_is_ahead(pg, monkeypatch):
    """0.1.0a19 saved a kind into the library only. What it demands there since is not put upon the crystal by a save
    of something else: the name, the text and the lines go in, no demand does."""
    with release_a19(monkeypatch):
        db.prepare(pg)
        view = mine.put(pg, "walk", inspection(), agent=PERSON)
        activate_library(pg)
        form = [{**f, "required": True} if f["key"] == "about" else f for f in view["form"]]
        view = mine.put(pg, "walk", sent_back(view, form=form), agent=PERSON)
    db.prepare(pg)
    was = schema(pg)
    weather = {"key": "weather", "path": "qualifiers[property=weather]", "label": {"ru": "Погода"}, "type": "text",
               "required": True}
    form = [{**f, "label": {"ru": "Находки"}} if f["key"] == "what_found" else f for f in view["form"]] + [weather]
    ahead = mine.put(pg, "walk", sent_back(view, label={"ru": "Осмотр"}, start={"ru": "## Ход"}, form=form),
                     agent=PERSON)
    assert {f["key"] for f in ahead["form"] if f["required"]} == {"about", "weather"}
    [here] = forms.views(pg, code="walk")
    assert here["label"] == {"ru": "Осмотр"} and here["start"] == {"ru": "## Ход"}
    lines = {f["key"]: f["label"] for f in here["form"]}
    assert lines["what_found"] == {"ru": "Находки"} and lines["weather"] == {"ru": "Погода"}
    assert not [f for f in here["form"] if f["required"]] and registry.covers(schema(pg), was)


def test_an_own_kind_stays_own_when_something_else_of_the_schema_changes(pg, monkeypatch):
    """The library is ahead of the crystal when «Исследование» goes in, and that change calls the kind one of the
    crystal. A save still reaches it, a deletion takes it out, and its code is not somebody else's."""
    with release_a19(monkeypatch):
        db.prepare(pg)
        first = {code: mine.put(pg, code, inspection(), agent=PERSON) for code in ("walk", "round")}
        activate_library(pg)
        ahead = {code: mine.put(pg, code, sent_back(view, label={"ru": "Осмотр"}), agent=PERSON)
                 for code, view in first.items()}
    db.prepare(pg)
    install(pg, crystals.main_id(pg), {"builtin": "research"})
    called = {code: origin for code, _, origin in vocab.rows(pg, "kind")}
    assert called["walk"] == called["round"] == "ontology"
    assert not own.taken(pg, own.kinds(pg, "walk")["walk"].concept)
    mine.delete(pg, "round", agent=PERSON)
    assert "round" not in kinds_in(pg)
    now = {"label": {"ru": "Проверка"}, "start": {"ru": "## Ход"}}
    mine.put(pg, "walk", sent_back(ahead["walk"], **now), agent=PERSON)
    [here] = forms.views(pg, code="walk")
    assert {key: here[key] for key in now} == now


def test_a_kind_made_again_after_a19_deleted_it_brings_its_own_lines(pg, monkeypatch):
    """0.1.0a19 deletes a kind from the library only, so the crystal still has the old one with its lines."""
    with release_a19(monkeypatch):
        db.prepare(pg)
        mine.put(pg, "walk", inspection(), agent=PERSON)
        activate_library(pg)
        mine.delete(pg, "walk", agent=PERSON)
    db.prepare(pg)
    assert "walk" in kinds_in(pg)
    weather = {"key": "weather", "path": "qualifiers[property=weather]", "label": {"ru": "Погода"}, "type": "text"}
    view = mine.put(pg, "walk", inspection(weather), agent=PERSON)
    [here] = forms.views(pg, code="walk")
    assert here["form"] == view["form"] and {"weather"} == {f["key"] for f in here["form"]} & {"weather", "what_found"}


def test_a_new_kind_adds_its_lines_to_the_same_kind_of_another_origin():
    """The crystal had this very definition from a file: its rules stay, the lines and the text of the new kind join."""
    concept = {"scheme": "kind", "code": "walk", "label": {"ru": "Обход"}, "family": "work"}

    def template(*lines, **more):
        fields = [{"path": f"qualifiers[property={code}]", "type": "text", "label": {"ru": code}} for code in lines]
        return {"code": "walk", "version": "1.0.0", "target": "atom", "applies_to": "walk", **more,
                "ui": {"body": "wanted", "widgets": [], "fields": fields}}

    rule = {"path": "about", "required": True}
    doc = {"concepts": [concept], "templates": [template("what_found", fields=[rule])]}
    new = own.Kind(concept, forms.with_start(template("weather"), {"ru": "## Ход"}, {}))
    [laid] = own._laid(doc, {("kind", "walk"): "ontology"}, None, new)["templates"]
    assert rule in laid["fields"] and forms.start_of(laid) == {"ru": "## Ход"}
    assert own._named(laid) == {"what_found", "weather"}


def test_a_crystal_pinned_to_git_stays_but_the_main_one_takes_a_saved_kind(pg, monkeypatch):
    with release_a19(monkeypatch):
        db.prepare(pg)
    lab = workshop(pg)
    for home in (crystals.main_id(pg), lab):
        pin = make_lock(schema(pg, home), registry.cached(pg, registry.state(pg, home)["digest"]), GIT)
        pg.execute("UPDATE crystal_ontology SET lock=%s,generation=generation+1 WHERE crystal=%s", (Jsonb(pin), home))
    main, other = registry.state(pg, None), registry.state(pg, lab)
    db.prepare(pg)                                                  # a start adds nothing to either of them
    assert (registry.state(pg, None), registry.state(pg, lab)) == (main, other)
    mine.put(pg, "walk", inspection(), agent=PERSON)
    assert registry.state(pg, lab) == other
    assert "walk" in kinds_in(pg) and registry.state(pg, None)["lock"]["ontology"]["source"]["kind"] == "local"


def test_a_kind_that_becomes_a_thing_gives_its_records_a_name_to_meet_by(kb):
    view = mine.put(kb, "walk", inspection(), agent=PERSON)
    uid = note(kb, "walk")

    def names():
        return kb.execute("SELECT count(*) FROM record_name WHERE record_id=%s", (uid,)).fetchone()[0]

    assert not names()
    mine.put(kb, "walk", sent_back(view, family="object"), agent=PERSON)
    assert names()


def test_a_schema_over_its_limit_saves_nothing(kb, monkeypatch):
    view = mine.put(kb, "walk", inspection(), agent=PERSON)
    before = everything(kb), own.kinds(kb)
    monkeypatch.setattr(own, "ARTIFACT_LIMIT", 1000)
    with pytest.raises(mine.MineError) as e:
        mine.put(kb, "walk", sent_back(view, start={"ru": "## Ход"}), agent=PERSON)
    assert e.value.code == "invalid" and (everything(kb), own.kinds(kb)) == before


def test_a_save_and_a_deletion_give_way_to_a_record_being_written(kb, dsn, monkeypatch):
    """They wait a little and refuse, with nothing half done; a record written meanwhile keeps its kind."""
    monkeypatch.setattr(own, "LOCK_WAIT", "200ms")
    view = mine.put(kb, "walk", inspection(), agent=PERSON)
    before = everything(kb), own.kinds(kb)
    with app_connect(dsn, autocommit=True) as other, other.transaction():
        note(other, "walk")
        for change in (lambda: mine.put(kb, "walk", sent_back(view, label={"ru": "Осмотр"}), agent=PERSON),
                       lambda: mine.delete(kb, "walk", agent=PERSON)):
            with pytest.raises(mine.MineError) as e:
                change()
            assert e.value.code == "ontology_changed"
    assert (everything(kb), own.kinds(kb)) == before
    with pytest.raises(mine.MineError) as e:
        mine.delete(kb, "walk", agent=PERSON)
    assert e.value.code == "in_use"


def test_a_team_server_keeps_its_kinds_in_the_library(pg, monkeypatch):
    """A changed schema stops the members of 0.1.0a19 that have unsent changes: only new crystals get the two kinds."""
    with release_a19(monkeypatch):
        db.prepare(pg)
        team.init(pg)
    before = registry.state(pg, None)
    db.prepare(pg)
    assert mine.put(pg, "walk", inspection(), agent=PERSON)["editable"]
    assert registry.state(pg, None) == before and first_kinds(pg) == kinds_in(pg) | BOX
    mine.delete(pg, "walk", agent=PERSON)
    assert registry.state(pg, None) == before


# --- the first start after 0.1.0a19 ---

def test_a_base_of_a19_gets_the_two_kinds_and_its_own_ones(pg, monkeypatch):
    with release_a19(monkeypatch):
        db.prepare(pg)
        lab, copy = workshop(pg), cloud(pg, f"atm:{note(pg)}")
        mine.put(pg, "walk", inspection(), agent=PERSON)
    had = {home: (kinds_in(pg, home), schema(pg, home)) for home in (None, lab)}
    team_schema = registry.state(pg, copy)
    db.prepare(pg)
    for home, (kinds, doc) in had.items():
        assert kinds_in(pg, home) == kinds | BOX | {"walk"} and registry.covers(schema(pg, home), doc)
        note(pg, "formula", home)
    assert first_kinds(pg) == kinds_in(pg) and registry.state(pg, copy) == team_schema
    after = everything(pg)
    db.prepare(pg)                                                  # a second start changes nothing
    assert everything(pg) == after


def test_a_kind_taken_out_of_a_crystal_does_not_come_back_with_a_start(kb):
    mine.put(kb, "walk", inspection(), agent=PERSON)
    doc, gone = schema(kb), {"formula", "walk"}
    install(kb, crystals.main_id(kb), uploaded(
        {**doc, **{part: [d for d in doc[part] if d["code"] not in gone] for part in ("concepts", "templates")}}))
    db.prepare(kb)
    assert not gone & kinds_in(kb) and "object" in kinds_in(kb)


@pytest.mark.parametrize("owner", ["code", "name", "alias", "pack"])
def test_a_formula_of_the_persons_own_stays_the_only_one(pg, monkeypatch, tmp_path, owner):
    """An own kind of this code or, in any case of letters, of this name, another name of a kind, a kind of a pack."""
    if owner == "pack":
        (tmp_path / "math" / "vocab").mkdir(parents=True)
        (tmp_path / "math" / "pack.yaml").write_text("name: math\nversion: 1.0.0\n", encoding="utf-8")
        (tmp_path / "math" / "vocab" / "kind.yaml").write_text(yaml.safe_dump(
            {"scheme": "kind", "concepts": [{"code": "formula", "label": {"ru": "выкладка"}}]}, allow_unicode=True),
            encoding="utf-8")
        monkeypatch.setenv("AMEMO_PACKS", str(tmp_path / "math"))
    with release_a19(monkeypatch):
        db.prepare(pg)
        if owner == "code":
            mine.put(pg, "formula", {**inspection(), "label": {"ru": "Выкладка"}}, agent=PERSON)
        elif owner == "name":
            mine.put(pg, "equation", {**inspection(), "label": {"ru": "ФОРМУЛА"}}, agent=PERSON)
        elif owner == "alias":
            historical_definition(pg, {"code": "formula", "alias_of": "note", "label": {"ru": "Формула"}}, applied=True)
    db.prepare(pg)
    there = {c["code"]: c for c in schema(pg)["concepts"] if c["scheme"] == "kind"}
    assert there["object"] in artifact.BOX_KINDS and artifact.BOX_KINDS[1] not in there.values()
    assert ("formula" in there, "equation" in there) == (owner in ("code", "pack"), owner == "name")


def test_a_kind_that_does_not_fit_stops_neither_the_start_nor_the_others(pg, monkeypatch, caplog):
    """«Датчик» came to the library with a pack after the crystal was made, so an own kind that accepts it only cannot
    go there."""
    about = {"key": "about", "path": "about", "label": {"ru": "Датчик"}, "type": "object",
             "accepts": {"kinds": ["sensor"]}}
    with release_a19(monkeypatch):
        db.prepare(pg)
        monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(PACKS / "ontology")]))
        db.prepare(pg)
        mine.put(pg, "gauge", inspection(about), agent=PERSON)
        mine.put(pg, "walk", inspection(), agent=PERSON)
    with caplog.at_level(logging.WARNING, logger="amemo.ontology.own"):
        db.prepare(pg)
    assert {"walk", *BOX} <= kinds_in(pg) and "gauge" not in kinds_in(pg)
    assert "the kind gauge does not fit" in caplog.text
    # and a fault of the whole step is a line in the log too
    monkeypatch.setattr(own, "_lacking", lambda *_args, **_kw: 1 / 0)
    with caplog.at_level(logging.ERROR, logger="amemo.ontology.own"):
        db.prepare(pg)
    assert "ZeroDivisionError" in caplog.text
