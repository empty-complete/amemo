"""«Латиницей» (литература 8.5, lit-24; П8.14): русская карточка с галочкой и без, с bib_en и без, с language и без —
через Elsevier, IEEE и APA. Таблица транслитерации названа (translit.NAME) и проверена здесь. Без базы."""
import json
from pathlib import Path

import pytest

from amemo.cite import styles, translit

CARDS = json.loads((Path(__file__).parent / "fixtures" / "cite" / "cards.json").read_text(encoding="utf-8"))["cards"]
RU = CARDS["article_ru"]
EN = {"title": "Local structure of turbulence in an incompressible fluid at very high Reynolds numbers",
      "container-title": "Doklady Akademii Nauk SSSR",
      "author": [{"family": "Kolmogorov", "given": "Andrey Nikolaevich"}]}
TITLE = "Lokalnaya struktura turbulentnosti v neszhimaemoy vyazkoy zhidkosti pri ochen bolshikh chislakh Reynoldsa"


def test_the_table_is_bgn_pcgn_simplified():
    assert translit.NAME == "BGN/PCGN 1947, simplified"
    assert translit.latin("Щукин, Жуков, Хрущёв, Юрьев, Чайковский, Цой, Ельцин") == \
        "Shchukin, Zhukov, Khrushchev, Yurev, Chaykovskiy, Tsoy, Eltsin"
    assert translit.latin("ГОСТ Р 7.0.100") == "GOST R 7.0.100"


@pytest.mark.parametrize("style", ["elsevier-with-titles", "ieee", "apa"])
def test_p8_14_latin_takes_bib_en_or_transliterates_and_marks_it_without_it_cyrillic(style):
    plain = styles.render([{"id": "a", "bib": RU}], style)
    assert plain["cyrillic"] and "Колмогоров" in plain["lines"][0]["text"] and plain["lines"][0]["marks"] == []

    machine = styles.render([{"id": "a", "bib": RU}], style, latin=True)["lines"][0]
    assert TITLE in machine["text"] and "Kolmogorov" in machine["text"]
    assert machine["text"].endswith("(In Russ.)") and machine["marks"] == ["translit"]
    assert not translit.has_cyrillic(machine["text"]) and "translit" not in machine["text"]

    given = styles.render([{"id": "a", "bib": RU, "bib_en": EN}], style, latin=True)["lines"][0]
    assert EN["title"] in given["text"] and TITLE not in given["text"] and given["marks"] == []

    # without language the card is still Russian: «(In Russ.)», and no capital letters of English titles
    bare = {k: v for k, v in RU.items() if k != "language"}
    line = styles.render([{"id": "a", "bib": bare}], style, latin=True)["lines"][0]
    assert line["text"].endswith("(In Russ.)") and TITLE in line["text"]


def test_p8_14_a_latin_card_is_not_touched_and_gost_takes_no_latin():
    en = {"id": "e", "bib": CARDS["article_en"]}
    assert not styles.render([en], "ieee")["cyrillic"]
    assert styles.render([en], "ieee", latin=True)["lines"] == styles.render([en], "ieee")["lines"]
    gost = styles.render([{"id": "a", "bib": RU}], "gost-2018", latin=True)["lines"][0]
    assert "Колмогоров" in gost["text"] and gost["marks"] == []
