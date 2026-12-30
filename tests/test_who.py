"""Whom a name in a note means: the comparison, the decision and what an answer teaches (amemo/catalyst/who.py)."""
import uuid

import pytest

from amemo.catalyst import who

ANNA, ANNE, TIM = (uuid.UUID(int=i) for i in (1, 2, 3))


@pytest.mark.parametrize("one, other", [
    ("Анна", "Анной"), ("Яна", "Яны"), ("Тимур", "Тимура"), ("Павел", "Павлом"), ("Максим", "Максима"),
    ("Андрей", "Андрея"), ("Юлия", "Юлии"), ("Игорь", "Игоря"), ("Олег", "Олегом"), ("Белова", "Беловой"),
    ("Пётр", "Петра"), ("Александр", "Александра"), ("Anna", "Anna's")])
def test_a_name_is_the_same_in_every_case(one, other):
    assert who.key(one) == who.key(other)


@pytest.mark.parametrize("one, other", [("Анна", "Аня"), ("Марина", "Мария"), ("Оля", "Олег"), ("Инна", "Инга"),
                                        ("Петров", "Пётр"), ("Anna", "Annabel")])
def test_another_name_is_another(one, other):
    assert who.key(one) != who.key(other)


@pytest.mark.parametrize("name, fits", [
    ("Анну", True), ("Анны Беловой", True), ("Беловой Анны", True), ("А. Белова", True), ("Аня", True),
    ("Анна Ким", False), ("А.", False), ("Анна Ивановна Белова", False)])
def test_every_word_of_the_name_must_be_hers(name, fits):
    assert who.fits(name, ["Анна Белова", "Аня"]) is fits


bind, ask, drop = "bind", "ask", "drop"


@pytest.mark.parametrize("fit, rows, full, expected", [
    ([ANNA], [], False, (bind, ANNA, True)),
    ([ANNA], [], True, (bind, ANNA, True)),
    ([], [], False, (ask, "who", ())),
    ([ANNA, ANNE], [], False, (ask, "which", (ANNA, ANNE))),
    # answered before: that one, and he looks again
    ([ANNA, ANNE], [(ANNE, True)], False, (bind, ANNE, False)),
    # an answer about a word that is no name of hers
    ([], [(TIM, True)], False, (bind, TIM, True)),
    # one «no»: the bare word asks, the last answer first; the full name binds
    ([ANNA], [(ANNE, True), (ANNA, False), (ANNA, True)], False, (ask, "which", (ANNE, ANNA))),
    ([ANNA], [(ANNA, False)], False, (ask, "which", (ANNA,))),
    ([ANNA], [(ANNA, False)], True, (bind, ANNA, True)),
    # three equal answers in a row after it
    ([ANNA], [(ANNA, True)] * 3 + [(ANNA, False)], False, (bind, ANNA, True)),
    ([ANNA], [(ANNA, True)] * 2 + [(ANNA, False)], False, (ask, "which", (ANNA,))),
    # not a person: never again, until another answer
    ([ANNA], [(None, True)], False, (drop,)),
    ([ANNA], [(ANNA, True), (None, True)], False, (bind, ANNA, True)),
])
def test_what_becomes_of_a_name(fit, rows, full, expected):
    got = who.decide(fit, rows, full=full)
    assert expected == {bind: (got.do, got.person, got.sure), ask: (got.do, got.kind, got.options),
                        drop: (got.do,)}[got.do]


def test_a_doubt_of_the_note_and_a_lost_record():
    assert who.decide([ANNA], [], full=False, sure=False).sure is False
    assert who.decide([], [(TIM, True)], full=False, alive=lambda person: False).kind == "who"
