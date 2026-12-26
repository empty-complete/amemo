"""Визитка (net-12; спецификация «Люди», раздел «Визитка»): подпись ключом человека, правила полей, номер по дню,
победа большего `n`, порог. Проверки без базы — проверка визитки; с базой — что лежит в people_card."""
from datetime import date

import pytest

from amemo import keys, people

pytest_plugins = ["test_service_write"]

TODAY = date(2026, 12, 24)
N = people.next_n(TODAY, None)
PAIR = keys.derive(bytes(range(16)), "identity")
OTHER = keys.derive(bytes(range(1, 17)), "identity")
ID = keys.key_id(PAIR.public())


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


def test_show_signs_the_draft_with_the_person_s_key_and_remove_keeps_the_text(start, kb):
    """«Показать» делает ключ из `none`, подписывает черновик и отмечает кристалл; «Убрать» — отзыв без пароля, текст
    уходит обратно в черновик. Модели — 403 на каждом адресе своей визитки."""
    from amemo import ids
    from test_service_write import V1

    remote = str(ids.uuid7())
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (remote,))
    person = start(person=True)
    assert person.post(f"{V1}/people/me/show").status_code == 409             # no crystal chosen yet
    assert person.put(f"{V1}/people/me", json={"about": "lab.example.org", "where": [remote]}).status_code == 200
    shown = person.post(f"{V1}/people/me/show")
    assert shown.status_code == 200, shown.text
    body = shown.json()
    assert body["card"]["about"] == "lab.example.org" and body["card"]["gone"] is False
    assert body["crystals"] == [{"remote": remote, "crystal": "Лаборатория", "want": True, "result": None}]
    signed = kb.execute("SELECT signed FROM people_card WHERE id = %s", (body["id"],)).fetchone()[0]
    assert '"what":"card"' in signed and "uid" not in signed and remote not in signed
    gone = person.post(f"{V1}/people/me/remove").json()
    assert gone["card"]["gone"] is True and gone["draft"]["about"] == "lab.example.org"
    assert not any(c["want"] for c in gone["crystals"])
    model = start()
    for method, path in (("GET", "/people/me"), ("PUT", "/people/me"), ("POST", "/people/me/show"),
                         ("POST", "/people/me/remove")):
        assert model.request(method, f"{V1}{path}", json={}).status_code == 403, path
