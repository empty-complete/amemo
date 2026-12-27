"""Потерянный аккаунт (net-13; спецификация «Люди», «Потерянный аккаунт», «Заявление», «Окно «Проверить»»): `was` без
нажатия ничего не меняет; «Проверить» — только для знакомого прежнего id с прежней визиткой здесь. Обе визитки,
называющие друг друга, — один человек без нажатия."""
import uuid
from datetime import date

import pytest

from amemo import crystals, keys, people

pytest_plugins = ["test_service_write"]
N = people.next_n(date.today(), None)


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


# --- обе визитки: у новой was, у прежней now («Кто кому кто») ---

def _id(seed: int) -> str:
    return keys.derive(bytes([seed]) * 16, "identity").id()


def _rows(kb) -> list[list[str]]:
    """Строки «Не встречались»: в каждой — она сама и соединённые с ней."""
    return sorted(sorted([r["who"], *(a["who"] for a in r["also"])]) for r in people.listing(kb, None)["not_met"])


def test_two_cards_that_name_each_other_are_one_row_and_one_side_alone_is_not(kb):
    """Одно `was` — заявление, один `now` — ничего; когда названы обе стороны, строка одна у всех: текст новой, прежний
    id под «раньше», «Имя у меня» прежней видно, заявления нет. В базе соединение не хранится."""
    old, new = _keep(kb, 110, about="старый текст"), _id(111)
    people.set_label(kb, old, "Аня из лаборатории")
    _keep(kb, 111, about="новый текст", was=[old])
    assert _rows(kb) == sorted([[old], [new]])                                   # only the new one says it
    assert people.person(kb, new, None)["claim"]["was"] == old
    _keep(kb, 110, now=new, n=N + 1)
    assert _rows(kb) == [sorted([old, new])]
    row = people.listing(kb, None)["not_met"][0]
    assert row["who"] == new and [(a["who"], a["label"]) for a in row["also"]] == [(old, "Аня из лаборатории")]
    page = people.person(kb, new, None)
    assert page["card"]["about"] == "новый текст" and page["claim"] is None
    assert page["ids"] == [{"id": new, "now": True, "by": None},
                           {"id": old, "now": False, "by": None, "until": date.today().isoformat()}]
    assert people.person(kb, old, None)["claims"] == 0
    assert kb.execute("SELECT count(*) FROM people_note WHERE one IS NOT NULL").fetchone()[0] == 0
    _keep(kb, 111, about="новый текст", n=N + 1)                                  # only the former one says it now
    assert _rows(kb) == sorted([[old], [new]])


def test_a_former_card_without_a_note_gives_its_row_and_page_to_the_new_one(kb):
    """Прежняя «Не встречались» без моих пометок: строка одна, страница прежнего id открывает новую."""
    old, new = _keep(kb, 112), _id(113)
    assert _rows(kb) == [[old]]
    _keep(kb, 113, was=[old])
    _keep(kb, 112, now=new, n=N + 1)
    assert _rows(kb) == [[new]]
    page = people.person(kb, old, None)
    assert page["who"] == new and [i["id"] for i in page["ids"]] == [new, old]


def _proven(kb, seed: int) -> tuple[str, str]:
    """Прежняя, названная мной, и новая: обе называют друг друга."""
    old, new = _keep(kb, seed), _id(seed + 1)
    people.set_label(kb, old, "Аня")
    _keep(kb, seed + 1, was=[old])
    _keep(kb, seed, now=new, n=N + 1)
    return old, new


def test_what_i_parted_by_hand_stays_apart(kb):
    """«Разделить» и «Разные люди» сильнее обеих визиток, и новая версия визитки их не снимает; «Один человек» снова
    соединяет."""
    old, new = _proven(kb, 114)
    people.separate(kb, old)                                                      # the button stands at the former one
    assert _rows(kb) == sorted([[old], [new]])
    assert people.person(kb, new, None)["claim"] is None
    _keep(kb, 115, about="ещё раз", was=[old], n=N + 1)
    assert _rows(kb) == sorted([[old], [new]])
    people.one(kb, new, old)
    assert _rows(kb) == [sorted([old, new])]
    one, two = _keep(kb, 116), _keep(kb, 117)
    people.set_label(kb, one, "Другая")
    people.apart(kb, two, one)                                                    # before the cards said anything
    _keep(kb, 117, was=[one], n=N + 1)
    _keep(kb, 116, now=two, n=N + 1)
    assert [one] in _rows(kb) and [two] in _rows(kb)


@pytest.mark.parametrize("mine,state,successor,joined", [
    (False, "barred", None, False), (False, "replaced", "other", False), (False, "replaced", "new", True),
    (True, "replaced", "other", False)])
def test_a_ban_or_another_successor_takes_the_joining_off(kb, mine, state, successor, joined):
    """Слово моего кристалла или моё о своём прежнем id: украденным ключом чужую визитку к моей строке не приставить."""
    old, new = _proven(kb, 118)
    following = {"other": _id(120), "new": new, None: None}[successor]
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, next_id) VALUES (%s, %s, %s, %s, 'import', %s)",
               (uuid.uuid4(), None if mine else uuid.uuid4(), old, state, following))
    assert (old in [i["id"] for i in people.person(kb, new, None)["ids"]]) is joined


def test_remove_marks_the_whole_joined_row(kb):
    old, new = _proven(kb, 121)
    people.remove(kb, new)
    listed = people.listing(kb, None, group="removed")
    assert listed["not_met"] == [] and [r["who"] for r in listed["removed_rows"]] == [new]
    people.remove(kb, new, back=True)
    assert _rows(kb) == [sorted([old, new])] and people.person(kb, old, None)["removed"] is False


def _met(kb) -> tuple[uuid.UUID, uuid.UUID]:
    """Анна пишет в моём облачном кристалле «Лаборатория»: её uid и кристалл."""
    from amemo import ids, records
    anna = uuid.uuid4()
    kb.execute("INSERT INTO person (uid, name) VALUES (%s, 'Анна')", (anna,))
    a = uuid.UUID(crystals.create(kb, "Лаборатория", agent="person:test")["id"])
    item = records.Item("atom", {"ref": "@a", "kind": "fact", "label": {"ru": "Шаг 300 мм"}})
    written = records.commit(kb, [item], agent="model:import", crystal=a)
    kb.execute("UPDATE changeset SET person = %s WHERE id = %s", (anna, written.changeset_id))
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name) VALUES (%s, 'lab', "
               "'https://lab.example.org', 'amt_x', %s, 'Лаборатория')", (ids.uuid7(), a))
    return anna, a


def _names(kb, person, crystal, kid: str) -> None:
    """Сервер кристалла назвал id этого человека."""
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, %s, 'bound', 'server')",
               (person, crystal, kid))


def test_the_word_of_a_server_outside_its_crystal_joins_nobody(kb):
    """Анна пишет в кристалле A, а сервер B назвал её uid чужой прежний id: её строка с новой визиткой не соединяется.
    Тот же id назвал кристалл A — соединяется: строка одна, «Знакомы», имя и текст новой."""
    anna, a = _met(kb)
    old, new = _keep(kb, 123), _id(124)
    _keep(kb, 124, name="Анна Новая", about="новый текст", was=[old])
    _keep(kb, 123, now=new, n=N + 1)
    _names(kb, anna, uuid.uuid4(), old)
    assert people.person(kb, new, None)["also"] == [] and people.person(kb, str(anna), None)["also"] == []
    kb.execute("UPDATE person_key SET crystal = %s WHERE id = %s", (a, old))
    listed = people.listing(kb, None)
    assert [(r["who"], r["name"], [x["who"] for x in r["also"]]) for r in listed["met"]] == \
        [(new, "Анна Новая", [str(anna)])] and listed["not_met"] == []


def test_a_server_joins_no_card_to_a_person_another_server_names_by_another_id(kb):
    """У Анны здесь нет ни одного текста, но её сервер назвал её id. Другой сервер назвал тому же uid свой id и дал две
    визитки, которые называют друг друга: к строке Анны они не пристают."""
    anna, mine = uuid.uuid4(), _keep(kb, 129, name="Анна", about="настоящая")
    kb.execute("INSERT INTO person (uid, name) VALUES (%s, 'Анна')", (anna,))
    old, new = _keep(kb, 127), _id(128)
    _keep(kb, 128, name="Анна Новая", about="чужой текст", was=[old])
    _keep(kb, 127, now=new, n=N + 1)
    _names(kb, anna, uuid.uuid4(), old)
    assert people._owners(kb, [old]) == {old: (str(anna), True)}                  # nobody else names her: as before
    _names(kb, anna, uuid.uuid4(), mine)
    assert people._owners(kb, [old, mine]) == {old: (str(anna), False), mine: (str(anna), False)}
    assert [str(anna), new] not in _rows(kb) and people.person(kb, new, None)["also"] == []


def test_a_pair_whose_person_also_writes_elsewhere_is_offered_not_called_a_stranger(kb):
    """read-28 rows-2: обе визитки называют друг друга, но «Лаборатория» этого id не назвала. Само не соединяется, а
    страница новой называет Анну и её кристалл и предлагает «Один человек»; «Прежней визитки нет» не говорится."""
    anna, _ = _met(kb)
    old, new = _keep(kb, 125), _id(126)
    _names(kb, anna, uuid.uuid4(), old)
    _keep(kb, 126, name="Анна Новая", was=[old])
    assert people.person(kb, new, None)["claim"]["both"] is False                 # прежняя ещё ничего не сказала
    _keep(kb, 125, now=new, n=N + 1)
    claim = people.person(kb, new, None)["claim"]
    assert (claim["both"], claim["check"], claim["old"], claim["before"]) == (True, False, True, None)
    assert (claim["who"], claim["name"]) == (str(anna), "Анна")
    assert claim["met"] == [{"crystal": "Лаборатория", "host": None}]
    people.one(kb, new, claim["who"])
    assert people.person(kb, new, None)["claim"] is None
    assert [x["who"] for x in people.person(kb, new, None)["also"]] == [str(anna)]


def test_the_page_opened_at_a_record_shows_the_new_card_and_the_new_id(kb):
    """read-28 rows-1: имя у записи открывает страницу по uid, а кристалл знает у него только прежний id."""
    anna, a = _met(kb)
    old, new = _keep(kb, 127, about="старый текст"), _id(128)
    _names(kb, anna, a, old)
    _keep(kb, 128, name="Анна Новая", about="новый текст", was=[old])
    _keep(kb, 127, now=new, n=N + 1)
    page = people.person(kb, str(anna), None)
    assert page["card"]["about"] == "новый текст" and page["claim"] is None and page["claims"] == 0
    assert [(i["id"], i["now"], i.get("until")) for i in page["ids"]] == \
        [(new, True, None), (old, False, date.today().isoformat())]


def test_clearing_and_the_limits_leave_the_new_card_of_a_known_person(kb):
    """read-28 rows-0: соединение нигде не хранится, поэтому визитка нового id знакомого не должна уйти как «Не
    встречались»: ни у названного кристаллом, ни у названного мной; её новая версия читается и без «Получать»."""
    from amemo import people_net
    anna, a = _met(kb)
    old, new = _keep(kb, 129), _id(130)
    _names(kb, anna, a, old)
    _keep(kb, 130, name="Анна Новая", was=[old])
    _keep(kb, 129, now=new, n=N + 1)
    mine, his = _proven(kb, 131)
    stranger = _keep(kb, 133)
    assert people_net._known(kb, new) and people_net._known(kb, his) and not people_net._known(kb, stranger)
    people_net.trim_home(kb)                                                       # ни на одном сервере: ушли бы все
    assert people_net.clear(kb) == {"cleared": 0}
    held = {r[0] for r in kb.execute("SELECT id FROM people_card WHERE signed IS NOT NULL").fetchall()}
    assert held == {old, new, mine, his}
    assert [r["who"] for r in people.listing(kb, None)["met"]] == [new]


def test_a_former_id_without_a_row_is_parted_at_its_line(kb):
    """read-28 rows-3: обе визитки никому здесь не знакомы: «Разделить» стоит у строки «раньше: …» и остаётся в силе."""
    old, new = _keep(kb, 134), _id(135)
    _keep(kb, 135, was=[old])
    _keep(kb, 134, now=new, n=N + 1)
    line = people.person(kb, new, None)["ids"][1]
    assert (line["id"], line["both"]) == (old, True)
    people.separate(kb, new)
    page = people.person(kb, new, None)
    assert [i["id"] for i in page["ids"]] == [new] and page["claim"] is None and _rows(kb) == [[new]]
