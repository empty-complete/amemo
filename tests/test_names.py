"""Приведение названий и признаки 1–3 (план 2026-12-15-amemo-duplicates, решение 2: таблица примеров)."""
import pytest

from amemo import names

MATCH = [
    ("Пальчиковский В.В.", "Пальчиковский В.В.", "person", "same_name"),
    ("Пальчиковский В.В.", "пальчиковский в. в.", "person", "same_name"),
    ("Пальчиковский В.В.", "В.В. Пальчиковский", "person", "initials"),
    ("Пальчиковский В.В.", "Пальчиковский", "person", "initials"),
    ("Пальчиковский Владимир Викторович", "Пальчиковский В.В.", "person", "initials"),
    ("Иван Петров", "Петров Иван", "person", "initials"),
    ("Алёна Фёдорова", "Алена Федорова", "person", "same_name"),
    ("John Smith", "J. Smith", "person", "initials"),
    ("Smith, John", "John Smith", "person", "initials"),
    ("J. R. R. Tolkien", "Tolkien", "person", "initials"),
    ("ООО «Ромашка»", "ООО Ромашка", "thing", "same_name"),
    ("ACME Corp.", "acme corp", "thing", "same_name"),
]
DIFFERENT = [
    ("Иванов И.П.", "Иванов И.С.", "person"),
    ("John Smith", "Jane Smith", "person"),
    ("Петров", "Петрова", "person"),
    ("Smith", "Smithson", "person"),
    ("Иванов Иван", "Иван Сидоров", "person"),
    ("Пальчиковский В.В.", "В.В. Пальчиковский", "thing"),
    ("Совещание 12.12", "Совещание 12.12", "none"),
]


@pytest.mark.parametrize("a, b, naming, rule", MATCH)
def test_names_that_match(a, b, naming, rule):
    assert names.rule({"label": {"ru": a}}, {"label": {"ru": b}}, naming) == rule
    assert names.rule({"label": {"ru": b}}, {"label": {"ru": a}}, naming) == rule


@pytest.mark.parametrize("a, b, naming", DIFFERENT)
def test_names_that_do_not_match(a, b, naming):
    assert names.rule({"label": {"ru": a}}, {"label": {"ru": b}}, naming) is None
    assert names.rule({"label": {"ru": b}}, {"label": {"ru": a}}, naming) is None


def test_norm_ignores_case_yo_punctuation_and_spaces():
    assert names.norm("  Пальчиковский   В.В. ") == names.norm("пальчиковский в в") == "пальчиковский в в"
    assert names.norm("Фёдоров") == "федоров"
    assert names.norm("ＡＣＭＥ") == "acme"                      # NFKC: полноширинные буквы


def test_label_equal_to_another_name():
    doc = {"label": {"ru": "Свод правил 20.13330"}, "aliases": ["СП 20.13330"]}
    assert names.rule({"label": {"ru": "СП 20.13330"}}, doc, "thing") == "other_name"
    assert names.rule(doc, {"label": {"ru": "сп 20 13330"}}, "thing") == "other_name"


def test_labels_in_other_languages_are_compared():
    assert names.rule({"label": {"ru": "Газпром", "en": "Gazprom"}}, {"label": {"en": "GAZPROM"}}, "thing") == "same_name"


def test_aliases_are_not_compared_with_each_other():
    a = {"label": {"ru": "Александр Ильин"}, "aliases": ["Саша"]}
    b = {"label": {"ru": "Александра Петрова"}, "aliases": ["Саша"]}
    assert names.rule(a, b, "person") is None


def test_long_labels_are_not_names():
    a = {"label": {"ru": "Иванов сказал что сроки сдвигаются"}}
    b = {"label": {"ru": "Иванов"}}
    assert names.rule(a, b, "person") is None


def test_keys_cover_full_names_and_words():
    assert names.keys({"label": {"ru": "В.В. Пальчиковский"}, "aliases": ["Вадим"]}) == {
        "n:в в пальчиковский", "n:вадим", "w:пальчиковский", "w:вадим"}
    assert names.keys({"label": {"ru": "Иванов сказал что сроки сдвигаются"}}) == {
        "n:иванов сказал что сроки сдвигаются"}
    assert names.keys({"kind": "note"}) == set()


def test_l2_combining_marks_stay_inside_a_word():
    assert names.norm("राम शर्मा") == "राम शर्मा"
    assert names.norm("राम शर्मा").split() == ["राम", "शर्मा"]


def test_l3_catalyst_merges_under_a_program_agent():
    from amemo import duplicates, identity, merges
    assert merges.CATALYST.startswith(identity.SERVICE_PREFIX) and duplicates.CATALYST == merges.CATALYST


# --- net-1: names.plain и names.fold («Люди», раздел «Имена») ---

@pytest.mark.parametrize("text", [
    "Анна Петрова", "Anna-Maria O'Neil", "李小龙", "Zoë", "Ελένη", "José María", "Лаборатория №5 (2026)",
    "R&D · Кухня", "😀 Ann", "देवनागरी", "e\u0301\u0302\u0303",        # три диакритики после буквы — можно
    "Аня\u2764\ufe0f",                    # один U+FE0F сразу после символа So
    "\U0001f469\u200d\U0001f4bb",          # U+200D между двумя So
    "\U0001f469\U0001f3fd\u200d\U0001f4bb",  # перед U+200D — тон кожи
    "\u1000\u103b\u1031\u102c\u103a",      # бирманское: Mc не считаются в MARKS_MAX
])
def test_plain_lets_ordinary_names_through(text):
    assert names.plain(text) == text


@pytest.mark.parametrize("text,index", [
    ("An\u200bna", 2),            # Cf: пробел нулевой ширины
    ("An\u00adna", 2),            # Cf: мягкий перенос
    ("Anna\u202e", 4),            # Cf: смена направления
    ("Anna\u00a0P", 4),           # Zs: не обычный пробел
    ("Anna\u2028P", 4),           # Zl
    ("Anna\tP", 4),               # Cc
    ("Anna\nP", 4),               # перевод строки — только в «О себе»
    ("Anna\U000f0000", 4),        # Co: частный знак
    ("Anna\u0378", 4),            # Cn: не назначен в Unicode этого Python
    ("A\u034fnna", 1),            # Default_Ignorable: соединитель графем (Mn)
    ("\u115fAnna", 0), ("A\u1160", 1), ("A\u17b4", 1), ("A\u17b5", 1), ("\u3164", 0), ("\uffa0", 0),
    ("A\u180b", 1), ("A\u180c", 1), ("A\u180d", 1), ("A\u180f", 1),
    ("A\ufe00", 1), ("A\ufe0f", 1), ("A\U000e0100", 1), ("A\U000e01ef", 1),
    ("\u2800", 0),                # пустой знак Брайля
    ("\u0301Anna", 0),            # диакритика не после буквы
    ("1\u0301", 1),
    ("A \u0301", 2),
    ("e\u0301\u0302\u0303\u0304", 4),   # четвёртая подряд
    ("Anna\ufe0f", 4),                   # буква + U+FE0F
    ("\u2764\ufe0f\ufe0f", 2),           # два U+FE0F подряд
    ("\u200d\U0001f469", 0),              # U+200D в начале
    ("\U0001f469\u200d", 1),              # в конце
    ("A\u200dB", 1),                     # между буквами
    ("\U0001f469\u200d\u200d\U0001f4bb", 1),  # цепочка невидимых подряд
    ("A\u200cB", 1),                     # U+200C — отказ
    ("A\u3000B", 1),                     # идеографический пробел — отказ
    ("1\ufe0f\u20e3", 1),                 # клавиша-цифра — отказ
])
def test_plain_refuses_hidden_characters_and_loose_marks(text, index):
    with pytest.raises(names.NotPlain) as e:
        names.plain(text)
    assert e.value.index == index


def test_plain_allows_a_line_break_only_with_lines():
    assert names.plain("Химик.\nЛюблю горы.", lines=True) == "Химик.\nЛюблю горы."
    with pytest.raises(names.NotPlain):
        names.plain("Химик.\r\nЛюблю горы.", lines=True)
    with pytest.raises(names.NotPlain):
        names.plain("\n\u0301", lines=True)          # после перевода строки диакритика снова не после буквы


@pytest.mark.parametrize("a,b", [
    ("Анна", "анна"),
    ("Anna", "ANNA"),
    ("Аnnа", "Anna"),                    # кириллические «А» и «а» среди латиницы
    ("Наташа", "наташа"),
    ("Zoë", "Zoe"),
    ("Алёна", "Алена"),
    ("José", "JOSE"),
    ("Ｊｏｓｅ", "Jose"),                 # NFKD: полная ширина
    ("An\u200bna", "Anna"),              # невидимое выброшено до сравнения
    ("A\ufe0fnna", "Anna"),
    ("Anna  Petrova", "anna petrova"),
    ("Anna\u00a0Petrova", "Anna Petrova"),
    ("Anna-Petrova", "Anna Petrova"),     # не буква и не цифра — пробел
    ("ΑΝΝΑ", "ANNA"),                    # греческие заглавные
    ("Βοb", "Bob"),                      # греческие «Β» и «ο»
    ("Strauß", "STRAUSS"),
    ("\U0001d400\U0001d427\U0001d427\U0001d41a", "Anna"),   # жирное математическое: NFKD, casefold, снова NFKD
    ("\u210cans", "Hans"),
    ("\U0001d5a0нна", "Анна"),
    ("\u210belen", "Helen"),
    ("Анна\u3164Петрова", "Анна Петрова"),   # пустой знак с шириной — пробел
    ("Анна\u2800Петрова", "Анна Петрова"),
    ("Анна\u3164", "Анна"),
])
def test_fold_makes_lookalike_names_equal(a, b):
    assert names.fold(a) == names.fold(b)


@pytest.mark.parametrize("a,b", [
    ("Анна", "Анну"), ("Anna", "Anne"), ("Иван", "Ивана"), ("Anna 2", "Anna 3"), ("Ли", "Лю"),
])
def test_fold_keeps_different_names_different(a, b):
    assert names.fold(a) != names.fold(b)


def test_fold_is_lowercase_latin_for_lookalikes_and_collapses_spaces():
    assert names.fold("  Аnnа · ВОРОН  ") == "anna bopoh"
    assert names.fold("") == ""
