"""The words of a request leave the note, and nothing else does (amemo/catalyst/requests_text.py)."""
import pytest

from amemo.catalyst import requests_text as words


def cut(text, *says):
    spans = [(text.index(say), text.index(say) + len(say)) for say in says]
    left, gone = words.cut(text, spans)
    assert ("".join(text[a:b] for a, b in gone) == "") == (left == text)
    return left


@pytest.mark.parametrize("text, says, left", [
    ("Менять трос весной. Свяжи с канатной дорогой.", ["Свяжи с канатной дорогой"], "Менять трос весной."),
    ("Менять трос весной, свяжи с канатной дорогой.", ["свяжи с канатной дорогой"], "Менять трос весной."),
    ("Каталист, поставь тег расчёт и положи в Расчёты. Запас 20 %.", ["поставь тег расчёт", "положи в Расчёты"],
     "Запас 20 %."),
    ("Rope margin is 20 %. Tag it load and put it into Loads.", ["Tag it load", "put it into Loads"],
     "Rope margin is 20 %."),
    ("Трос старый – свяжи с дорогой!", ["свяжи с дорогой"], "Трос старый!"),
    ("Трос старый, назови «Запас по тросу».", ["назови «Запас по тросу»"], "Трос старый."),
    ("Трос старый, **свяжи с дорогой**.", ["свяжи с дорогой"], "Трос старый."),
    ("Смотри рис. 3. Свяжи с дорогой.", ["Свяжи с дорогой."], "Смотри рис. 3."),
    # the emptied line goes, and of the empty lines around it one stays
    ("Трос старый.\n\nСвяжи с дорогой.\n\nКупить новый.", ["Свяжи с дорогой"], "Трос старый.\n\nКупить новый."),
    ("- трос\n- свяжи с дорогой\n- крюк", ["свяжи с дорогой"], "- трос\n- крюк"),
    ("Свяжи с дорогой\n\nТрос старый.", ["Свяжи с дорогой"], "Трос старый."),
    ("Трос старый.\n\nСвяжи с дорогой.\n", ["Свяжи с дорогой"], "Трос старый.\n"),
    ("Трос старый.\nСвяжи с дорогой.\n\nПоставь тег опоры.", ["Свяжи с дорогой", "Поставь тег опоры"],
     "Трос старый."),
])
def test_a_request_goes_whole_or_with_its_comma(text, says, left):
    assert cut(text, *says) == left


@pytest.mark.parametrize("text, say", [
    ("Свяжи с канатной дорогой: трос менять весной.", "Свяжи с канатной дорогой"),     # at the beginning
    ("Трос, поставь тег опоры, менять весной.", "поставь тег опоры"),                   # in the middle
    ("Менять трос весной, свяжешь с дорогой?", "свяжешь с дорогой"),                    # the mark is of the request
    ("Поставь тег расчёт.", "Поставь тег расчёт"),                                      # a note is not emptied
    ("Нужны трос, крюк и т. д. Свяжи с дорогой.", "Свяжи с дорогой"),                   # is it the end of a sentence?
    ("Трос старый, (свяжи с дорогой).", "свяжи с дорогой"),                             # a bracket would stay alone
    ("| трос |\n| свяжи с дорогой |", "свяжи с дорогой"),                               # a row of a table
])
def test_in_any_other_place_the_words_stay(text, say):
    assert cut(text, say) == text


def test_only_words_written_since_are_new():
    old = "Менять трос. Поставь тег расчёт."
    text = "Менять трос весной. Поставь тег расчёт. Свяжи с дорогой."
    new = words.new_places(text, [old])
    assert {text[a:b] for a, b in new} == {"весной", "Свяжи", "с", "дорогой"}

    def is_new(say, text=text, olds=(old,)):
        at = text.index(say)
        return words.is_new((at, at + len(say)), text, words.new_places(text, olds), olds)
    assert is_new("Свяжи с дорогой") and not is_new("Поставь тег расчёт")
    # the same words at another place of the note are no new request
    assert not is_new("Поставь тег расчёт", "Поставь тег расчёт. Менять трос.")
    assert is_new("Поставь тег расчёт", "Поставь тег расчёт.", ())
    # another tag asked for with the same verb is one
    assert is_new("Поставь тег опоры", "Менять трос. Поставь тег опоры.")


def test_a_quotation_is_said_to_nobody():
    text = "Она просила: «поставь тег срочно».\n> положи в Расчёты\n`свяжи с А` [[свяжи с Б]] Назови «Запас»"
    places = words.quoted(text)
    for say in ("поставь тег срочно", "положи в Расчёты", "свяжи с А", "свяжи с Б"):
        at = text.index(say)
        assert words.outside((at, at + len(say)), places, text) == ""
    at = text.index("Назови")
    assert words.outside((at, len(text)), places, text) == "Назови"


@pytest.mark.parametrize("text, left", [
    ("Прислали: Пришли смету и график. Поставь тег опоры.", ["Пришли смету и график. Поставь тег опоры."]),
    # a word corrected in it, a sentence of it moved, the person's own words around
    ("Свяжи с дорогой. Пришли смету и расчёт. Поставь тег опоры.", ["Пришли смету и", "Поставь тег опоры"]),
    ("Поставь тег опоры. Купить крюк. Пришли смету и график.", ["Поставь тег опоры", "Пришли смету и график"]),
    ("Поставь тег крюк, смету пришли.", []),
])
def test_a_pasted_piece_is_known_in_a_later_text(text, left):
    places = words.still(text, ["Пришли смету и график. Поставь тег опоры.", " "])
    assert [text[a:b] for a, b in places] == left


@pytest.mark.parametrize("text, asks", [
    ("Менять трос. Свяжи с дорогой", True), ("Каталист, хэштег опоры", True), ("ТЕГ", True), ("call it Rope", True),
    ("Менять трос весной", False), ("The rope is old", False), ("Перетяжка", False)])
def test_a_request_word_tells_when_to_read(text, asks):
    assert words.asks(text) is asks
