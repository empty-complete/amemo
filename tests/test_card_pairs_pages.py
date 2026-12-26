"""lit-21: how the files of a pair of cards differ, from the page text already read (no database)."""
from amemo import card_pairs


def test_compare_pages_first_page_that_differs():
    a = {1: "ГОСТ  Р 1", 2: "Область", 3: "Термины", 4: "Нормы"}
    b = {1: "гост р 1", 2: "Область", 3: "Термины и определения", 4: "Нормы", 5: "Приложение"}
    assert card_pairs.compare_pages(a, b) == 3
    assert card_pairs.compare_pages(a, dict(a)) is None
    assert card_pairs.compare_pages(a, {**a, 5: "Приложение"}) == 5
