"""Форматтер CSL и стили из коробки (литература 8.4 и 8.7, lit-23a; П8.13, П8.17, П8.19). Без базы."""
import json
from pathlib import Path

import pytest

from amemo.cite import styles

HERE = Path(__file__).parent / "fixtures" / "cite"
CARDS = json.loads((HERE / "cards.json").read_text(encoding="utf-8"))["cards"]
ALL = [{"id": name, "bib": bib} for name, bib in CARDS.items()]
CSL = [s for s in styles.SHIPPED if s.file]


@pytest.mark.parametrize("style", CSL, ids=[s.id for s in CSL])
def test_p8_17_the_same_cards_through_each_csl_style_give_the_expected_lines(style):
    want = json.loads((HERE / "csl" / f"{style.id}.json").read_text(encoding="utf-8"))
    for lang in ("en", "ru") if "ru" in want else ("en",):
        got = [[line["id"], line["text"]] for line in styles.render(ALL, style.id, lang=lang)["lines"]]
        assert got == want[lang], lang


def test_p8_17_a_broken_style_file_is_a_refusal_not_a_crash(tmp_path):
    for body in (b"<style", b'<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0"><info/></style>'):
        with pytest.raises(styles.StyleBroken):
            styles.csl.render([("a", CARDS["article_en"])], body, style_id="broken")


def test_p8_13_a_card_without_a_year_is_printed_and_marked_and_the_mark_is_not_in_the_text():
    for style in ("elsevier-with-titles", "gost-2018"):
        line = styles.render([{"id": "s", "bib": CARDS["sparse"], "status": "draft"}], style)["lines"][0]
        assert line["marks"] == ["no_year", "draft"]
        assert "Записка о кристаллах" in line["text"] and "Неполная" not in line["text"]


def test_p8_19_a_standard_in_elsevier_ieee_and_apa_is_printed_with_its_designation():
    for style in ("elsevier-with-titles", "ieee", "apa"):
        text = styles.render([{"id": "s", "bib": CARDS["standard"]}], style)["lines"][0]["text"]
        assert "СП 20.13330.2016" in text, style


def test_one_function_for_both_formatters_and_a_refusal_for_an_unknown_style():
    assert styles.last() == "elsevier-with-titles" and len(styles.choices()) == 9
    gost = styles.render([{"id": "a", "bib": CARDS["article_ru"]}], "gost-2018")["lines"][0]
    assert gost["text"].startswith("Колмогоров, А. Н.") and set(gost) == {"id", "text", "html", "latex", "marks"}
    with pytest.raises(styles.StyleUnknown) as e:
        styles.render(ALL, "nature")
    assert e.value.code == "style_unknown" and "gost-2008" in e.value.names
