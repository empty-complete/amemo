"""Пакет «Мои виды» в базе (подпроект 4, часть 4d, задача 18; спецификация разд. 6a.3).

Свои виды — понятия origin = 'mine', шаблоны в template и template_active, версии пакета mine в pack.
Всё — на настоящей базе (PostgreSQL 18)."""
import os
from pathlib import Path

import pytest
import yaml

from ontology_support import activate_library, release_a19

from amemo import check, db, forms, mine
from amemo.model_v1 import Concept, Template
from amemo.ontology import own, registry

PACKS = Path(__file__).with_name("packs")
PERSON = "person:ann"
MODEL = "model:bot"


def draft(**extra) -> dict:
    """Черновик вида атома: о чём (обязательно), величина массы, период, теги."""
    return {"label": {"ru": "Взвешивание", "en": "Weighing"}, "target": "atom", "family": "source",
            "description": {"ru": "Масса изделия на дату."},
            "form": [
                {"key": "about", "path": "about", "label": {"ru": "Что взвесили"}, "type": "object", "required": True},
                {"key": "mass", "path": "content.values[property=mass]", "label": {"ru": "Масса"},
                 "type": "quantity", "required": True, "property": "mass"},
                {"key": "valid", "path": "valid_from", "label": {"ru": "Когда"}, "type": "period"},
                {"key": "tags", "path": "tags", "label": {"ru": "Теги"}, "type": "tags"},
            ],
            "body": "wanted", "widgets": ["sources", "values_table"], **extra}


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_PACKS", str(PACKS / "quantities"))
    db.prepare(pg)
    return pg


def _versions(conn, code="weighing"):
    template = conn.execute("SELECT version FROM template_active WHERE code = %s", (code,)).fetchone()
    pack = conn.execute("SELECT version FROM pack WHERE name = 'mine' ORDER BY loaded_at DESC, version DESC "
                        "LIMIT 1").fetchone()
    return (template[0] if template else None), (pack[0] if pack else None)


def test_put_creates_kind_template_and_pack(kb, store, docs):
    view = mine.put(kb, "weighing", draft(), agent=PERSON)
    assert (view["code"], view["pack"], view["editable"], view["family"]) == ("weighing", "mine", True, "source")
    origin, data = kb.execute("SELECT origin, data FROM concept WHERE scheme = 'kind' AND code = 'weighing'").fetchone()
    assert origin == "mine" and data["family"] == "source" and data["label"]["ru"] == "Взвешивание"
    assert _versions(kb) == ("1.0.0", "0.0.1")
    body = kb.execute("SELECT body FROM template WHERE code = 'weighing'").fetchone()[0]
    assert {r["path"]: r.get("required", False) for r in body["fields"]} == {
        "about": True, "content.values": True, "valid_from": False, "valid_to": False}
    assert (body["ui"]["body"], body["ui"]["widgets"]) == ("wanted", ["sources", "values_table"])
    by = {f["key"]: f for f in view["form"]}
    assert (by["mass"]["type"], by["mass"]["unit"], by["mass"]["required"]) == ("quantity", "kg", True)
    assert (by["valid"]["type"], by["valid"]["label"]) == ("period", {"ru": "Когда"})
    assert by["about"]["required"] and by["about"]["label"] == {"ru": "Что взвесили"}
    # запись своего вида проходит те же проверки, что запись вида из пакета (без «о чём»: сущности в базе нет)
    mine.put(kb, "weighing", draft(form=draft()["form"][1:]), agent=PERSON)
    activate_library(kb)
    atom = {"kind": "weighing", "label": {"ru": "Кронштейн весит 2 кг"}, "summary_plain": {"ru": "Два килограмма."},
            "basis": "author", "content": {"values": [{"property": "mass", "amount": 2, "unit": "kg"}]}}
    done = check.submit(kb, store, docs, [check.Proposal("atom", atom)], agent=PERSON)
    assert done.state != "rejected", done.report["issues"]
    missing = check.submit(kb, store, docs, [check.Proposal("atom", {k: v for k, v in atom.items() if k != "content"})], agent=PERSON)
    assert missing.state == "rejected"                      # величина обязательна: правило content.values


def test_same_draft_changes_nothing_other_draft_bumps(kb):
    mine.put(kb, "weighing", draft(), agent=PERSON)
    mine.put(kb, "weighing", draft(), agent=PERSON)
    assert _versions(kb) == ("1.0.0", "0.0.1")
    view = mine.put(kb, "weighing", draft(body="none"), agent=PERSON)
    assert view["body"] == "none" and _versions(kb) == ("1.0.1", "0.0.2")
    assert {v for (v,) in kb.execute("SELECT version FROM template WHERE code = 'weighing'")} == {"1.0.0", "1.0.1"}
    mine.put(kb, "weighing", draft(label={"ru": "Вес"}), agent=PERSON)       # подпись вида — тоже правка
    assert _versions(kb) == ("1.0.2", "0.0.3")


@pytest.mark.parametrize("code", ["fact", "has_label", "object", "formula"])
def test_code_of_a_file_pack_is_taken(kb, code):
    """Код вида пакета-файла, код шаблона-интерфейса и коды двух видов из коробки заняты."""
    with pytest.raises(mine.MineError) as e:
        mine.put(kb, code, draft(), agent=PERSON)
    assert e.value.code == "exists" and _versions(kb) == (None, None)


def test_code_taken_in_the_other_scheme(kb):
    """Код своего вида не может совпасть с видом пакета, в том числе с видом-объектом: вид различают по коду."""
    with pytest.raises(mine.MineError) as e:
        mine.put(kb, "project", draft(), agent=PERSON)                       # project — вид-объект ядра
    # шаблон project 1.0.0 — у ядра; пакет mine не появился
    assert e.value.code == "exists" and _versions(kb, "project") == ("1.0.0", None)
    form = [{"key": "codes", "path": "codes", "label": {"ru": "Марки"}, "type": "tags"}]
    with pytest.raises(mine.MineError) as e:
        mine.put(kb, "fact", draft(target="entity", family="object", form=form), agent=PERSON)   # fact — вид атома
    assert e.value.code == "exists"


def test_two_quantities_keep_their_required_through_the_form(kb):
    """Обязательность каждой величины — в ui.fields: форма отдаёт её, повторное сохранение формы версий не меняет."""
    form = [{"key": "mass", "path": "content.values[property=mass]", "label": {"ru": "Масса"}, "type": "quantity",
             "required": True},
            {"key": "length", "path": "content.values[property=length]", "label": {"ru": "Длина"},
             "type": "quantity"}]
    view = mine.put(kb, "weighing", draft(form=form), agent=PERSON)
    assert {f["property"]: f["required"] for f in view["form"] if f["type"] == "quantity"} == {
        "mass": True, "length": False}
    body = kb.execute("SELECT body FROM template WHERE code = 'weighing'").fetchone()[0]
    assert {f["path"]: f.get("required") for f in body["ui"]["fields"] if "[property=" in f["path"]} == {
        "content.values[property=mass]": True, "content.values[property=length]": False}
    echo = {k: view[k] for k in mine.DRAFT_KEYS if k in view}
    again = mine.put(kb, "weighing", echo, agent=PERSON)
    assert _versions(kb) == ("1.0.0", "0.0.1") and again["form"] == view["form"]


def test_property_code_is_not_a_kind_code_clash(kb):
    """Код величины — другая схема: вид mass допустим, если шаблона и вида mass нет."""
    view = mine.put(kb, "mass", draft(), agent=PERSON)
    assert view["code"] == "mass"


@pytest.mark.parametrize("code", ["A", "x", "1abc", "has-dash", "a" * 65, ""])
def test_bad_code(kb, code):
    with pytest.raises(mine.MineError) as e:
        mine.put(kb, code, draft(), agent=PERSON)
    assert e.value.code == "invalid"


@pytest.mark.parametrize("change, path", [
    ({"form": [{"key": "x", "path": "scope", "label": {"ru": "Охват"}, "type": "text"}]}, "form[0].path"),
    ({"form": [{"key": "x", "path": "no_such_field", "label": {"ru": "Нет"}, "type": "text"}]}, "form[0].path"),
    ({"form": [{"key": "x", "path": "content.values[property=nope]", "label": {"ru": "Нет"}, "type": "quantity"}]},
     "form[0].path"),
    ({"form": [{"key": "x", "path": "tags", "label": {"ru": ""}, "type": "tags"}]}, "form[0].label"),
    ({"form": [{"key": "x", "path": "tags", "label": {"ru": "Т"}, "type": "colour"}]}, "form[0].type"),
    ({"label": {"ru": " ", "en": ""}}, "label"),
    ({"label": {"en": 1}}, "label.en"),
    ({"body": "maybe"}, "body"),
    ({"widgets": ["sources", "sources"]}, "widgets"),
    ({"start": {"ru": "а" * 20_001}}, "start.ru"),
    ({"start": "## Ход"}, "start"),
    # a name and a starting text go into every new record: nothing hidden may be in them, not even half a mark
    ({"start": {"ru": "Код ворот <private>1234</private>"}}, "start.ru"),
    ({"start": {"en": "Gate code <private>1234"}}, "start.en"),
    ({"label": {"ru": "Вес <private>мачты</private>"}}, "label.ru"),
    ({"label": {"ru": "Вес мачты</private>"}}, "label.ru"),
    ({"form": [{"key": "x", "path": "tags", "label": {"ru": "<private>Т</private>"}, "type": "tags"}]},
     "form[0].label.ru"),
    ({"form": [{"key": "x", "path": "tags", "label": {"ru": "<private>Т"}, "type": "tags"}]}, "form[0].label.ru"),
])
def test_draft_failing_the_check_is_invalid_with_issues(kb, change, path):
    with pytest.raises(mine.MineError) as e:
        mine.put(kb, "weighing", draft(**change), agent=PERSON)
    assert e.value.code == "invalid"
    assert path in [i["path"] for i in e.value.issues], e.value.issues
    assert all(i["severity"] == "violation" and i["ref"] == "weighing" for i in e.value.issues)
    assert _versions(kb) == (None, None)


def test_english_only_draft(kb):
    """Подписи только по-английски — свой вид для английской базы: у LangString нужен хотя бы один слот."""
    form = [{"key": "tags", "path": "tags", "label": {"en": "Tags"}, "hint": {"ru": " ", "en": "one word"},
             "type": "tags"}]
    view = mine.put(kb, "weighing", draft(label={"en": "Weighing"}, description={"en": "Mass on a date."}, form=form),
                    agent=PERSON)
    assert view["label"] == {"en": "Weighing"}
    tags = next(f for f in view["form"] if f["key"] == "tags")       # первым в форме — всегда «о чём»
    assert tags["label"] == {"en": "Tags"} and tags["hint"] == {"en": "one word"}


def test_accepted_kinds_must_exist(kb):
    """Проверка пакета вместе с пакетами-файлами: вид в accepts (устаревшее entity_classes — то же) — из словаря."""
    form = [{"key": "about", "path": "about", "label": {"ru": "О чём"}, "type": "object",
             "accepts": {"entity_classes": ["no_such_class"], "kinds": []}}]
    with pytest.raises(mine.MineError) as e:
        mine.put(kb, "weighing", draft(form=form), agent=PERSON)
    assert e.value.code == "invalid" and "no_such_class" in e.value.issues[0]["message"]


@pytest.mark.parametrize("target, family", [("atom", "thing"), ("atom", None)])
def test_family_by_target(kb, target, family):
    with pytest.raises(mine.MineError) as e:
        mine.put(kb, "weighing", draft(target=target, family=family, form=[]), agent=PERSON)
    assert e.value.code == "invalid" and "family" in [i["path"] for i in e.value.issues]


def test_object_kind(kb):
    """Свой вид-объект — вид атома семьи object: шаблон расширяет object (подпись без пояснения и источника)."""
    form = [{"key": "codes", "path": "codes", "label": {"ru": "Марки"}, "type": "tags"}]
    view = mine.put(kb, "rig", draft(family="object", form=form, widgets=["children"]), agent=PERSON)
    assert (view["target"], view["family"], view["editable"]) == ("atom", "object", True)
    assert kb.execute("SELECT origin FROM concept WHERE scheme = 'kind' AND code = 'rig'").fetchone() == ("mine",)
    assert mine._active(kb)["rig"]["extends"] == ["object"]


def test_legacy_entity_draft_is_an_object_kind(kb):
    """Устаревший черновик target entity (до 0.3.0) — вид атома семьи object."""
    form = [{"key": "codes", "path": "codes", "label": {"ru": "Марки"}, "type": "tags"}]
    view = mine.put(kb, "rig", draft(target="entity", family="object", form=form, widgets=["children"]), agent=PERSON)
    assert (view["target"], view["family"]) == ("atom", "object")
    assert mine._active(kb)["rig"]["target"] == "atom"


def test_delete(kb, store, docs):
    mine.put(kb, "weighing", draft(form=draft()["form"][1:]), agent=PERSON)
    activate_library(kb)
    atom = {"kind": "weighing", "label": {"ru": "Кронштейн весит 2 кг"}, "summary_plain": {"ru": "Два килограмма."},
            "basis": "author", "content": {"values": [{"property": "mass", "amount": 2, "unit": "kg"}]}}
    assert check.submit(kb, store, docs, [check.Proposal("atom", atom)], agent=PERSON).state != "rejected"
    with pytest.raises(mine.MineError) as e:
        mine.delete(kb, "weighing", agent=PERSON)
    assert e.value.code == "in_use"
    mine.put(kb, "spare", draft(), agent=PERSON)
    assert _versions(kb, "spare") == ("1.0.0", "0.0.2")
    mine.delete(kb, "spare", agent=PERSON)
    assert _versions(kb, "spare") == (None, "0.0.3")
    assert kb.execute("SELECT count(*) FROM concept WHERE code = 'spare'").fetchone()[0] == 0
    assert kb.execute("SELECT count(*) FROM template WHERE code = 'spare'").fetchone()[0] == 1   # старая версия
    assert [t["code"] for t in mine.templates(kb)] == ["weighing"]
    with pytest.raises(mine.MineError) as e:
        mine.delete(kb, "spare", agent=PERSON)
    assert e.value.code == "not_found"
    with pytest.raises(mine.MineError) as e:          # вид пакета-файла — не свой
        mine.delete(kb, "fact", agent=PERSON)
    assert e.value.code == "not_found"
    # заново после удаления — следующая версия шаблона, а не повтор 1.0.0
    mine.put(kb, "spare", draft(body="none"), agent=PERSON)
    assert _versions(kb, "spare")[0] == "1.0.1"


def test_my_kinds_survive_prepare(kb):
    mine.put(kb, "weighing", draft(), agent=PERSON)
    mine.put(kb, "weighing", draft(body="none"), agent=PERSON)
    db.prepare(kb)
    db.prepare(kb)
    assert _versions(kb) == ("1.0.1", "0.0.2")
    assert kb.execute("SELECT origin FROM concept WHERE scheme = 'kind' AND code = 'weighing'").fetchone() == ("mine",)
    [view] = forms.views(kb, target="atom", code="weighing", library=True)
    assert view["editable"] and view["body"] == "none"
    pack = mine.as_pack(kb)
    assert (pack.name, pack.version, [t.code for t in pack.templates]) == ("mine", "0.0.2", ["weighing"])


def test_file_pack_with_the_code_of_my_kind_is_refused(kb, tmp_path, monkeypatch):
    mine.put(kb, "weighing", draft(), agent=PERSON)
    root = tmp_path / "later"
    (root / "vocab").mkdir(parents=True)
    (root / "pack.yaml").write_text("name: later\nversion: 1.0.0\n", encoding="utf-8")
    (root / "vocab" / "kind.yaml").write_text(yaml.safe_dump(
        {"scheme": "kind", "concepts": [{"code": "weighing", "label": {"ru": "взвешивание"}}]}, allow_unicode=True),
        encoding="utf-8")
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(root)]))
    with pytest.raises(db.MigrationError, match="weighing"):
        db.prepare(kb)
    assert kb.execute("SELECT origin FROM concept WHERE scheme = 'kind' AND code = 'weighing'").fetchone() == ("mine",)


def test_model_cannot_put_or_delete(kb):
    with pytest.raises(mine.MineError) as e:
        mine.put(kb, "weighing", draft(), agent=MODEL)
    assert e.value.code == "forbidden"
    mine.put(kb, "weighing", draft(), agent=PERSON)
    with pytest.raises(mine.MineError) as e:
        mine.delete(kb, "weighing", agent=MODEL)
    assert e.value.code == "forbidden"
    assert _versions(kb) == ("1.0.0", "0.0.1")


def _pack_copy(tmp_path, src: Path, version: str, drop: str) -> Path:
    """Копия тестового пакета с новой версией и без понятия drop."""
    root = tmp_path / src.name
    for file in src.rglob("*.yaml"):
        target = root / file.relative_to(src)
        target.parent.mkdir(parents=True, exist_ok=True)
        data = yaml.safe_load(file.read_text(encoding="utf-8"))
        if file.name == "pack.yaml":
            data["version"] = version
        elif isinstance(data, dict) and "concepts" in data:
            data["concepts"] = [c for c in data["concepts"] if c["code"] != drop]
        target.write_text(yaml.safe_dump(data, allow_unicode=True), encoding="utf-8")
    return root


def test_file_pack_losing_a_property_of_my_kind_is_refused(kb, tmp_path, monkeypatch):
    """Из пакета-файла исчезла величина, на которую ссылается свой вид: понятная ошибка с кодом вида."""
    mine.put(kb, "weighing", draft(), agent=PERSON)
    monkeypatch.setenv("AMEMO_PACKS", str(_pack_copy(tmp_path, PACKS / "quantities", "1.0.1", "mass")))
    with pytest.raises(db.MigrationError, match="own kind weighing") as e:
        db.prepare(kb)
    assert "mass" in str(e.value)
    # всё откатилось: величина и свой вид на месте
    assert kb.execute("SELECT count(*) FROM concept WHERE scheme = 'property' AND code = 'mass'").fetchone()[0] == 1
    assert _versions(kb) == ("1.0.0", "0.0.1")


def test_file_pack_losing_a_class_of_my_kind_is_refused(kb, tmp_path, monkeypatch):
    """Вид-объект из accepts своего вида исчез вместе с пакетом-файлом — та же ошибка, а не тихий пропуск."""
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(PACKS / "ontology")]))
    db.prepare(kb)
    form = [{"key": "about", "path": "about", "label": {"ru": "Датчик"}, "type": "object",
             "accepts": {"entity_classes": ["sensor"], "kinds": []}}]
    mine.put(kb, "gauge_reading", draft(form=form), agent=PERSON)
    monkeypatch.setenv("AMEMO_PACKS", str(PACKS / "quantities"))
    with pytest.raises(db.MigrationError, match="own kind gauge_reading") as e:
        db.prepare(kb)
    assert "sensor" in str(e.value)
    assert kb.execute("SELECT origin FROM concept WHERE scheme = 'kind' AND code = 'sensor'").fetchone() == (
        "ontology",)


def test_file_pack_named_mine_is_refused(kb, tmp_path, monkeypatch):
    root = tmp_path / "mine"
    root.mkdir()
    (root / "pack.yaml").write_text("name: mine\nversion: 9.0.0\n", encoding="utf-8")
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(root)]))
    with pytest.raises(db.MigrationError, match="mine"):
        db.prepare(kb)


def test_write_pack_and_read_it_back(kb, tmp_path):
    """Пакет mine на диске — обычный пакет: читается packs.load_pack, свои виды — те же."""
    mine.put(kb, "weighing", draft(), agent=PERSON)
    form = [{"key": "codes", "path": "codes", "label": {"ru": "Марки"}, "type": "tags"}]
    mine.put(kb, "rig", draft(family="object", form=form, widgets=["children"]), agent=PERSON)
    pack = mine.write_pack(kb, tmp_path / "mine")
    assert (tmp_path / "mine" / "pack.yaml").is_file() and (tmp_path / "mine" / "templates" / "weighing.yaml").is_file()
    assert {p.name for p in (tmp_path / "mine" / "vocab").iterdir()} == {"kind.yaml"}
    kinds = mine.read_pack(tmp_path / "mine")
    assert [c.code for c, _ in kinds] == ["rig", "weighing"]           # виды-объекты — первыми
    assert {t.code: t.model_dump(mode="json", exclude_none=True) for _, t in kinds} == {
        t.code: t.model_dump(mode="json", exclude_none=True) for t in pack.templates}
    assert mine.compare(kb, kinds) == ([], [])


def test_adopt_adds_missing_kinds_and_refuses_other_content(kb, pg2, tmp_path):
    mine.put(kb, "weighing", draft(), agent=PERSON)
    mine.write_pack(kb, tmp_path / "mine")
    kinds = mine.read_pack(tmp_path / "mine")
    db.prepare(pg2)
    with pytest.raises(mine.MineError) as e:
        mine.adopt(pg2, kinds, agent=MODEL)
    assert e.value.code == "forbidden"
    assert mine.adopt(pg2, kinds, agent=PERSON) == ["weighing"]
    assert _versions(pg2) == ("1.0.0", "0.0.1")
    assert mine.adopt(pg2, kinds, agent=PERSON) == []                 # повтор ничего не меняет
    mine.put(pg2, "weighing", draft(body="none"), agent=PERSON)
    new, collisions = mine.compare(pg2, kinds)
    assert new == [] and len(collisions) == 1 and "weighing" in collisions[0]
    with pytest.raises(mine.MineError) as e:
        mine.adopt(pg2, kinds, agent=PERSON)
    assert e.value.code == "exists"


# --- свои текстовые свойства (qualifiers[property=X] с кодом не из словаря) ---

def inspection(*fields) -> dict:
    """Черновик вида «Обход»: свои текстовые свойства (по умолчанию — «Что нашли»)."""
    form = list(fields) or [{"key": "what_found", "path": "qualifiers[property=what_found]",
                             "label": {"ru": "Что нашли", "en": "Found"}, "type": "text"}]
    return {"label": {"ru": "Обход"}, "target": "atom", "family": "work", "form": form,
            "body": "wanted", "widgets": ["sources"]}


def _prop(conn, code="what_found"):
    return conn.execute("SELECT origin, data FROM concept WHERE scheme = 'property' AND code = %s", (code,)).fetchone()


def _walk(label: str, found: str) -> dict:
    return {"kind": "inspection", "label": {"ru": label}, "summary_plain": {"ru": label}, "basis": "author",
            "qualifiers": [{"property": "what_found", "value_text": found}]}


def test_text_property_of_my_kind_is_created_and_records_pass(kb, store, docs):
    view = mine.put(kb, "inspection", inspection(), agent=PERSON)
    origin, data = _prop(kb)
    assert origin == "mine" and data["label"] == {"ru": "Что нашли", "en": "Found"} and "unit" not in data
    assert [f["label"] for f in view["form"] if f["key"] == "what_found"] == [{"ru": "Что нашли", "en": "Found"}]
    assert registry.concept(kb, None, "property", "what_found")       # and the crystal knows it at once
    done = check.submit(kb, store, docs, [check.Proposal("atom", _walk("Обход 10 ноября", "растяжка ослабла"))],
                        agent=PERSON)
    assert done.state != "rejected", done.report["issues"]
    assert "unknown_property" not in {i["code"] for i in done.report["issues"]}
    # величина с единицей — только из словаря: своей content.values[property=X] не бывает
    quantity = {"key": "depth", "path": "content.values[property=depth]", "label": {"ru": "Глубина"},
                "type": "quantity"}
    with pytest.raises(mine.MineError) as e:
        mine.put(kb, "digging", inspection(quantity), agent=PERSON)
    assert e.value.code == "invalid" and "depth" in e.value.issues[0]["message"]


def test_second_put_with_my_property_changes_nothing(kb):
    mine.put(kb, "inspection", inspection(), agent=PERSON)
    before = _versions(kb, "inspection")
    mine.put(kb, "inspection", inspection(), agent=PERSON)
    assert _versions(kb, "inspection") == before
    assert kb.execute("SELECT count(*) FROM concept WHERE scheme = 'property' AND origin = 'mine'").fetchone()[0] == 1


def test_existing_property_is_used_not_created(kb):
    field = {"key": "mass", "path": "qualifiers[property=mass]", "label": {"ru": "Масса словами"}, "type": "text"}
    mine.put(kb, "inspection", inspection(field), agent=PERSON)
    assert _prop(kb, "mass")[0] == "quantities"                       # величина пакета-файла осталась его
    assert kb.execute("SELECT count(*) FROM concept WHERE origin = 'mine' AND scheme = 'property'").fetchone()[0] == 0


def test_my_property_goes_with_the_last_kind_but_stays_in_records(kb, store, docs):
    mine.put(kb, "inspection", inspection(), agent=PERSON)
    mine.delete(kb, "inspection", agent=PERSON)
    assert _prop(kb) is None                                          # вид удалён — свойство ушло с ним
    # правка убрала поле: свойство уходит, если его нет в записях
    tags = {"key": "tags", "path": "tags", "label": {"ru": "Теги"}, "type": "tags"}
    mine.put(kb, "inspection", inspection(), agent=PERSON)
    mine.put(kb, "inspection", inspection(tags), agent=PERSON)
    assert _prop(kb) is None
    # а запись со свойством его держит
    mine.put(kb, "inspection", inspection(), agent=PERSON)
    activate_library(kb)
    assert check.submit(kb, store, docs, [check.Proposal("atom", _walk("Обход", "всё в порядке"))],
                        agent=PERSON).state != "rejected"
    mine.put(kb, "inspection", inspection(tags), agent=PERSON)
    assert _prop(kb)[0] == "mine"


def test_file_pack_bringing_my_property_is_refused(kb, tmp_path, monkeypatch):
    mine.put(kb, "inspection", inspection(), agent=PERSON)
    root = tmp_path / "later"
    (root / "vocab").mkdir(parents=True)
    (root / "pack.yaml").write_text("name: later\nversion: 1.0.0\n", encoding="utf-8")
    (root / "vocab" / "property.yaml").write_text(yaml.safe_dump(
        {"scheme": "property", "concepts": [{"code": "what_found", "label": {"ru": "находка"}}]}, allow_unicode=True),
        encoding="utf-8")
    monkeypatch.setenv("AMEMO_PACKS", os.pathsep.join([str(PACKS / "quantities"), str(root)]))
    with pytest.raises(db.MigrationError, match="what_found"):
        db.prepare(kb)
    assert _prop(kb)[0] == "mine"


def test_bundle_with_my_property_lands_in_a_clean_base(kb, pg2, tmp_path):
    mine.put(kb, "inspection", inspection(), agent=PERSON)
    mine.write_pack(kb, tmp_path / "mine")
    vocab = yaml.safe_load((tmp_path / "mine" / "vocab" / "property.yaml").read_text(encoding="utf-8"))
    assert [c["code"] for c in vocab["concepts"]] == ["what_found"]
    kinds = mine.read_pack(tmp_path / "mine")
    assert [c.code for c, _ in kinds] == ["inspection"]               # свойство едет без шаблона, вид — с ним
    db.prepare(pg2)
    assert mine.adopt(pg2, kinds, agent=PERSON) == ["inspection"]
    origin, data = _prop(pg2)
    assert origin == "mine" and data["label"]["ru"] == "Что нашли"
    db.prepare(pg2)                                                   # и переживает пересборку
    assert _prop(pg2)[0] == "mine"


def test_a_live_link_keeps_my_property(kb, store, docs):
    """Свойство mine держит и действующая связь с qualifiers: удаление вида его не убирает."""
    mine.put(kb, "inspection", inspection(), agent=PERSON)

    activate_library(kb)

    def note(ref: str) -> dict:
        return {"ref": ref, "kind": "note", "label": {"ru": f"Заметка {ref}"}, "summary_plain": {"ru": "Заметка."},
                "body": {"ru": "Текст."}, "basis": "author"}

    link = {"rel": "see_also", "src": "@a", "dst": "@b",
            "qualifiers": [{"property": "what_found", "value_text": "одно и то же место"}]}
    done = check.submit(kb, store, docs, [check.Proposal("atom", note("@a")), check.Proposal("atom", note("@b"))],
                        [link], agent=PERSON)
    assert done.state != "rejected", done.report["issues"]
    mine.delete(kb, "inspection", agent=PERSON)
    assert _prop(kb)[0] == "mine"


def test_model_cannot_bring_my_property_by_import(kb, pg2, tmp_path):
    """Новое свойство заводит только человек: импорт подборки от модели — отказ, свойства нет."""
    mine.put(kb, "inspection", inspection(), agent=PERSON)
    mine.write_pack(kb, tmp_path / "mine")
    kinds = mine.read_pack(tmp_path / "mine")
    db.prepare(pg2)
    with pytest.raises(mine.MineError) as e:
        mine.adopt(pg2, kinds, agent=MODEL)
    assert e.value.code == "forbidden"
    assert _prop(pg2) is None


# --- a save over a stored kind: what the draft does not say stays ---

RICH = {
    "code": "weighing", "version": "1.0.0", "target": "atom", "applies_to": "weighing", "extends": ["note"],
    "description": {"ru": "Масса изделия на дату."}, "high_risk": ["always"],
    "fields": [
        {"path": "about", "required": True, "kinds": ["artifact"], "severity": "warning",
         "message": {"ru": "Не сказано, что взвесили."}},
        {"path": "tags", "min_count": 2, "severity": "info"},
        {"path": "content.values[].unit", "ucum": True, "severity": "warning"},
        {"path": "sources[].selectors", "required": True, "selector_types": ["page"], "skip_if_set": "basis"},
    ],
    "links": {"allowed": ["see_also", "about"],
              "required": [{"rel": "see_also", "to_kinds": ["note"], "severity": "warning"}]},
    "parameters": [{"property": "mass", "required": True}],
    "ui": {"body": "wanted", "widgets": ["sources"], "style": {"font": "mono"},
           "fields": [{"path": "about", "label": {"ru": "Что взвесили"}, "type": "object"}]},
}


def _adopt(conn, template: dict, **concept) -> dict:
    """An own kind that came with a bundle: its template says what no draft can. The view the settings read."""
    data = {"scheme": "kind", "code": template["code"], "label": {"ru": "Взвешивание"}, "family": "source", **concept}
    mine.adopt(conn, [(Concept.model_validate(data), Template.model_validate(template))], agent=PERSON)
    [view] = forms.views(conn, code=template["code"], library=True)
    return view


def sent_back(view: dict, **changes) -> dict:
    """What the settings send: the kind as they read it, with these changes."""
    return {k: view[k] for k in mine.DRAFT_KEYS if k in view} | changes


def _stored(conn, code="weighing") -> tuple[dict, dict]:
    kind = own.kinds(conn, code)[code]
    return kind.concept, {**kind.template, "version": ""}


def test_a_save_keeps_every_rule_the_draft_cannot_say(kb):
    text = RICH["description"]
    view = _adopt(kb, RICH, naming="none", broader="fact", definition=text)
    concept, template = _stored(kb)
    renamed = {"ru": "Контрольное взвешивание"}
    view = mine.put(kb, "weighing", sent_back(view, label=renamed), agent=PERSON)
    assert _stored(kb) == ({**concept, "label": renamed}, template)
    # a tick taken off takes nothing else: the words of the rule and the kinds it accepts stay
    form = [{**f, "required": False} if f["key"] == "about" else f for f in view["form"]]
    view = mine.put(kb, "weighing", sent_back(view, form=form), agent=PERSON)
    about, *others = template["fields"]
    assert _stored(kb)[1]["fields"] == [{k: v for k, v in about.items() if k != "required"}, *others]
    # a line taken out of the form goes with its rule, what the form never shows stays
    form = [f for f in view["form"] if f["key"] != "about"]
    mine.put(kb, "weighing", sent_back(view, form=form), agent=PERSON)
    left = _stored(kb)[1]
    assert left["fields"] == others and "fields" not in left["ui"]


def test_a_save_keeps_the_kinds_a_line_accepts_and_the_family_of_a_thing(kb):
    """The kinds came under their name of before 0.3.0 (entity_classes)."""
    about = {"key": "about", "path": "about", "label": {"ru": "Часть чего"}, "type": "object",
             "accepts": {"entity_classes": ["artifact"], "kinds": []}}
    view = mine.put(kb, "rig", draft(family="object", form=[about]), agent=PERSON)
    concept, template = _stored(kb, "rig")
    assert template["fields"] == [{"path": "about", "kinds": ["artifact"]}] and template["extends"] == ["object"]
    mine.put(kb, "rig", sent_back(view, label={"ru": "Мачта"}), agent=PERSON)
    assert _stored(kb, "rig") == ({**concept, "label": {"ru": "Мачта"}}, template)


def test_the_starting_text_stays_until_it_is_taken_out(kb):
    start = {"ru": "\n  \n## Ход осмотра\n\n- мачта\n  \n"}
    view = mine.put(kb, "inspection", {**inspection(), "start": start}, agent=PERSON)
    assert view["start"] == {"ru": "## Ход осмотра\n\n- мачта"}
    rules, fields = _stored(kb, "inspection")[1]["fields"], _stored(kb, "inspection")[1]["ui"]["fields"]
    assert {"path": "body"} in rules and {"path": "body", "hint": view["start"]} in fields
    # the same text, and no word about the text, change nothing
    mine.put(kb, "inspection", {**inspection(), "start": start}, agent=PERSON)
    assert mine.put(kb, "inspection", inspection(), agent=PERSON)["start"] == view["start"]
    assert _versions(kb, "inspection") == ("1.0.0", "0.0.1")
    view = mine.put(kb, "inspection", sent_back(view, start={"ru": "## Ход"}), agent=PERSON)      # the text alone
    assert _versions(kb, "inspection") == ("1.0.1", "0.0.2")
    view = mine.put(kb, "inspection", sent_back(view, start=None), agent=PERSON)
    assert "start" not in view and _versions(kb, "inspection") == ("1.0.2", "0.0.3")
    template = _stored(kb, "inspection")[1]
    assert not [f for f in template["fields"] + template["ui"]["fields"] if f["path"] == "body"]
    for empty in ({}, {"ru": " \n", "en": None}):
        view = mine.put(kb, "inspection", sent_back(view, start={"ru": "## Ход"}), agent=PERSON)
        view = mine.put(kb, "inspection", sent_back(view, start=empty), agent=PERSON)
        assert "start" not in view


def test_a_kind_without_a_text_field_gets_one_with_its_starting_text(kb):
    view = mine.put(kb, "inspection", {**inspection(), "body": "none"}, agent=PERSON)
    view = mine.put(kb, "inspection", sent_back(view, start={"ru": "## Ход осмотра"}), agent=PERSON)
    assert view["body"] == "wanted"


def test_a_starting_text_takes_no_place_of_the_rule_that_asks_for_a_text(kb):
    view = _adopt(kb, {"code": "weighing", "version": "1.0.0", "target": "atom", "applies_to": "weighing",
                       "extends": ["note"]})
    asks = forms.acting_rules(kb, "weighing")["body"]
    assert asks["required"] and asks["message"]
    mine.put(kb, "weighing", sent_back(view, start={"ru": "## Показания весов"}), agent=PERSON)
    assert forms.acting_rules(kb, "weighing")["body"] == asks


def test_a_save_over_a_kind_changed_meanwhile_writes_nothing(kb):
    first = mine.put(kb, "inspection", inspection(), agent=PERSON)
    mine.put(kb, "inspection", sent_back(first, label={"ru": "Осмотр"}), agent=PERSON)      # another window
    stored, versions, state = _stored(kb, "inspection"), _versions(kb, "inspection"), registry.state(kb, None)
    for code in ("inspection", "walk"):                      # and a kind that is not there (any more)
        with pytest.raises(mine.MineError) as e:
            mine.put(kb, code, sent_back(first, start={"ru": "## Ход"}), agent=PERSON)
        assert e.value.code == "changed"
    assert (_stored(kb, "inspection"), _versions(kb, "inspection"), registry.state(kb, None)) == (
        stored, versions, state)
    # a draft without a stamp is saved as before: the last one wins
    assert mine.put(kb, "inspection", inspection(), agent=PERSON)["label"] == {"ru": "Обход"}


def test_an_own_formula_from_an_earlier_release_stays_the_persons(pg, monkeypatch):
    """The code is taken for new kinds only."""
    with release_a19(monkeypatch):
        db.prepare(pg)
        mine.put(pg, "formula", inspection(), agent=PERSON)
    db.prepare(pg)
    view = mine.put(pg, "formula", {**inspection(), "label": {"ru": "Выкладка"}}, agent=PERSON)
    assert view["editable"] and view["label"] == {"ru": "Выкладка"}
    assert registry.concept(pg, None, "kind", "formula")[0]["label"] == {"ru": "Выкладка"}
