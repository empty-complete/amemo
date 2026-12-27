"""Потерянный аккаунт (net-13; спецификация «Люди», «Потерянный аккаунт», «Заявление», «Окно «Проверить»»): `was` без
нажатия ничего не меняет; «Проверить» — только для знакомого прежнего id с прежней визиткой здесь."""
from datetime import date

from amemo import keys, people

pytest_plugins = ["test_service_write"]


def _keep(kb, seed: int, **kw) -> str:
    pair = keys.derive(bytes([seed]) * 16, "identity")
    kid = pair.id()
    env = people.sign_own(pair, kid, **({"name": "Анна", "n": people.next_n(date.today(), None),
                                          "today": date.today()} | kw))
    people.keep_card(kb, env, pair.public(), people.judge_card(env, pair.public())[1])
    return kid


def test_a_claim_of_an_unknown_old_id_gives_no_check_and_changes_nothing(kb):
    """Чужой сделал себе «прежнюю» и «новую» визитки: прежняя — «Не встречались», «Проверить» нет; без нажатия
    строки не соединяются."""
    old = _keep(kb, 101, about="anna.example.org")
    new = _keep(kb, 102, was=[old])
    page = people.person(kb, new, None)
    assert page["claim"]["was"] == old and page["claim"]["check"] is False and page["claim"]["old"] is True
    assert people.person(kb, old, None)["claims"] == 1
    assert kb.execute("SELECT count(*) FROM people_note WHERE one IS NOT NULL").fetchone()[0] == 0


def test_a_named_old_id_gives_check_with_the_old_text_and_same_person_joins(kb):
    """Прежний id назван мной («Имя у меня»): «Проверить» с текстом прежней визитки; «Один человек» соединяет, и
    заявление больше не показывается; «Нет» — тоже."""
    old = _keep(kb, 103, about="старый текст")
    new = _keep(kb, 104, about="новый текст", was=[old])
    people.set_label(kb, old, "Анна из лаборатории")
    claim = people.person(kb, new, None)["claim"]
    assert claim["check"] is True and claim["before"]["about"] == "старый текст" and claim["id"] == new
    people.one(kb, new, old)
    assert people.person(kb, new, None)["claim"] is None
