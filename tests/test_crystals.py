"""Несколько локальных кристаллов (спецификация 2026-12-13-amemo-crystals-design): основной кристалл, действия,
создание записей в кристалле, фильтр crystal на путях чтения — на PostgreSQL 18."""
import uuid

import pytest

from amemo import api, crystals, db, records
from amemo.records import Item
from check_support import atom as note_body
from ontology_support import schema, uploaded
from test_crystal_ontology import install

PERSON = "person:ann"
MODEL = "model:test"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def atom(kb, label, **kw) -> str:
    payload = {"kind": "fact", "label": {"ru": label}, "summary_plain": {"ru": label}}
    done = records.commit(kb, [Item("atom", payload)], agent=MODEL, **kw)
    return f"atm:{done.revisions[0].record_id}"


def crystal_of(kb, ref) -> uuid.UUID:
    return kb.execute("SELECT crystal FROM atom WHERE id = %s", (ref[4:],)).fetchone()[0]


def base_id(kb) -> uuid.UUID:
    return uuid.UUID(kb.execute("SELECT value #>> '{}' FROM meta WHERE key = 'base_id'").fetchone()[0])


def snapshot(kb) -> tuple:
    return (kb.execute("SELECT * FROM crystal ORDER BY id").fetchall(),
            kb.execute("SELECT id, crystal FROM atom ORDER BY id").fetchall(),
            kb.execute("SELECT count(*) FROM crystal_log").fetchone())


# --- основной кристалл ---

def test_new_base_has_one_main_crystal(kb):
    assert kb.execute("SELECT id, name, retired_at, merged_into FROM crystal").fetchall() == [
        (base_id(kb), "Основной", None, None)]
    assert crystals.main_id(kb) == base_id(kb)
    assert crystal_of(kb, atom(kb, "Анкер М10")) == base_id(kb)          # без кристалла — в основной
    before = snapshot(kb)
    db.prepare(kb)
    assert snapshot(kb) == before


def test_upgrade_puts_every_atom_into_the_main_crystal(pg, migrations_before):
    """База на 0031 с записями и именем: один основной кристалл с id = base_id и этим именем, все атомы в нём;
    повторная подготовка ничего не меняет."""
    with migrations_before("0032_crystal.sql") as pending:
        db.prepare(pg)
        db.set_base_name(pg, "Мастерская")
        refs = [atom(pg, "Ветер"), atom(pg, "Снег")]
    assert db.prepare(pg) == pending and pending[0] == "0032_crystal.sql"     # и всё, что после 0032
    main = base_id(pg)
    assert pg.execute("SELECT id, name, retired_at, merged_into FROM crystal").fetchall() == [
        (main, "Мастерская", None, None)]
    assert {crystal_of(pg, ref) for ref in refs} == {main}
    before = snapshot(pg)
    assert db.prepare(pg) == []
    assert snapshot(pg) == before


# --- действия ---

def log(kb) -> list[tuple]:
    return kb.execute("SELECT action, agent, crystal, source, atom_id, detail FROM crystal_log ORDER BY id").fetchall()


def code(call) -> str:
    with pytest.raises(crystals.CrystalError) as e:
        call()
    return e.value.code


def test_create_and_rename(kb):
    made = crystals.create(kb, "  Работа ", agent=PERSON)
    assert made["name"] == "Работа" and made["main"] is False and made["atoms"] == 0
    work = uuid.UUID(made["id"])
    assert work.version == 7
    assert code(lambda: crystals.create(kb, "РАБОТА", agent=PERSON)) == "exists"   # без учёта регистра, и в кириллице
    assert crystals.rename(kb, work, "Работа и дом", agent=PERSON)["name"] == "Работа и дом"
    main = crystals.rename(kb, crystals.main_id(kb), "Личное", agent=PERSON)          # основной — тоже
    assert main["main"] is True and main["name"] == "Личное"
    assert code(lambda: crystals.rename(kb, work, "личное", agent=PERSON)) == "exists"
    for bad in ("", "   ", "a" * 81, "a​b", 5):
        assert code(lambda: crystals.create(kb, bad, agent=PERSON)) == "invalid"
    person = kb.execute("SELECT uid FROM person WHERE agent = %s", (PERSON,)).fetchone()[0]
    assert kb.execute("SELECT DISTINCT person FROM crystal_log").fetchall() == [(person,)]
    assert [(row[0], row[5]) for row in log(kb)] == [
        ("create", {"name": "Работа"}), ("rename", {"from": "Работа", "to": "Работа и дом"}),
        ("rename", {"from": "Основной", "to": "Личное"})]
    assert [c["name"] for c in crystals.listing(kb)] == ["Личное", "Работа и дом"]        # основной первым


def test_crystal_list_counts_only_library_records_visible_to_the_agent(kb):
    from amemo import visibility

    main = crystals.main_id(kb)
    crystals.create(kb, "Закрытый", agent=PERSON)
    written = records.commit(kb, [
        Item("atom", {"kind": "document", "label": {"ru": "План работ"}}),  # без bib — обычная запись
        Item("atom", {"kind": "document", "label": {"ru": "Отчёт"}, "bib": {"type": "report", "title": "Отчёт"}}),
        Item("atom", {"kind": "fact", "label": {"ru": "Личное"}, "scope": {"visibility": "private"}}),
    ], agent=PERSON)
    away = atom(kb, "Убранная")
    records.set_status(kb, "atom", uuid.UUID(away[4:]), "deprecated", agent=PERSON)
    own = api.crystal_list(kb)["crystals"][0]
    assert (own["atoms"], own["atoms_all"]) == (2, 4)
    with visibility.using([main]):
        [listed] = api.crystal_list(kb)["crystals"]
        assert listed["id"] == str(main)
        assert listed["atoms"] == api.folder_tree(kb, crystal=main, author="library")["total"] == 1
        assert "atoms_all" not in listed
    with visibility.using([main], atoms=[rev.record_id for rev in written.revisions[1:]]):
        [selected] = api.crystal_list(kb)["crystals"]
        assert selected["atoms"] == 0 and "atoms_all" not in selected


def test_move_atoms_logs_a_row_per_moved_atom(kb):
    a, b = atom(kb, "Анкер М10"), atom(kb, "Анкер М12")
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    moved = crystals.move(kb, work, [a, b, a], agent=PERSON)
    assert [(m["ref"], m["moved"]) for m in moved] == [(a, True), (b, True)]
    assert {crystal_of(kb, a), crystal_of(kb, b)} == {work}
    assert crystals.move(kb, work, [a], agent=PERSON)[0]["moved"] is False          # уже там — без строки журнала
    main = crystals.main_id(kb)
    assert [row[:5] for row in log(kb)[1:]] == [("move", PERSON, work, main, uuid.UUID(r[4:])) for r in sorted([a, b])]
    assert crystals.get(kb, work)["atoms"] == 2


def test_merge_moves_every_atom_and_retires_the_source(kb):
    a, b = atom(kb, "Анкер М10"), atom(kb, "Анкер М12")
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    home = uuid.UUID(crystals.create(kb, "Дом", agent=PERSON)["id"])
    crystals.move(kb, work, [a, b], agent=PERSON)
    records.set_status(kb, "atom", uuid.UUID(b[4:]), "deprecated", agent=PERSON)        # убранная тоже переезжает
    before = crystals.get(kb, work)
    assert (before["atoms"], before["atoms_all"]) == (1, 2)
    done = crystals.merge(kb, work, home, agent=PERSON)
    assert done["from"] == str(work) and done["into"]["id"] == str(home) and done["atoms"] == 2
    assert {crystal_of(kb, a), crystal_of(kb, b)} == {home}
    retired, into = kb.execute("SELECT retired_at, merged_into FROM crystal WHERE id = %s", (work,)).fetchone()
    assert retired is not None and into == home
    rows = log(kb)
    assert [r[0] for r in rows[-3:]] == ["move", "move", "merge"]
    assert rows[-1][2:4] == (home, work) and rows[-1][5] == {"atoms": 2}
    assert [c["name"] for c in crystals.listing(kb)] == ["Основной", "Дом"]
    assert crystals.create(kb, "Работа", agent=PERSON)["name"] == "Работа"      # имя влитого свободно


def test_refusals(kb):
    a = atom(kb, "Анкер М10")
    main = crystals.main_id(kb)
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    home = uuid.UUID(crystals.create(kb, "Дом", agent=PERSON)["id"])
    crystals.merge(kb, work, home, agent=PERSON)
    assert code(lambda: crystals.merge(kb, main, home, agent=PERSON)) == "main"
    assert code(lambda: crystals.move(kb, work, [a], agent=PERSON)) == "retired"          # в закрытый
    assert code(lambda: crystals.merge(kb, home, work, agent=PERSON)) == "retired"
    assert code(lambda: crystals.rename(kb, work, "Снова", agent=PERSON)) == "retired"
    assert code(lambda: crystals.merge(kb, home, home, agent=PERSON)) == "invalid"
    assert code(lambda: crystals.rename(kb, "not-a-uuid", "X", agent=PERSON)) == "invalid"
    assert code(lambda: crystals.get(kb, uuid.uuid4())) == "not_found"
    assert crystal_of(kb, a) == main


def test_a_crystal_without_the_kind_of_a_record_takes_neither_it_nor_its_neighbours(kb):
    """The refusal names the crystal and the kind, by the words of the crystal the record leaves."""
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    doc = schema(kb, work)
    doc["concepts"].append({"scheme": "kind", "code": "round", "family": "work", "label": {"ru": "обход"}})
    install(kb, work, uploaded(doc))
    walk = records.commit(kb, [Item("atom", {"kind": "round", "label": {"ru": "Обход мачты"}})], agent=MODEL,
                          crystal=work)
    refs = [f"atm:{walk.revisions[0].record_id}", atom(kb, "Анкер М10", crystal=work)]
    before = snapshot(kb)
    for move in (lambda: crystals.move(kb, crystals.main_id(kb), refs, agent=PERSON),
                 lambda: crystals.merge(kb, work, crystals.main_id(kb), agent=PERSON)):
        with pytest.raises(crystals.CrystalError) as e:
            move()
        assert e.value.code == "kind_missing"
        assert e.value.extra == {"crystal": "Основной", "kind": "round", "kind_label": {"ru": "обход"}, "own": True}
    assert snapshot(kb) == before
    assert crystals.move(kb, crystals.main_id(kb), refs[1:], agent=PERSON)[0]["moved"] is True


# --- новая запись в кристалле ---

def note(label: str) -> list[dict]:
    return [{"target": "atom", "payload": note_body("@n", kind="note", body={"ru": label}, basis="author",
                                                    sources=None)}]


def test_a_new_record_goes_to_the_given_crystal(kb, store, docs, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    ref = atom(kb, "Анкер М10", crystal=work)
    assert crystal_of(kb, ref) == work
    edit = {"kind": "fact", "label": {"ru": "Анкер М10 (правка)"}, "summary_plain": {"ru": "Правка"}}
    records.commit(kb, [Item("atom", edit, record_id=uuid.UUID(ref[4:]))], agent=MODEL)
    assert crystal_of(kb, ref) == work                                     # правка не переносит
    done = api.submit(kb, store, docs, agent=PERSON, crystal=str(work), proposals=note("Заметка"))
    assert crystal_of(kb, done["records"][0]["ref"]) == work
    assert crystal_of(kb, api.submit(kb, store, docs, agent=PERSON, proposals=note("Вторая"))["records"][0]["ref"]) \
        == crystals.main_id(kb)
    home = uuid.UUID(crystals.create(kb, "Дом", agent=PERSON)["id"])
    crystals.merge(kb, work, home, agent=PERSON)
    assert code(lambda: atom(kb, "В закрытый", crystal=work)) == "retired"
    assert code(lambda: api.submit(kb, store, docs, agent=PERSON, crystal=str(work), proposals=note("Ещё"))) \
        == "retired"
    assert code(lambda: api.submit(kb, store, docs, agent=PERSON, crystal=str(uuid.uuid4()),
                                   proposals=note("Ещё"))) == "not_found"
    with pytest.raises(api.BadRequest):
        api.submit(kb, store, docs, agent=PERSON, crystal="work", proposals=note("Ещё"))


# --- кристалл в ответах ---

def test_answers_name_the_crystal_of_the_record(kb):
    work = crystals.create(kb, "Работа", agent=PERSON)
    ref = atom(kb, "Анкер М10", crystal=uuid.UUID(work["id"]))
    other = atom(kb, "Анкер М12")
    place, main = {"id": work["id"], "name": "Работа"}, {"id": str(crystals.main_id(kb)), "name": "Основной"}
    assert {i["ref"]: i["crystal"] for i in api.record_list(kb)["items"]} == {ref: place, other: main}
    assert api.record(kb, ref)["crystal"] == place
    hits = api.search(kb, "Анкер", agent=MODEL)["items"]
    assert {h["ref"]: h["crystal"] for h in hits} == {ref: place, other: main}
    assert {n["ref"]: n["crystal"] for n in api.graph(kb, limit="all")["nodes"]} == {ref: place, other: main}


# --- фильтр crystal: по тесту на путь чтения ---

@pytest.fixture
def two(kb):
    """Атом основного кристалла и атом «Работы» со связью между ними."""
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    here = atom(kb, "Анкер М10 держит кронштейн")
    there = atom(kb, "Анкер М12 держит консоль", crystal=work)
    records.commit(kb, [], [{"rel": "see_also", "src": here, "dst": there}], agent=MODEL)
    return {"main": crystals.main_id(kb), "work": work, "here": here, "there": there}


def test_search_filter(kb, two):
    def refs(**kw):
        return {h["ref"] for h in api.search(kb, "Анкер", agent=MODEL, **kw)["items"]}
    assert refs(crystal=str(two["work"])) == {two["there"]}
    assert refs(crystal=str(two["main"])) == {two["here"]}
    assert refs() == {two["here"], two["there"]}


def test_similar_filter(kb, two):
    def refs(**kw):
        return {h["ref"] for h in api.similar(kb, agent=MODEL, q="Анкер держит", **kw)["items"]}
    assert refs(crystal=str(two["work"])) == {two["there"]}
    assert refs() == {two["here"], two["there"]}


def test_record_list_filter(kb, two):
    page = api.record_list(kb, crystal=str(two["work"]))
    assert [i["ref"] for i in page["items"]] == [two["there"]] and page["total"] == 1
    assert {i["ref"] for i in api.record_list(kb)["items"]} == {two["here"], two["there"]}


def test_graph_filter(kb, two):
    """С фильтром — узлы кристалла и без ребра к другому; без фильтра — оба узла и связь между кристаллами."""
    one = api.graph(kb, limit="all", crystal=str(two["main"]))
    assert [n["ref"] for n in one["nodes"]] == [two["here"]] and one["edges"] == []
    near = api.graph(kb, two["here"], crystal=str(two["main"]))
    assert [n["ref"] for n in near["nodes"]] == [two["here"]] and near["edges"] == []
    every = api.graph(kb, limit="all")
    assert {n["ref"] for n in every["nodes"]} == {two["here"], two["there"]}
    assert [{e["src"], e["dst"]} for e in every["edges"]] == [{two["here"], two["there"]}]
    assert {n["ref"] for n in api.graph(kb, two["here"])["nodes"]} == {two["here"], two["there"]}


def test_changes_filter(kb, two):
    def refs(**kw):
        return {e.get("ref") for e in api.changes(kb, **kw)["events"]}
    assert refs(crystal=str(two["work"])) == {two["there"]}            # связь между кристаллами — не здесь
    assert refs(crystal=str(two["main"])) == {two["here"]}
    assert refs() == {two["here"], two["there"]}
    assert "link_created" in {e["type"] for e in api.changes(kb)["events"]}
    assert "link_created" not in {e["type"] for e in api.changes(kb, crystal=str(two["main"]))["events"]}


def test_filter_value_is_checked(kb):
    with pytest.raises(api.BadRequest):
        api.record_list(kb, crystal="work")
    assert code(lambda: api.search(kb, "Анкер", agent=MODEL, crystal=str(uuid.uuid4()))) == "not_found"


# --- одно имя у базы и основного кристалла ---

def test_renaming_the_main_crystal_renames_the_base(kb):
    main = crystals.main_id(kb)
    assert crystals.rename(kb, main, "Мастерская", agent=PERSON)["name"] == "Мастерская"
    assert db.base_name(kb) == "Мастерская" == api.base(kb)["name"]
    assert crystals.listing(kb)[0]["name"] == "Мастерская"
    work = uuid.UUID(crystals.create(kb, "Работа", agent=PERSON)["id"])
    crystals.rename(kb, work, "Работа и дом", agent=PERSON)
    assert db.base_name(kb) == "Мастерская"                              # другой кристалл имя базы не трогает


def test_renaming_the_base_renames_the_main_crystal(kb):
    assert db.set_base_name(kb, "  Метеоплощадка ") == "Метеоплощадка"
    assert crystals.get(kb, crystals.main_id(kb))["name"] == "Метеоплощадка"
    assert api.base_rename(kb, "Площадка", agent=PERSON)["name"] == "Площадка"
    assert crystals.get(kb, crystals.main_id(kb))["name"] == "Площадка" == db.base_name(kb)
    assert log(kb)[-1][0] == "rename" and log(kb)[-1][5] == {"from": "Метеоплощадка", "to": "Площадка"}
    crystals.create(kb, "Работа", agent=PERSON)
    assert code(lambda: api.base_rename(kb, "работа", agent=PERSON)) == "exists"   # имя другого кристалла
    assert code(lambda: db.set_base_name(kb, "РАБОТА")) == "exists"
    assert db.base_name(kb) == "Площадка"
    for bad in ("a" * 81, " ", "a​b"):                                # одно правило имени
        with pytest.raises(db.BaseNameError):
            db.set_base_name(kb, bad)
        assert code(lambda: crystals.rename(kb, crystals.main_id(kb), bad, agent=PERSON)) == "invalid"
    assert db.set_base_name(kb, "a" * 80) == "a" * 80


def test_names_that_differ_after_the_upgrade_meet_on_the_next_rename(kb):
    """База, у которой после 0032 имена разошлись: подготовка их не сводит, а следующее переименование — сводит
    (переименование основного кристалла тем же именем тоже)."""
    main = crystals.main_id(kb)
    kb.execute("UPDATE crystal SET name = 'Кристалл' WHERE id = %s", (main,))
    kb.execute("INSERT INTO meta (key, value) VALUES ('base_name', '\"База\"') "
               "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value")
    db.prepare(kb)
    assert (db.base_name(kb), crystals.get(kb, main)["name"]) == ("База", "Кристалл")
    crystals.rename(kb, main, "Кристалл", agent=PERSON)
    assert db.base_name(kb) == "Кристалл"
