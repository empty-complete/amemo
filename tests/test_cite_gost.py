"""Свой форматтер ГОСТ (литература 8.4, lit-22; П8.11, П8.12). Без базы."""
import json
from pathlib import Path

import pytest

from amemo.cite import gost

HERE = Path(__file__).parent / "fixtures" / "cite"
CARDS = json.loads((HERE / "cards.json").read_text(encoding="utf-8"))["cards"]
LINES = json.loads((HERE / "gost.json").read_text(encoding="utf-8"))["lines"]


@pytest.mark.parametrize("edition", gost.EDITIONS)
def test_p8_11_each_edition_gives_the_expected_line_of_every_card(edition):
    assert set(LINES[edition]) == set(CARDS)
    got = {name: gost.line(card, f"gost-{edition}").text() for name, card in CARDS.items()}
    assert got == LINES[edition]


def test_p8_12_an_english_card_in_a_russian_list_gets_english_words_and_cyrillic_comes_first():
    picked = [CARDS["article_en"], CARDS["article_ru"], CARDS["book_3"], CARDS["standard"]]
    lines = [gost.line(c, "2018").text() for c in gost.order(picked, "alpha")]
    assert [line.split()[0] for line in lines] == ["Колмогоров,", "СП", "Goodfellow,", "Watson,"]
    english = gost.line(CARDS["article_en"], "2018").text()
    assert "Vol. 171, no. 4356. – P. 737–738" in english and "Text : unmediated" in english
    assert "С. 299–303" in gost.line(CARDS["article_ru"], "2018").text()
    assert gost.order(picked, "cited") == picked


def test_a_chapter_and_a_paper_keep_their_volume_and_issue_and_a_report_its_number():
    # lists-2: the volume of a handbook, the volume and issue of proceedings and the number of a report are printed
    chapter = {"type": "chapter", "language": "ru", "author": [{"family": "Иванов", "given": "Иван Иванович"}],
               "title": "Глава", "container-title": "Справочник проектировщика", "volume": "2", "page": "10-20",
               "publisher": "Стройиздат", "publisher-place": "Москва", "issued": {"date-parts": [[1984]]}}
    paper = {**chapter, "type": "paper-conference", "volume": "8", "issue": "2"}
    report = {"type": "report", "language": "ru", "title": "Отчёт", "number": "123", "publisher": "НИИ",
              "publisher-place": "Москва", "issued": {"date-parts": [[2017]]}}
    for edition in ("2018", "2003", "2008"):
        assert "Т. 2" in gost.line(chapter, edition).text(), edition
        assert "Т. 8, № 2" in gost.line(paper, edition).text(), edition
        assert "№ 123" in gost.line(report, edition).text(), edition
    assert "1984. – Т. 2. – С. 10–20" in gost.line(chapter, "2018").text()
