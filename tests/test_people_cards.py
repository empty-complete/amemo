"""Визитка (net-12; спецификация «Люди», раздел «Визитка»): подпись ключом человека, правила полей, номер по дню,
победа большего `n`, порог. Проверки без базы — проверка визитки; с базой — что лежит в people_card."""
from datetime import date

import pytest

from amemo import db, keys, people

TODAY = date(2026, 12, 24)
N = people.next_n(TODAY, None)
PAIR = keys.derive(bytes(range(16)), "identity")
OTHER = keys.derive(bytes(range(1, 17)), "identity")
ID = keys.key_id(PAIR.public())


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def card(**kw):
    fields = {"name": "Анна Петрова", "about": "Лаборатория, lab.example.org", "n": N, "today": TODAY} | kw
    return people.sign_own(PAIR, ID, **fields)


def test_a_signed_card_fits_and_a_changed_field_or_another_key_does_not():
    verdict, fields = people.judge_card(card(), PAIR.public(), today=TODAY)
    assert verdict == "fits" and fields["name"] == "Анна Петрова" and fields["n"] == 35700 == N
    env = card()
    assert people.judge_card({**env, "signed": env["signed"].replace("Анна", "Инна")}, PAIR.public(),
                             today=TODAY)[0] == "bad"
    assert people.judge_card(env, OTHER.public(), today=TODAY)[0] == "bad"
    foreign = {**env, "signed": env["signed"].replace(keys.SET, "slh-dsa-sha2")}
    assert people.judge_card(foreign, PAIR.public(), today=TODAY)[0] in ("bad", "unchecked")


def test_n_belongs_to_its_day_and_a_card_from_the_future_waits_aside():
    with pytest.raises(people.CardError):
        card(n=N + 100)                                     # n of the next day with at of today
    ahead = people.sign_own(PAIR, ID, name="Анна", n=people.next_n(date(2026, 12, 27), None),
                            today=date(2026, 12, 27))
    assert people.judge_card(ahead, PAIR.public(), today=TODAY)[0] == "aside"
    assert people.next_n(TODAY, N) == N + 1                # the same day: the next counter
    assert people.next_n(TODAY, N + 500) == N + 501        # a day ahead of the clock keeps its day
    with pytest.raises(people.CardError) as late:
        people.next_n(TODAY, N + 99)
    assert late.value.code == "later"


def test_fields_go_together_as_the_rules_say():
    with pytest.raises(people.CardError) as hidden:
        card(name="Анна\u200b")
    assert hidden.value.code == "hidden_character"
    with pytest.raises(people.CardError):
        card(name="А" * 81)
    with pytest.raises(people.CardError):
        card(about="\n".join(["строка"] * 11))
    with pytest.raises(people.CardError):
        card(was=[ID])                                      # «раньше я был» — другой id
    gone = people.sign_own(PAIR, ID, n=N + 1, today=TODAY, gone=True)
    verdict, fields = people.judge_card(gone, PAIR.public(), today=TODAY)
    assert verdict == "fits" and fields["gone"] and fields["name"] is None
    pointer = people.sign_own(PAIR, ID, n=N + 2, today=TODAY, now=keys.key_id(OTHER.public()))
    assert people.judge_card(pointer, PAIR.public(), today=TODAY)[1]["now_id"] == keys.key_id(OTHER.public())


def test_the_larger_n_wins_and_a_threshold_holds_older_versions(kb):
    first, second = card(), card(about="новое", n=N + 1)
    for env in (second, first):                            # order of arrival does not matter
        verdict, fields = people.judge_card(env, PAIR.public(), today=TODAY)
        people.keep_card(kb, env, PAIR.public(), fields)
    assert kb.execute("SELECT n, about FROM people_card WHERE id = %s", (ID,)).fetchone() == (N + 1, "новое")
    assert people.keep_card(kb, second, PAIR.public(), people.judge_card(second, PAIR.public(), today=TODAY)[1]) \
        == "same"
    people.threshold(kb, ID, today=TODAY)
    assert people.keep_card(kb, second, PAIR.public(), people.judge_card(second, PAIR.public(), today=TODAY)[1]) \
        == "older"
    assert kb.execute("SELECT signed, until FROM people_card WHERE id = %s", (ID,)).fetchone() == \
        (None, date(2027, 12, 24))
