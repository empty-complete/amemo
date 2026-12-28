"""Ядро 1.2.0–1.4.0: заметка, изделие, прямоугольник, has_source со skip_if_set; семья видов (1.3.0);
ui у decision и parameter (1.4.0); 1.4.1 — только заголовок «Ядро amemo»; 1.4.2 — правила названия
и текста атома в навыке amemo-remember; 1.4.3 — в amemo-answer: короткие запросы, пока поиск по смыслу выключен;
1.4.4 — в amemo-remember: что исправить при отказе автопроверки и что куда записывать;
1.4.5 — в amemo-answer: сначала память — до поиска в сети и по файлам, в том числе когда собирают сведения;
1.4.6 — поиск внутри объекта (about) и марка с опечаткой; base_revision, revision_stale и «ответ потерялся — сначала
проверь» в amemo-remember; 2.0.0 — классы сущностей стали видами атомов семьи object, абстрактный шаблон object;
2.1.0 — naming у видов (как вид называет вещь) и вид связи merged_into (спецификация дубликатов);
2.2.0 — селектор part: диапазон страниц файла в собственном источнике карточки (литература 4.1);
2.2.1 — только слова: part_of — часть того же сорта, название — о чём запись (has_label 1.0.1).
2.2.2 — те же коды: решение не идёт к человеку само (decision 1.2.0 без high_risk).
2.2.3 — только слова: описания видов и шаблонов object, topic и artifact."""
from amemo import packs
from amemo.check import templates

CORE = packs.load_pack(packs.CORE_PACK)


def _codes(scheme):
    return {c.code for c in CORE.concepts if c.scheme == scheme}


def test_core_version():
    assert CORE.version == "2.2.3"
    assert "part" in _codes("selector_type")


def test_core_new_codes():
    assert "note" in _codes("kind")
    assert "artifact" in _codes("kind")
    assert not _codes("entity_class")
    assert "bbox" in _codes("selector_type")


def test_has_source_skips_when_basis_set():
    t = next(t for t in CORE.templates if t.code == "has_source")
    assert t.version == "1.1.0"
    assert {r.path: r.skip_if_set for r in t.fields} == {"sources": "basis", "sources[].selectors": "basis"}


def test_note_template():
    t = next(t for t in CORE.templates if t.code == "note")
    assert t.applies_to == "note" and t.extends == ["has_label"]
    body = next(r for r in t.fields if r.path == "body")
    assert body.required is True and body.severity == "warning"
    assert body.message.ru == "У заметки нет текста."
    assert t.links is None
    active = {x.code: x.model_dump(mode="json", exclude_none=True) for x in CORE.templates}
    rules = templates.rules_for(active, "atom", "note")
    assert rules.templates[-1] == "note@1.0.0" and "has_label@1.0.1" in rules.templates
    assert {"label", "summary_plain", "body"} <= set(rules.fields)
