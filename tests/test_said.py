"""What a document says instead of a record (amemo/check/said.py, FINAL 12 and 12b): the value only where nothing is
left to guess, else the sentence it speaks against. No database."""
import pytest

from amemo.check import said

HEIGHT = {"property": "height", "amount": 12, "unit": "m"}


def record(value=None, **texts) -> dict:
    return {"kind": "fact", "label": {"ru": "Высота опоры"}, **{k: {"ru": t} for k, t in texts.items()},
            "content": {"values": [value or HEIGHT]}}


@pytest.mark.parametrize("quote, amount", [
    ("высота опоры 4 от плиты до башмака составляет 14 м", 14),
    ("высота опоры 14,50 м (см. лист 3)", 14.5),
    ("опора по ГОСТ 30674-99, высота 14 м", 14),
    ("the tower is 14.5 m high", 14.5),
    ("высота опоры 14 м, с оголовком 16 м", None),           # two values
    ("высота опоры 1400 см", None),                          # another unit
    ("ветер у опоры 14 м/с", None),
    ("опора по ГОСТ 30674-99 м", None),                      # a part of a code
    ("высота опоры 12–14 м", None),                          # a range, a list, a size
    ("высота опоры от 12 до 14 м", None),
    ("высота опоры 12, 14 м", None),
    ("опора 12 x 14 м", None),
    ("высота опоры 14 ± 0,5 м", None),                       # a tolerance
    ("высота опоры 14 м ±5 %", None),
    ("высота опоры не более 14 м", None),                    # a limit, an estimate
    ("высота опоры около 14 м", None),
    ("the tower is at least 14 m high", None),
    ("высота опоры 1 400 м", None),                          # 400 or 1400, 1.4 or 1400
    ("высота опоры 1,400 м", None),
    ("отметка опоры - 14 м", None),                          # a dash or a minus
    ("высота опоры 12 м", None),                             # the same value
    ("опора стоит на плите", None),
    (None, None)])
def test_a_value_is_taken_only_where_the_quote_holds_one(quote, amount):
    found = said.correction(record(), quote)
    assert (found and found.value) == (amount and {**HEIGHT, "amount": amount})
    assert found is None or found.payload == record(found.value)


KPA = {"property": "pressure", "amount": 2.8, "unit": "kPa"}
SEATS = {"property": "capacity", "amount": 40, "unit": "1"}
SHIFT = {"property": "duration", "amount": 12, "unit": "h"}
LONG = {"property": "length", "amount": 1200, "unit": "m"}


@pytest.mark.parametrize("value, words, quote, corrected", [
    (KPA, "Давление ветра 2,8 кПа.", "давление ветра 3.2 kPa", "Давление ветра 3,2 кПа."),
    (KPA, "Давление ветра 2,8 кПа, то есть 2800 Па.", "давление ветра 3,2 кПа", None),        # the same in other words
    (KPA, "Давление ветра 2800 Па.", "давление ветра 3,2 кПа", None),
    (KPA, "Давление ветра 2,8 кПа. Сейчас 2,8 кПа.", "давление ветра 3,2 кПа", None),         # twice
    (KPA, "Давление не более 2,8 кПа.", "давление ветра 3,2 кПа", None),
    ({"property": "share", "amount": 99, "unit": "%"}, "По ГОСТ 30674-99.", "доля 97 %", None),
    (SEATS, "Кабина вмещает 40 человек.", "вместимость кабины 36 человек", "Кабина вмещает 36 человек."),
    (SEATS, "Кабина вмещает 40 человек.", "вместимость кабины 42 человека", None),
    (SEATS, "Кабина вмещает 40 человек.", "вместимость кабины 36 человек, 2 человека стоят", None),
    (SEATS, "Большая кабина.", "вместимость кабины 36 человек", None),
    ({**KPA, "qualifiers": [{"property": "height", "amount": 10, "unit": "m"}]}, "Давление ветра.",
     "давление ветра 3,2 кПа", None),                                                       # under a condition
    (SHIFT, "Смена длится двенадцать часов.", "продолжительность смены 10 ч", None),          # written out
    (SHIFT, "Смена длится полсуток.", "продолжительность смены 10 ч", None),
    ({**SHIFT, "amount": 90, "unit": "min"}, "Осмотр длится 1,5 часа.", "время осмотра 80 мин", None),
    (HEIGHT, "Высота 1200 сантиметров.", "высота опоры 14 м", None),
    (HEIGHT, "Двенадцатиметровая опора: от плиты до башмака 12 м.", "высота опоры 14 м", None),
    (HEIGHT, "A tower of twelve metres.", "the tower is 14 m high", None),
    (HEIGHT, "Высота – двенадцать.", "высота опоры 14 м", None),
    (HEIGHT, "Диаметр одной из опор больше, её красят раз в год.", "высота опоры 14 м",        # names no value
     "Диаметр одной из опор больше, её красят раз в год."),
    (LONG, "Длина 1200 м, то есть 1,2 тыс. м.", "длина трассы 1300 м", None),
    (LONG, "Длина 1200 м.", "длина трассы 1300 м", "Длина 1300 м."),
    ({"property": "pressure", "lower_bound": 2, "upper_bound": 3, "unit": "kPa"}, "Давление ветра.",
     "давление ветра 3,2 кПа", None)])
def test_the_number_is_replaced_in_the_words_too_or_not_at_all(value, words, quote, corrected):
    before = record(value, body=words)
    found = said.correction(before, quote)
    assert (found and found.payload["body"]["ru"]) == corrected
    assert before == record(value, body=words)


def test_the_title_and_the_other_language_name_the_value_too():
    both = {**record(), "body": {"ru": "Опора высотой 12 м", "en": "A tower of 12 m"}}
    assert said.correction(both, "высота опоры 14 м") is None
    titled = {**record(SHIFT), "label": {"ru": "Смена длится двенадцать часов"}}
    assert said.correction(titled, "продолжительность смены 10 ч") is None


@pytest.mark.parametrize("texts, quote, sentence", [
    ({"body": "Кабины моют вручную. Раз в неделю их красят."},
     "кабины моет щёточная установка, вручную чистят стёкла", "Кабины моют вручную."),
    ({"body": "Кабины моют [[atm:0194a3c0-0000-7000-8000-000000000001|вручную]].", "summary_plain": "Уход"},
     "the cars are washed by a machine", "Уход"),
    ({"body": "Опора стоит на плите. Её высота 12 м."}, "высота опоры 14–16 м", "Её высота 12 м."),
    ({"body": "Опора стоит на плите. Её красят."}, "the tower", None),
    ({}, "высота опоры 14–16 м", None)])
def test_the_sentence_that_is_contradicted(texts, quote, sentence):
    assert said.claim(record(**texts), quote) == sentence
