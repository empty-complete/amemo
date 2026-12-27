"""Оформление текста записи без модели (amemo/textform.py): таблица случаев, общая с редактором, и доказательство на
случайных смесях: ни буква, ни число, ни обозначение не меняются, а второй прогон не меняет ничего."""
import json
import random
import re
import unicodedata
from pathlib import Path

import pytest

from amemo import textform
from amemo.textform import tidied, tidy

SAMPLES = json.loads((Path(__file__).resolve().parents[1] / "web/src/features/text/textFormSamples.json")
                     .read_text(encoding="utf-8"))["samples"]

# куски, из которых складываются смеси: всё, что правила трогают, и всё, что для них закрыто
PIECES = [
    "Трос", "канат,", "опора ;", "готово !", "КД-7", "М-5", "20.13330.2016", "1200х600х8", "05-06-2026", "№ 5",
    "-5 °C", "-3,526", "от -5 до -10 °C", "10 -5 мм", "(-2,5 мм)", "- ", "-- ", "– ", "— ", " - ", "  ", "\u00a0", "\t",
    "\u200b", "\ufeff", "•", "• трос", "– опора", "1) ", "2) ", "3) ", "Порядок: 1) снять; 2) вымыть; 3) смазать.",
    "5. ", "## Почему", "**Почему**", "**", "*", "==", "| Было | Стало |", "|---|---|", "| 42 м | 44 м |", "|", "---",
    "`a  -  b`", "`", "```", "~~~", "$x  =  -5 мм$", "$$", "[[КД-7|дорога]]", "[вид](https://a.example/x--y)",
    "https://a.example/a--b", "C:\\new\\nagruzka", "/srv/a--b/c", "a.b@example.org", "<b>", "<private>", "</private>",
    "%%", "«узел  - 9»", "\"", "> ", "> [!note] Ветер", "- [ ] ", "\\n\\n", "\\n- ", "\r\n", "    ", "=", "запас Lmax",
]
GLUE = ["", " ", " ", "  ", "\n", "\n", "\n\n", "\n\n\n"]


def said(text: str) -> tuple[list[str], list[str], str]:
    """Слова, обозначения и остальные знаки текста — счётом, который не берёт ничего у самой tidy."""
    text = re.sub("[\ufeff\u00ad\u200b\u2060]", "", text.replace("\\n", "\n"))
    return (re.findall(r"[^\W_]+", text), re.findall(r"[^\W_]+(?:[-–—−./][^\W_]+)+", text),
            re.sub(r"[\s\-–−*#|•▪●◦‣·]", "", text))


@pytest.mark.parametrize("sample", SAMPLES, ids=[s["name"] for s in SAMPLES])
def test_the_table(sample):
    """Тот же список проходит textForm.ts (textForm.test.ts)."""
    out = tidy(sample["in"])
    assert out == sample["out"]
    assert tidy(out) == out


def test_no_word_changes_and_a_second_run_changes_nothing():
    dice = random.Random(20261227)
    changed = 0
    for _ in range(2000):
        text = "".join(dice.choice(PIECES) + dice.choice(GLUE) for _ in range(dice.randint(2, 14)))
        out = tidy(text)
        assert said(out) == said(text), repr(text)
        assert tidy(out) == out, repr(text)
        changed += out != text
        start, end = sorted(dice.sample(range(len(text) + 1), 2))
        place = textform.moved(text, out, start, end)
        assert place is None or said(out[slice(*place)])[2] == said(text[start:end])[2], repr(text)
    assert changed > 500                                     # смеси и правда задевают правила


def test_a_text_over_the_bound_is_left_alone():
    assert tidy("Трос  готов.\n\n" * 20_000) == "Трос  готов.\n\n" * 20_000
    assert tidy("Трос  готов. " * 2_000) == "Трос  готов. " * 2_000
    assert tidy("Трос  готов.\n\n" * 200) == "\n\n".join(["Трос готов."] * 200)


def test_an_edit_leaves_the_text_it_did_not_touch():
    mine = "Нужно:\n• трос\n\n\n\nСрок  - весна."
    old = {"body": {"ru": mine}, "tags": ["a"]}
    assert tidied({"body": {"ru": mine}, "tags": ["b"]}, old) == ({"body": {"ru": mine}, "tags": ["b"]}, [])
    # то же самое поле — и после сборки букв: в теле «ё» одним знаком, а прежний точный текст бывает из двух
    apart = {"body": {"ru": unicodedata.normalize("NFD", mine + " Всё.")}}
    assert tidied({"body": {"ru": mine + " Всё."}}, apart)[1] == []
    # новый абзац приводится в порядок, прежние — буква в букву
    out, paths = tidied({"body": {"ru": mine + "\n\nИтог  - ясен.", "en": "Rope  ready"}}, old)
    assert out["body"] == {"ru": "Нужно:\n• трос\n\nСрок  - весна.\n\nИтог – ясен.", "en": "Rope ready"}
    assert paths == ["body.ru", "body.en"]


def test_an_old_paragraph_keeps_its_unseen_signs():
    """Неразрывные пробелы, мягкие переносы и «\\n» буквами — тоже прежний текст, прислала их правка или заменила."""
    mine = "Пролёт\u00a042 м ,  опо\u00adра.\n\n-\u00a0трос  - новый\n\nПервое  - да.\\n\\nВторое."
    plain = mine.replace("\u00a0", " ").replace("\u00ad", "")
    assert tidy(mine) == "Пролёт 42 м, опора.\n\n- трос – новый\n\nПервое – да.\\n\\nВторое."
    for sent in (mine, plain):
        out, _ = tidied({"body": {"ru": sent + "\n\nИтог  - ясен."}}, {"body": {"ru": mine}})
        assert out["body"] == {"ru": mine + "\n\nИтог – ясен."}


def test_a_place_in_the_text_moves_by_its_letters():
    old = "Нужно:\n•трос\n•  смазка при -5 °C"
    new = tidy(old)
    assert new == "Нужно:\n\n- трос\n- смазка при −5 °C"

    def shown(quote: str) -> str:
        start = old.index(quote)
        return new[slice(*textform.moved(old, new, start, start + len(quote)))]

    assert [shown(q) for q in ("трос", "-5 °C", "трос\n•  смазка")] == ["трос", "−5 °C", "трос\n- смазка"]
    assert textform.moved(old, "Нужно: канат", 8, 12) is None
