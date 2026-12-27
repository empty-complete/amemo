"""Один текст у записи: body, а у прежних записей и description (amemo.search: whole_text, main_text, one_text)."""
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest
import yaml

import amemo
from amemo import link_review, notes_md, search
from amemo.catalyst import orchestrator
from amemo.catalyst.revision import runtime
from amemo.cli.commands.read import record_text
from amemo.maintenance import verify

HOUSE = {"kind": "project", "label": {"ru": "Мост на Мельничной", "en": "Mill Lane bridge"},
         "description": {"ru": "Пешеходный мост. Пролёт 42 м.", "en": "A footbridge, 42 m."}}
BOTH = {"kind": "fact", "label": {"ru": "Пролёт"}, "summary_plain": {"ru": "Пролёт."},
        "body": {"ru": "Пролёт 42 м."}, "description": {"ru": "Опоры прежние."}}
DEVIATION = {"kind": "deviation", "label": {"ru": "Анкер"}, "body": {"ru": "Не держит."},
             "description": {"ru": "Поставили М12."}}


@pytest.mark.parametrize("body, description, text", [
    ("Пролёт 42 м.", None, "Пролёт 42 м."),
    (None, "Опоры прежние.", "Опоры прежние."),
    ("  ", "Опоры прежние.", "Опоры прежние."),
    ("Пролёт 42 м.", "Опоры прежние.", "Пролёт 42 м.\n\nОпоры прежние."),
    ("Пролёт  42 м", "Пролёт 42 м.", "Пролёт  42 м"),                       # то же с другими пробелами и точкой
    ("Пролёт 42 м.\n\nОпоры прежние.", "Опоры прежние.", "Пролёт 42 м.\n\nОпоры прежние."),
    ("Пролёт", "Пролёт 42 м.", "Пролёт\n\nПролёт 42 м."),                    # часть абзаца — не повтор
    ("Мост", "Мост\n \nПролёт 42 м.", "Мост\n \nПролёт 42 м."),
    (None, None, ""),
])
def test_the_text_is_body_then_description_and_nothing_twice(body, description, text):
    payload = {"kind": "fact", "label": {"ru": "Название"}}
    payload |= {k: {"ru": v} for k, v in (("body", body), ("description", description)) if v is not None}
    assert search.whole_text(payload, "ru") == search.main_text(payload, "ru") == text


def test_both_texts_of_a_deviation_are_read_under_their_names():
    """«Не прошло» и «Решили» — как на странице записи, на языке читателя; список начинается с новой строки."""
    assert search.main_text(DEVIATION, "ru") == "Не прошло: Не держит.\n\nРешили: Поставили М12."
    assert search.main_text(DEVIATION, "en").startswith("Did not work: Не держит.\n\nDecided: ")
    bare = DEVIATION | {"body": None, "description": {"ru": "- М12\n- капсула"}}
    assert search.main_text(bare, "ru") == "Решили:\n\n- М12\n- капсула"
    strings = Path(__file__).parents[1] / "web/src/i18n"
    for lang, names in search.PART_NAMES.items():
        shown = json.loads((strings / f"{lang}.json").read_text(encoding="utf-8"))["teamwork"]["deviation"]
        assert names == {"body": shown["failed"], "description": shown["decided"]}
    view = {"ref": "atm:a", "revision": 1, "recorded_at": "", "agent": "", "status": "draft", "about": [],
            "sources": [], "open_items": [], "payload": DEVIATION | {"summary_plain": DEVIATION["body"]}}
    assert record_text(view).splitlines()[2:] == ["Не прошло: Не держит.", "", "Решили: Поставили М12."]


def test_a_first_paragraph_that_repeats_the_label_is_read_once():
    note = {"label": {"ru": "Купить хлеб…"}, "body": {"ru": "Купить  хлеб.\n\nЛучше ржаной."}}
    assert search.main_text(note, "ru") == "Лучше ржаной."
    assert search.whole_text(note, "ru") == note["body"]["ru"]                # правка и выгрузка слов не теряют
    assert search.main_text(note | {"body": {"ru": "Купить хлеб"}}, "ru") == ""
    assert search.main_text(note | {"body": {"ru": "Купить хлеб и молоко"}}, "ru") == "Купить хлеб и молоко"


def test_each_language_reads_its_own_slot_and_falls_back():
    assert search.main_text(HOUSE, "en") == "A footbridge, 42 m."
    assert search.main_text(HOUSE | {"description": {"en": "A footbridge."}}, "ru") == "A footbridge."


def test_the_words_move_into_an_empty_body_and_every_index_of_the_text_stays():
    """Цитаты связей и части разбиения — отступы в revision_text, вектор — из документа поиска: оба те же."""
    moved = search.one_text(HOUSE)
    assert moved == {"kind": "project", "label": HOUSE["label"], "body": HOUSE["description"]}
    assert link_review.revision_text(moved) == link_review.revision_text(HOUSE)
    assert search.search_text(moved, "atom").document == search.search_text(HOUSE, "atom").document
    assert search.search_text(moved, "atom").weighted["B"] == ("Пешеходный мост. Пролёт 42 м.",)


def test_both_texts_move_together_and_a_second_language_is_not_dropped():
    moved = search.one_text(BOTH)
    assert moved["body"] == {"ru": "Пролёт 42 м.\n\nОпоры прежние."} and "description" not in moved
    assert link_review.revision_text(moved) == link_review.revision_text(BOTH)
    mixed = search.one_text({"label": {"ru": "Мост"}, "body": {"ru": "Пролёт."}, "description": {"en": "Span."}})
    assert mixed["body"] == {"ru": "Пролёт.\n\nSpan."}
    assert search.one_text(moved) is moved


def test_a_kind_that_names_description_keeps_both_fields():
    """Вид, чей шаблон называет description, держит оба поля; список видов — как в поставляемых пакетах."""
    assert search.one_text(DEVIATION) is DEVIATION
    named = set()
    for path in (Path(amemo.__file__).parent / "packs").glob("*/templates/*.yaml"):
        template = yaml.safe_load(path.read_text(encoding="utf-8"))
        if any(f.get("path") == "description" for f in template.get("fields") or []):
            named.add(template["applies_to"])
    assert named == search.OWN_DESCRIPTION


def test_a_note_file_carries_the_text_and_brings_it_back_into_one_place():
    text, into = notes_md.shown_text(BOTH, "ru")
    assert text == "Пролёт 42 м.\n\nОпоры прежние." and "description" not in into
    assert notes_md.shown_text(BOTH, "ru", text + "\n\nЕщё.")[1] == into
    # выгрузка прежней версии: в ней одно body — description остаётся в записи
    assert notes_md.shown_text(BOTH, "ru", "Пролёт 43 м.") == ("Пролёт 42 м.", BOTH)
    assert notes_md.shown_text(HOUSE, "ru", "Мост. Пролёт 43 м.")[1]["body"] == HOUSE["description"]
    assert notes_md.shown_text(DEVIATION, "ru") == ("Не держит.", DEVIATION)


def test_the_chat_and_the_revision_quote_the_description_of_a_record_without_a_body():
    at = datetime(2026, 12, 27, tzinfo=timezone.utc)
    payload = HOUSE | {"summary_plain": {"ru": "Мост."}}
    row = ("c", "r", 1, payload, at.isoformat())
    source = orchestrator.whole("a", row, "ru")
    assert (source["field"], source["quote"]) == ("description", "Пешеходный мост. Пролёт 42 м.")
    assert orchestrator.whole("a", ("c", "r", 1, BOTH, ""), "ru")["field"] == "body"
    [shown] = runtime.excerpts("a", "c", "r", 1, payload, at, None, "ru")
    assert (shown["field"], shown["quote"]) == ("description", source["quote"])


def test_the_reviewer_weighs_the_numbers_of_the_description_too():
    payload = {"label": {"ru": "Мост"}, "description": {"ru": "Пролёт 42 м между опорами"}}
    assert verify.numbers(verify._statement(payload)) == ["42м"]
