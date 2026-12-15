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
