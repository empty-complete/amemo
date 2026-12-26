"""Записанное amemo и прочитанное обратно (литература 8.1 и 8.2, lit-27): П8.2 — карточка равна по полям для каждого
формата, известные потери перечислены здесь; П8.3 — стандарт остаётся стандартом через CSL-JSON, RIS пишет и читает
TT и TA. Без базы."""
from amemo.cite import bibtex, csljson, ris

ARTICLE = {"type": "article-journal", "title": "Thermal bridges in {DNA} facades: 50% & more",
           "author": [{"family": "Müller", "given": "Hans"}, {"family": "Иванов", "given": "Иван Иванович"}],
           "container-title": "Building & Environment", "volume": "12", "issue": "3", "page": "101-110",
           "issued": {"date-parts": [[2019, 3]]}, "DOI": "10.1016/j.example.2019.01.002", "language": "en"}
BOOK = {"type": "book", "title": "Стекло в строительстве", "editor": [{"family": "Smith", "given": "John"}],
        "publisher": "Стройиздат", "publisher-place": "Москва", "edition": "2", "ISBN": "978-5-00000-000-2",
        "issued": {"date-parts": [[2015]]}, "language": "ru"}
STANDARD = {"type": "standard", "title": "Стекло листовое. Технические условия", "number": "ГОСТ 111-2014",
            "authority": "Росстандарт", "issued": {"date-parts": [[2014]]}, "language": "ru"}
CARDS = [{"id": "atm:1", "key": "muller2019", "bib": ARTICLE}, {"id": "atm:2", "key": "glass2015", "bib": BOOK},
         {"id": "atm:3", "key": "gost111", "bib": STANDARD}]


def _read(module, text: str) -> list[dict]:
    got = module.read(text)
    assert got["unread"] == []
    return [{k: v for k, v in e["bib"].items() if k != "citation-key"} for e in got["entries"]]


def test_p8_2_bibtex_round_trip_with_its_known_losses():
    """Потеря .bib: полное кириллическое имя — остаются фамилия и инициалы (8.1). Стандарт: authority ← howpublished."""
    back = _read(bibtex, bibtex.write(CARDS))
    want_article = {**ARTICLE, "author": [{"family": "Müller", "given": "Hans"}, {"family": "Иванов", "given": "И. И."}]}
    assert back == [want_article, BOOK, STANDARD]
    assert [e["key"] for e in bibtex.read(bibtex.write(CARDS))["entries"]] == ["muller2019", "glass2015", "gost111"]


def test_p8_2_ris_round_trip_with_its_known_losses():
    """Потери RIS: месяц без дня даёт ту же дату; метки ссылки в RIS нет; тип стандарта STAND остаётся."""
    back = _read(ris, ris.write(CARDS))
    assert back == [ARTICLE, BOOK, STANDARD]


def test_p8_2_p8_3_csl_round_trip_keeps_everything_and_a_standard_stays_a_standard():
    back = _read(csljson, csljson.write(CARDS))
    assert back == [ARTICLE, BOOK, STANDARD]
    assert back[2]["type"] == "standard" and back[2]["number"] == "ГОСТ 111-2014"


def test_p8_3_ris_writes_and_reads_tt_and_ta():
    en = {"title": "Sheet glass. Specifications", "author": [{"family": "Ivanov", "given": "I. I."}]}
    text = ris.write([{"id": "atm:1", "bib": {**BOOK, "author": [{"family": "Иванов", "given": "И. И."}]},
                       "bib_en": en}])
    assert "TT  - Sheet glass. Specifications" in text and "TA  - Ivanov, I. I." in text
    assert ris.read(text)["entries"][0]["bib_en"] == en
