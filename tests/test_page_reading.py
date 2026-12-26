"""Номер страницы берётся из строки текста, а не из места в списке (литература, lit-7; спецификация, раздел 6.1):
прочитанная часть страниц не выдаётся за целый текст."""
from amemo import objects


def test_the_number_of_a_page_comes_from_its_row_and_a_part_is_not_the_whole_text():
    rows = [(1, "first", "layer"), (2, "second", "layer"), (10, "last", "layer")]
    got = objects._from_cache(rows, 10)
    assert len(got.pages) == 10 and got.pages[9] == "last" and got.pages[4] == ""
    assert got.numbers == (1, 2, 10) and got.total == 10
    whole = objects._from_cache([(1, "a", "layer"), (2, "b", "ocr")], 2)
    assert whole.pages == ["a", "b"] and whole.numbers is None and whole.ocr == frozenset({2})
