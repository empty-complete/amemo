"""Схема v1: примеры из исследования проходят и Pydantic, и JSON Schema; неверные данные отклоняются обеими."""
import json
from pathlib import Path

import pytest
import yaml

from v1_support import JSON_SCHEMA, changed, example, json_errors, pydantic_errors

SCHEMA_YAML = Path(__file__).resolve().parents[1] / "amemo" / "schema" / "amemo_v1.yaml"

VALID = [
    ("AtomPayload", "atom_fact.yaml"),
    ("AtomPayload", "atom_formula_10_1.yaml"),
    ("AtomPayload", "atom_table_11_1.yaml"),
    ("AtomPayload", "object_sp20.yaml"),
    ("AtomPayload", "object_sp20_2016.yaml"),
    ("LinkPayload", "link_depends_on.yaml"),
    ("Bundle", "bundle.yaml"),
]


@pytest.mark.parametrize("class_name, name", VALID)
def test_valid_examples(class_name, name):
    data = example(name)
    assert pydantic_errors(class_name, data) == []
    assert json_errors(class_name, data) == []


ATOM_V4 = "atm:9b2e4c1a-1d2f-4c3b-8a9e-1f2e3d4c5b6a"     # UUID версии 4, а не 7
ATOM_V7 = "atm:01929f3a-7c4e-7b21-9a6f-3d2c8e1f0a55"

INVALID = {
    "старый вид «таблица»": lambda d: d.update(kind="таблица"),
    "about ведёт на файл": lambda d: d.update(about=[ATOM_V7.replace("atm:", "obj:")]),
    "старое поле props": lambda d: d.update(props={"w0, кПа": 0.3}),
    "нет подписи": lambda d: d.pop("label"),
    "подпись без слотов": lambda d: d.update(label={}),
    "подпись с null в обоих слотах": lambda d: d.update(label={"ru": None, "en": None}),
    "подпись с неизвестным языком": lambda d: d.update(label={"de": "Winddruck"}),
    "ссылка с UUID v4": lambda d: d.update(about=[ATOM_V4.replace("atm:", "ent:")]),
    "единица в коде столбца": lambda d: d["content"]["table"]["columns"][1].update(code="w0, кПа"),
    "неизвестный селектор": lambda d: d["sources"][0]["selectors"].append({"type": "стр", "value": "27"}),
    "редакция строкой вместо даты": lambda d: d.update(valid_from="2016 с изм. № 1–6"),
    "временное имя без @": lambda d: d.update(ref="sp20"),
    "число строкой": lambda d: d["content"].update(values=[{"property": "wind_pressure_norm", "amount": "0.30", "unit": "kPa"}]),
    "булево вместо числа": lambda d: d["content"].update(values=[{"property": "wind_pressure_norm", "amount": True, "unit": "kPa"}]),
    "дата числом": lambda d: d.update(valid_from=1496534400),
    "метка с объектом": lambda d: d.update(tags=["объект:кампус"]),
    "метка с объектом и пробелом": lambda d: d.update(tags=["объект: кампус"]),
    "метка с другой приставкой": lambda d: d.update(tags=["prj:campus"]),
}


@pytest.mark.parametrize("change", INVALID.values(), ids=INVALID.keys())
def test_invalid_atoms_rejected(change):
    data = changed("atom_table_11_1.yaml", change)
    assert pydantic_errors("AtomPayload", data)
    assert json_errors("AtomPayload", data)


LABELS = {
    "только ru": {"ru": "Нормативное значение ветрового давления"},
    "только en": {"en": "Normative wind pressure"},
    "оба слота": {"ru": "Нормативное значение ветрового давления", "en": "Normative wind pressure"},
    "en и null в ru": {"ru": None, "en": "Normative wind pressure"},
}


@pytest.mark.parametrize("label", LABELS.values(), ids=LABELS.keys())
def test_lang_string_needs_one_slot(label):
    """LangString: хотя бы один из слотов ru, en — строка; ни один по отдельности не обязателен."""
    data = changed("atom_table_11_1.yaml", lambda d: d.update(label=label, summary_plain=label))
    assert pydantic_errors("AtomPayload", data) == []
    assert json_errors("AtomPayload", data) == []


def test_tags_with_designations_accepted():
    """Метка — свободный текст, в нём бывают обозначения норм с двоеточием; запрещена только приставка «объект:…»."""
    data = changed("atom_table_11_1.yaml",
                   lambda d: d.update(tags=["ISO 6946:2017", "EN 1991-1-3:2003", "масштаб 1:100", "навес"]))
    assert pydantic_errors("AtomPayload", data) == []
    assert json_errors("AtomPayload", data) == []


@pytest.mark.parametrize("change", [
    lambda d: d.update(confidence=1.5),
    lambda d: d.update(confidence="0.5"),
    lambda d: d.update(confidence=True),
    lambda d: d.update(rel="см_также"),
    lambda d: d.update(src="obj:01929f3a-7c4e-7b21-9a6f-3d2c8e1f0a55"),
], ids=["уверенность больше 1", "уверенность строкой", "уверенность булева", "русский код связи",
        "связь от объекта-файла"])
# about и derived_from связью отклоняет уже запись (records): у них via_field, схема этого не проверяет
def test_invalid_links_rejected(change):
    data = changed("link_depends_on.yaml", change)
    assert pydantic_errors("LinkPayload", data)
    assert json_errors("LinkPayload", data)


FOREIGN_PREFIX = {
    "редакция источника — файл": ("AtomPayload", "atom_table_11_1.yaml",
                                  lambda d: d["sources"][0].update(edition="obj:01929f3a-7c4e-7b21-9a6f-3d2c8e1f0a55")),
    "термин обозначения — сущность": ("AtomPayload", "atom_formula_10_1.yaml",
                                      lambda d: d["content"]["formula"]["symbols"][1].update(term="ent:sp20_13330")),
    "edition_of — файл": ("AtomPayload", "object_sp20_2016.yaml",
                          lambda d: d.update(edition_of="obj:01929f3a-7c4e-7b21-9a6f-3d2c8e1f0a55")),
    "derived_from — сущность": ("AtomPayload", "atom_table_11_1.yaml",
                                lambda d: d.update(derived_from=["ent:sp20_13330"])),
}


@pytest.mark.parametrize("class_name, name, change", FOREIGN_PREFIX.values(), ids=FOREIGN_PREFIX.keys())
def test_reference_with_wrong_prefix_rejected(class_name, name, change):
    data = changed(name, change)
    assert pydantic_errors(class_name, data)
    assert json_errors(class_name, data)


# Python-библиотека jsonschema ищет шаблон через re.search, и `$` у неё совпадает перед завершающим переводом строки;
# NaN она считает числом. Сервер проверяет вход моделями Pydantic (fullmatch, NaN и Infinity запрещены) — поэтому тут только они.
PYDANTIC_ONLY = {
    "ключ с переводом строки в конце": ("AtomPayload", "object_sp20.yaml",
                                        lambda d: d.update(key="sp20_13330\n")),
    "число NaN": ("AtomPayload", "atom_fact.yaml",
                  lambda d: d["content"]["values"][0].update(amount=float("nan"))),
}


@pytest.mark.parametrize("class_name, name, change", PYDANTIC_ONLY.values(), ids=PYDANTIC_ONLY.keys())
def test_pydantic_only_rejections(class_name, name, change):
    assert pydantic_errors(class_name, changed(name, change))


def test_object_kind_required():
    data = changed("object_sp20.yaml", lambda d: d.pop("kind"))
    assert pydantic_errors("AtomPayload", data)
    assert json_errors("AtomPayload", data)


def test_table_rows_are_lists():
    """Строки таблицы — списки значений: генератор JSON Schema сам этого не разрешает (см. tools/gen_schema.py)."""
    data = example("atom_table_11_1.yaml")
    assert data["content"]["table"]["rows"][2] == ["II", 0.30]
    assert "array" in json.loads(JSON_SCHEMA.read_text(encoding="utf-8"))["$defs"]["Any"]["type"]
    assert json_errors("AtomPayload", data) == []
    assert pydantic_errors("AtomPayload", data) == []


def test_open_codes_have_code_pattern():
    """kind и rel — не перечисления, а строки с шаблоном кода: значения дают пакеты."""
    schema = yaml.safe_load(SCHEMA_YAML.read_text(encoding="utf-8"))
    assert not {"Kind", "EntityClass", "Rel", "LinkRel", "SelectorType"} & set(schema["enums"])
    for cls, field in [("AtomPayload", "kind"), ("LinkPayload", "rel")]:
        slot = schema["classes"][cls]["attributes"][field]
        assert slot["range"] == "string" and slot["pattern"] == "^[a-z][a-z0-9_]*$", (cls, field)


UUID_A = "01929f3a-7c4e-7b21-9a6f-3d2c8e1f0a55"
UUID_B = "01929f3a-7c4e-7b21-9a6f-3d2c8e1f0a56"
DIGEST = "sha256:" + "0123456789abcdef" * 4       # хэш файла
HASH = "sha256-c1:" + "0123456789abcdef" * 4      # хэш канонического тела ревизии (amemo/canon.py)

RECORDS = {
    "Atom": {"kind": "fact", "label": {"ru": "Факт"}, "id": UUID_A, "schema_version": "amem.atom/1", "revision": 1,
             "content_hash": HASH, "status": "auto_verified", "agent": "model:claude"},
    "Link": {"id": UUID_A, "rel": "depends_on", "src": f"atm:{UUID_A}", "dst": "ent:sp20_13330",
             "created_at": "2026-10-19T12:00:00+05:00"},
    "ObjectRecord": {"id": UUID_A, "kind": "file", "versions": [{"n": 1, "digest": DIGEST}]},
    "Changeset": {"id": UUID_B, "agent": "model:claude", "state": "approved"},
}


@pytest.mark.parametrize("class_name", RECORDS)
def test_record_classes(class_name):
    """Классы записей (то, что отдаёт сервер): по минимальному образцу, обе проверки согласны."""
    assert pydantic_errors(class_name, RECORDS[class_name]) == []
    assert json_errors(class_name, RECORDS[class_name]) == []


@pytest.mark.parametrize("class_name, change", [
    ("Atom", lambda d: d.update(schema_version="amem.atom/١")),     # арабо-индийская цифра: \d принял бы её, [0-9] — нет
    ("Atom", lambda d: d.update(schema_version="atomdb.atom/1")),     # версия до переименования не принимается
    ("Changeset", lambda d: d.update(agent="claude")),                 # агент — person:… или model:…
    ("Atom", lambda d: d.update(content_hash=DIGEST)),                 # у хэша ревизии — метка версии канонизации
    ("Atom", lambda d: d.update(content_hash=HASH.replace("-c1:", "-c0:"))),   # версии с 1
    ("Atom", lambda d: d.update(content_hash=HASH.replace("-c1:", "-c01:"))),  # одна версия — одно написание
], ids=["цифра не из ASCII в schema_version", "версия atomdb у атома", "агент без приставки", "хэш ревизии без метки канонизации", "метка c0", "метка c01"])
def test_record_classes_reject_bad_values(class_name, change):
    data = dict(RECORDS[class_name])
    change(data)
    assert pydantic_errors(class_name, data)
    assert json_errors(class_name, data)


def test_server_ids_match_schema():
    """id, которые выдаёт сервер (amemo/ids.py), проходят шаблоны id и ссылок схемы."""
    from amemo.ids import uuid7

    atom = {**RECORDS["Atom"], "id": str(uuid7()), "about": [f"ent:{uuid7()}"], "changeset": str(uuid7())}
    assert pydantic_errors("Atom", atom) == []
    assert json_errors("Atom", atom) == []


def test_atom_accepts_object_fields():
    payload = {"kind": "edition", "label": {"ru": "СП 20.13330.2016"}, "description": {"ru": "Нагрузки и воздействия"},
               "external_ids": {"wikidata": "Q000000"},
               "edition_of": "atm:0193b7c2-5e1a-7d40-9f2e-000000000003", "valid_from": "2017-06-04"}
    assert pydantic_errors("AtomPayload", payload) == []
    assert json_errors("AtomPayload", payload) == []


def test_about_accepts_both_prefixes():
    for ref in ("atm:0193b7c2-5e1a-7d40-9f2e-000000000003", "ent:0193b7c2-5e1a-7d40-9f2e-000000000003"):
        payload = {"kind": "note", "label": {"ru": "x"}, "about": [ref]}
        assert pydantic_errors("AtomPayload", payload) == []
        assert json_errors("AtomPayload", payload) == []


def test_a_document_card_fits_both_schemas():
    """Литература 4.1: bib — элемент CSL-JSON без id, bib_en — латинская форма, bib_by — происхождение по полю."""
    payload = {"kind": "document", "label": {"ru": "Метеостанции"},
               "bib": {"type": "book", "title": "Метеостанции", "author": [{"family": "Иванов", "given": "И."}],
                       "issued": {"date-parts": [[2019]]}},
               "bib_en": {"title": "Meteostantsii", "author": [{"family": "Ivanov", "given": "I."}]},
               "bib_by": {"title": "person", "author": "person", "issued": "crossref"},
               "sources": [{"object": "obj:01929f3a-7c4e-7b21-9a6f-3d2c8e1f0a55", "object_version": 1,
                            "selectors": [{"type": "part", "value": "120-131"}]}]}
    assert pydantic_errors("AtomPayload", payload) == []
    assert json_errors("AtomPayload", payload) == []


def test_p7_4_a_source_has_no_context_field():
    """The text around a quote never travels in a body (literature, lit-11, П7.4): the schema has no field for it."""
    data = example("atom_fact.yaml")
    schema = json.loads(Path(JSON_SCHEMA).read_text(encoding="utf-8"))
    assert '"context"' not in json.dumps(schema)
    source = dict(data["sources"][0], context="…до цитаты и после неё…")
    changed_data = dict(data, sources=[source, *data["sources"][1:]])
    assert json_errors("AtomPayload", changed_data) != []
    assert pydantic_errors("AtomPayload", changed_data) != []
