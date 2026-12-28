"""Визитка (net-12; спецификация «Люди», раздел «Pass Card»): подпись ключом человека, правила полей, номер по дню,
победа большего `n`, порог. Проверки без базы — проверка визитки; с базой — что лежит в people_card."""
import uuid
from datetime import date, timedelta

import pytest

from amemo import keys, people

pytest_plugins = ["test_service_write", "test_team_service"]   # фикстуры kb и world

TODAY = date(2026, 12, 24)
N = people.next_n(TODAY, None)
PAIR = keys.derive(bytes(range(16)), "identity")
OTHER = keys.derive(bytes(range(1, 17)), "identity")
ID = keys.key_id(PAIR.public())


def card(**kw):
    fields = {"name": "Анна Петрова", "about": "Лаборатория, lab.example.org", "n": N, "today": TODAY} | kw
    return people.sign_own(PAIR, ID, **fields)


def test_people_row_only_shows_the_words_of_a_current_card():
    one = {"who": "one", "name": "A", "num": None, "label": None, "removed": False}
    for gone in (False, True):
        signed = {"gone": gone, "id": "key", "about": "Books"}
        row = people._row([{**one, "card": signed}], {})
        assert row["about"] == (None if gone else "Books")
        assert row["portrait"] == (None if gone else "key")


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
    with pytest.raises(people.CardError):                  # n of the next day with at of today
        people.card_fields({"v": keys.VERSION, "set": keys.SET, "what": "card", "at": TODAY.isoformat(), "id": ID,
                            "n": N + 100, "name": "Анна"})
    ahead = people.sign_own(PAIR, ID, name="Анна", n=people.next_n(date(2026, 12, 27), None),
                            today=date(2026, 12, 27))
    assert people.judge_card(ahead, PAIR.public(), today=TODAY)[0] == "aside"
    assert people.next_n(TODAY, N) == N + 1                # the same day: the next counter
    assert people.next_n(TODAY, N + 500) == N + 501        # a day ahead of the clock keeps its day
    with pytest.raises(people.CardError) as late:
        people.next_n(TODAY, N + 99)
    assert late.value.code == "later"


def test_a_number_on_the_day_of_a_later_former_card_signs_that_day():
    """signatures-5: прежняя своя визитка — завтрашняя (другой часовой пояс); следующий номер остаётся на её дне, и
    подпись ставит этот день, а не сегодня: «Показать», «Изменить», «Убрать» не падают с bad."""
    tomorrow = people.next_n(date.fromordinal(TODAY.toordinal() + 1), None)
    env = people.sign_own(PAIR, ID, name="Анна Петрова", n=people.next_n(TODAY, tomorrow), today=TODAY)
    assert keys.parse_signed(env["signed"])["at"] == people.card_day(tomorrow + 1).isoformat()
    assert people.judge_card(env, PAIR.public(), today=TODAY)[0] == "fits"


def test_a_former_card_far_in_the_future_is_dropped_and_numbers_start_from_today(kb):
    """signatures-5: часы были впереди на месяц — такую визитку не взял ни один сервер; номер снова от сегодня."""
    later = date.fromordinal(TODAY.toordinal() + 30)
    env = people.sign_own(PAIR, ID, name="Анна Петрова", n=people.next_n(later, None), today=later)
    people.keep_card(kb, env, PAIR.public(), people.judge_card(env, PAIR.public(), today=later)[1])
    assert people._former_n(kb, ID, TODAY) is None
    assert people.next_n(TODAY, people._former_n(kb, ID, TODAY)) == N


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


@pytest.mark.parametrize("days,old", [(364, False), (365, False), (366, True)])
def test_only_a_card_with_a_text_grows_too_old(days, old):
    n = 10_000
    today = people.card_day(n) + timedelta(days=days)

    def fields(**kw):
        return people.judge_card(people.sign_own(PAIR, ID, n=n, today=today, **kw), PAIR.public(), today=today)[1]
    assert people.aged(fields(name="Анна"), today) is old
    assert not people.aged(fields(now=OTHER.id()), today) and not people.aged(fields(gone=True), today)


def _locked(kb, monkeypatch):
    """Свой ключ заперт паролем: секрет открывает только opener. Кристалл отмечен, сервер ещё ничего не ответил."""
    from amemo import ids, keyfile
    from amemo.keyfile import KeyfileError
    me, remote, secret = str(uuid.uuid4()), str(ids.uuid7()), bytes(range(16))

    def opened(state, opener):
        if opener is None:
            raise KeyfileError("bad_request", "the password", 400)
        return secret
    monkeypatch.setattr(keyfile, "read", lambda state: {"person": {"state": "locked"}})
    monkeypatch.setattr(keyfile, "opened", opened)
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (remote,))
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, NULL, %s, 'own', 'here')", (me, ID))

    def show(about: str = "", day=TODAY):
        people.save_draft(kb, me, {"about": about, "where": [remote]})
        return people.show(kb, None, me, "Анна", {"password": "x"}, today=day)

    def remove(day=TODAY):
        return people.remove_own(kb, None, me, "Анна", today=day)
    return show, remove


def _here(kb) -> tuple:
    """(номер, подписанный ли это отзыв) своей визитки."""
    return kb.execute("SELECT n, gone AND signed IS NOT NULL FROM people_card WHERE id = %s", (ID,)).fetchone()


def test_a_card_is_removed_everywhere_without_the_password_it_was_shown_with(kb, monkeypatch):
    """Отзыв подписан вместе с визиткой: «Убрать» без пароля кладёт его и через 200 дней. Второе нажатие, пока сервер
    не ответил, его не портит: обмен несёт подписанный отзыв. Показать снова — номер больше."""
    from amemo import people_net
    show, remove = _locked(kb, monkeypatch)
    assert show("раз")["revocable"] is True
    later = TODAY + timedelta(days=200)
    for _ in range(2):
        gone = remove(later)
        assert _here(kb) == (N + 1, True) and gone["revocable"] is True
        assert [(c["want"], c["result"]) for c in gone["crystals"]] == [(False, "remove")]
    assert gone["draft"]["about"] == "раз"
    server = _ClickedMeanwhile(kb, "SELECT 1")
    remote = type("R", (), {"id": gone["crystals"][0]["remote"], "name": "lab"})()
    assert people_net._send_own(kb, remote, server) == 1 and [m for m, _ in server.calls] == ["PUT"]
    assert show("раз", later)["card"]["gone"] is False and _here(kb)[0] > N + 1


@pytest.mark.parametrize("change", ["another computer", "a hundredth version", "another id"])
def test_a_revocation_signed_for_another_card_is_not_used(kb, monkeypatch, change):
    """Номер уже занят версией с другого компьютера, номеров за день больше нет, отзыв подписан прежним id: остаётся
    порог, и визитку уберёт сервер по токену."""
    show, remove = _locked(kb, monkeypatch)
    if change == "a hundredth version":
        env = card(n=N + 98)
        people.keep_card(kb, env, PAIR.public(), people.judge_card(env, PAIR.public(), today=TODAY)[1])
    show("раз")
    if change == "another computer":
        env = card(n=N + 1, about="с другого компьютера")
        people.keep_card(kb, env, PAIR.public(), people.judge_card(env, PAIR.public(), today=TODAY)[1])
    if change == "another id":
        kb.execute("UPDATE meta SET value = jsonb_set(value, '{id}', to_jsonb(%s::text)) WHERE key = 'people_gone'",
                   (OTHER.id(),))
    assert remove()["revocable"] is False
    assert _here(kb)[1] is False and kb.execute("SELECT signed FROM people_card").fetchone() == (None,)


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
    assert body["crystals"] == [{"remote": remote, "crystal": "Лаборатория", "want": True, "result": None,
                                 "older": False, "crystal_id": None}]
    # the same text once more: the server is asked again (its administrator may have closed the id and opened it)
    kb.execute("UPDATE people_there SET result = 'removed', n = 5")
    assert [c["result"] for c in person.post(f"{V1}/people/me/show").json()["crystals"]] == [None]
    assert kb.execute("SELECT n FROM people_there").fetchall() == [(5,)]
    # the tick taken away before the server answered about this version: the former one may lie there, it is removed
    other = str(ids.uuid7())
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'shop', 'https://shop.example.org', "
               "'amt_y', 'Магазин')", (other,))
    assert person.put(f"{V1}/people/me", json={"about": "lab.example.org", "where": [other]}).status_code == 200
    moved = {c["remote"]: (c["want"], c["result"]) for c in person.post(f"{V1}/people/me/show").json()["crystals"]}
    assert moved == {remote: (False, "unshow"), other: (True, None)}
    kb.execute("DELETE FROM remote WHERE id = %s", (other,))
    signed = kb.execute("SELECT signed FROM people_card WHERE id = %s", (body["id"],)).fetchone()[0]
    assert '"what":"card"' in signed and "uid" not in signed and remote not in signed
    gone = person.post(f"{V1}/people/me/remove").json()
    assert gone["card"]["gone"] is True and gone["draft"]["about"] == "lab.example.org"
    assert not any(c["want"] for c in gone["crystals"])
    model = start()
    for method, path in (("GET", "/people/me"), ("PUT", "/people/me"), ("POST", "/people/me/show"),
                         ("POST", "/people/me/remove"), ("DELETE", "/people/me/former")):
        assert model.request(method, f"{V1}{path}", json={}).status_code == 403, path


# --- сервер и обмен (net-12; «Как Pass Card едут», «Адреса», «Убрать») ---

@pytest.mark.parametrize("ids,kid,fields,word", [
    ({ID: "bound"}, ID, {}, None),
    ({ID: "waiting"}, ID, {}, None),                                  # принятого id у uid ещё не было
    ({ID: "waiting", "B" * 43: "bound"}, ID, {}, "wait"),
    ({"B" * 43: "bound"}, ID, {}, "other"),
    ({}, ID, {}, "wait"),                                             # ключа у uid сервер ещё не знает
    ({ID: "replaced"}, ID, {"gone": True}, None),
    ({ID: "replaced"}, ID, {}, "other"),
    ({ID: "barred"}, ID, {}, "removed"),
])
def test_the_server_s_word_for_an_own_card_follows_its_table(ids, kid, fields, word):
    from amemo import people_net
    assert people_net.own_word(ids, kid, {"gone": False, "now_id": None} | fields) == word


def test_a_card_signed_for_an_id_by_another_key_is_bad():
    """Подделать нельзя: подпись чужим ключом под чужим id не сходится, сколько бы ключ ни подходил к подписи."""
    forged = people.sign_own(OTHER, ID, name="Анна Петрова", n=N, today=TODAY)
    assert people.judge_card(forged, OTHER.public(), today=TODAY)[0] == "bad"
    from amemo import people_net
    env = {**forged, "public": {ID: keys.b64url(OTHER.public())}}
    assert people_net._public_of(env, ID) is None


def _member(kb, world, role="member"):
    from test_person_keys import Who, present, principal
    who = Who(41 if role == "member" else 42)
    present(kb, world[role]["uid"], who, "invite")
    import dataclasses
    return who, dataclasses.replace(principal(kb, world[role]), role=role)


def _own(who, **kw):
    env = people.sign_own(who.pair, who.id, **({"name": "Борис", "about": "b.example.org", "n": people.next_n(
        date.today(), None), "today": date.today()} | kw))
    return {**env, "public": {who.id: keys.b64url(who.pair.public())}}


def test_a_member_lays_the_own_card_and_the_list_gives_it_to_everybody(kb, world):
    """Участник с принятым id кладёт свою визитку: kept, тот же раз — same; список отдаёт её без uid; убранная токеном
    — порог, список её не называет; чужую визитку читатель не несёт — 403."""
    from amemo import people_net, sync_docs
    crystal = sync_docs.team_crystal(kb)
    boris, member = _member(kb, world)
    env = _own(boris)
    assert people_net.take(kb, member, {"cards": [env], "mine": [boris.id]}, crystal=crystal)["results"] == ["kept"]
    assert people_net.take(kb, member, {"cards": [env], "mine": [boris.id]}, crystal=crystal)["results"] == ["same"]
    page = people_net.listing(kb, after=0, limit=100)
    assert [c["signed"] for c in page["cards"]] == [env["signed"]] and world["member"]["uid"] not in str(page)
    assert people_net.server_state(kb)["people"] >= page["next"] > 0
    vera, reader = _member(kb, world, "reader")
    with pytest.raises(people_net.CardsRefused) as refused:
        people_net.take(kb, reader, {"cards": [env], "mine": [vera.id]}, crystal=crystal)
    assert refused.value.status == 403
    assert people_net.delete_mine(kb, member.person, crystal=crystal) == {"removed": 1, "held": []}
    assert people_net.listing(kb, after=0, limit=100)["cards"] == []
    assert people_net.take(kb, member, {"cards": [env], "mine": [boris.id]}, crystal=crystal)["results"] == ["kept"]


def test_a_closed_or_declined_id_loses_its_card_on_the_server(kb, world):
    """«Убрать с сервера» закрывает id: визитку не положить (removed), журнал people_close; открыть — снова kept.
    Отклонённый администратором id (barred) теряет визитку в той же транзакции (people.closed)."""
    from amemo import people_net, person_keys, sync_docs
    crystal = sync_docs.team_crystal(kb)
    boris, member = _member(kb, world)
    env = _own(boris)
    people_net.take(kb, member, {"cards": [env], "mine": [boris.id]}, crystal=crystal)
    admin = uuid.UUID(world["admin"]["uid"])
    people_net.close_id(kb, boris.id, actor=admin, close=True)
    assert people_net.take(kb, member, {"cards": [env], "mine": [boris.id]}, crystal=crystal)["results"] == \
        ["removed"]
    assert kb.execute("SELECT count(*) FROM access_log WHERE action = 'people_close'").fetchone()[0] == 1
    people_net.close_id(kb, boris.id, actor=admin, close=False)
    assert people_net.take(kb, member, {"cards": [env], "mine": [boris.id]}, crystal=crystal)["results"] == ["kept"]
    with kb.transaction():
        person_keys._set_state(kb, member.person, crystal, boris.id, "barred", "admin")
        person_keys._bind_people(kb, member.person, boris.id, "barred")
    assert kb.execute("SELECT signed FROM people_card WHERE id = %s", (boris.id,)).fetchone()[0] is None


def test_a_member_who_names_another_s_id_cannot_take_that_card_off_the_server(kb, world):
    """signatures-2: Вера назвала id Бориса своим (строка позже его). DELETE /people/cards/me Веры и «Отклонить» её id
    не снимают визитку Бориса: id держит тот, кто предъявил его первым."""
    from amemo import people_net, person_keys, sync_docs
    crystal = sync_docs.team_crystal(kb)
    boris, member = _member(kb, world)
    people_net.take(kb, member, {"cards": [_own(boris)], "mine": [boris.id]}, crystal=crystal)
    vera = uuid.UUID(world["reader"]["uid"])
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, seen, since) VALUES (%s, %s, %s, 'waiting', "
               "'put', now() + interval '1 second', now() + interval '1 second')", (vera, crystal, boris.id))
    assert people.holder(kb, boris.id, crystal) == str(member.person)
    assert people_net.delete_mine(kb, vera, crystal=crystal)["removed"] == 0
    with kb.transaction():
        person_keys._set_state(kb, vera, crystal, boris.id, "barred", "admin")
        person_keys._bind_people(kb, vera, boris.id, "barred")
    assert kb.execute("SELECT signed FROM people_card WHERE id = %s", (boris.id,)).fetchone()[0] is not None
    assert [keys.parse_signed(c["signed"])["id"] for c in people_net.listing(kb, after=0, limit=100)["cards"]] \
        == [boris.id]


def test_an_id_accepted_later_still_belongs_to_the_one_who_presented_it_first(kb, world):
    """read-7 keys-people-0: Борис ждёт с дня 0, Вера назвала его id в день 1, в день 7 id Бориса принят (since
    сдвинулся). id держит Борис: DELETE /people/cards/me Веры ничего не снимает."""
    from amemo import people_net, sync_docs
    crystal = sync_docs.team_crystal(kb)
    boris, member = _member(kb, world)
    people_net.take(kb, member, {"cards": [_own(boris)], "mine": [boris.id]}, crystal=crystal)
    vera = uuid.UUID(world["reader"]["uid"])
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, seen, since) VALUES (%s, %s, %s, 'waiting', "
               "'put', now() + interval '1 day', now() + interval '1 day')", (vera, crystal, boris.id))
    kb.execute("UPDATE person_key SET since = now() + interval '7 days' WHERE person = %s AND crystal = %s AND id = %s",
               (member.person, crystal, boris.id))
    assert people.holder(kb, boris.id, crystal) == str(member.person)
    assert people_net.delete_mine(kb, vera, crystal=crystal) == {"removed": 0, "held": [boris.id]}


def test_a_card_named_by_another_crystal_never_replaces_the_known_one_by_date(kb):
    """signatures-3: кристалл A назвал id X человека раньше, кристалл B позже назвал свой Z и дал визитку Z с датой
    завтра. На странице — визитка X; визитка Z — отдельно, «по словам: B»."""
    from amemo import crystals
    from test_person_keys import Who
    uid = uuid.uuid4()
    kb.execute("INSERT INTO person (uid, name) VALUES (%s, 'Анна')", (uid,))
    a = uuid.UUID(crystals.create(kb, "Лаборатория", agent="person:test")["id"])
    b = uuid.UUID(crystals.create(kb, "Чужой", agent="person:test")["id"])
    real, fake = Who(51), Who(52)
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, seen, since) VALUES "
               "(%s, %s, %s, 'bound', 'server', now() - interval '2 days', now() - interval '2 days'), "
               "(%s, %s, %s, 'bound', 'server', now(), now())", (uid, a, real.id, uid, b, fake.id))
    today = date.today()
    for who, about, day in ((real, "настоящая", today), (fake, "подменённая", today + timedelta(days=1))):
        env = people.sign_own(who.pair, who.id, name="Анна", about=about, n=people.next_n(day, None), today=day)
        verdict, fields = people.judge_card(env, who.pair.public(), today=today)
        assert verdict == "fits"
        people.keep_card(kb, env, who.pair.public(), fields)
    card = people.person(kb, str(uid), None)["card"]
    assert card["about"] == "настоящая" and card["by"] == "Лаборатория"
    assert [(o["about"], o["by"]) for o in card["others"]] == [("подменённая", "Чужой")]


class _Answer:
    def __init__(self, status, body=None):
        self.status, self._body = status, body

    def json(self):
        return self._body


class _Server:
    """Сервер для обмена своего amemo: список визиток и ответы PUT, каждый запрос записан."""

    def __init__(self, cards, top):
        self.cards, self.top, self.calls = cards, top, []

    def request(self, method, path, json_body=None):
        self.calls.append((method, path))
        if method == "GET":
            return _Answer(200, {"cards": self.cards, "next": self.top, "more": False})
        return _Answer(200, {"results": ["kept"]})


class _Refusing:
    """Сервер, который на PUT отвечает словом word, а DELETE /people/cards/me — status."""

    def __init__(self, word, status=204):
        self.word, self.status, self.calls = word, status, []

    def request(self, method, path, json_body=None):
        self.calls.append((method, path))
        if method == "PUT":
            return _Answer(200, {"results": [self.word]})
        return _Answer(self.status, {})


def test_a_revocation_the_server_did_not_take_goes_by_the_token_and_waits_until_it_does(kb):
    """signatures-4: «Убрать» дал ответ later (десятая версия дня) — визитку убирает DELETE /people/cards/me; строка
    уходит только после 200/204/404, иначе остаётся для следующего обмена."""
    from amemo import ids, people_net
    remote = type("R", (), {"id": ids.uuid7(), "name": "lab"})()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (remote.id,))
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, NULL, %s, 'own', 'here')",
               (uuid.uuid4(), ID))
    today = date.today()
    env = people.sign_own(PAIR, ID, gone=True, n=people.next_n(today, None), today=today)
    people.keep_card(kb, env, PAIR.public(), people.judge_card(env, PAIR.public(), today=today)[1])
    kb.execute("INSERT INTO people_there (remote, id, want, result) VALUES (%s, %s, false, 'remove')",
               (remote.id, ID))
    broken = _Refusing("later", status=503)
    assert people_net._send_own(kb, remote, broken) == 0
    assert broken.calls[-1] == ("DELETE", "/api/v1/people/cards/me")
    assert kb.execute("SELECT result FROM people_there WHERE id = %s", (ID,)).fetchone() == ("remove",)
    assert people_net._send_own(kb, remote, _Refusing("later")) == 1
    assert kb.execute("SELECT count(*) FROM people_there WHERE id = %s", (ID,)).fetchone()[0] == 0


def test_the_exchange_reads_cards_only_from_a_server_with_people_and_keeps_them(kb, monkeypatch):
    """Без отметки people — ни одного запроса; с ней — список читается после people_after, визитка проверена и
    лежит дома, у «Людей» строка с кристаллом и «О себе»; сервер ушёл — визитка осталась; список с начала (журнал
    сервера заново) — people_after пуст."""
    from amemo import ids, keyfile, people_net
    from test_person_keys import Who
    monkeypatch.setattr(keyfile, "works", lambda: True)
    rid = ids.uuid7()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (rid,))
    remote = type("R", (), {"id": rid, "name": "lab"})()
    anna = Who(43)
    server = _Server([_own(anna, name="Анна", about="anna.example.org")], 7)
    old = {"features": ["keys"], "key_sets": [keys.SET], "people": 7}
    people_net.exchange(kb, remote, server, old)
    assert server.calls == []
    people_net.exchange(kb, remote, server, {**old, "features": ["keys", "people"]})
    assert server.calls == [("GET", "/api/v1/people/cards?after=0&limit=100")]
    assert kb.execute("SELECT people_after FROM remote WHERE id = %s", (rid,)).fetchone()[0] == 7
    people_net.exchange(kb, remote, server, {**old, "features": ["keys", "people"]})
    assert len(server.calls) == 1                                   # список не вырос: читать нечего
    listed = people.listing(kb, None)                               # её id здесь никому не принадлежит
    assert [r["who"] for r in listed["not_met"]] == [anna.id] and listed["not_met_count"] == 1
    assert people.person(kb, anna.id, None)["card"]["about"] == "anna.example.org"
    kb.execute("DELETE FROM remote WHERE id = %s", (rid,))
    assert people.person(kb, anna.id, None)["card"]["about"] == "anna.example.org"


# --- signatures-0: «Показать» на компьютере без ключа, когда сервер уже называет id ---

def test_show_makes_no_second_key_when_a_server_already_names_an_id_of_this_person(kb, tmp_path, monkeypatch):
    """Ноутбук без ключа: сервер уже назвал id этого uid. «Показать» не делает своего ключа (он закрыл бы настоящий
    id на сервере), а отвечает 409 key_elsewhere; файл ключа не появляется."""
    from amemo import ids, keyfile
    monkeypatch.setattr(keyfile, "works", lambda: True)
    remote, crystal, uid = ids.uuid7(), ids.uuid7(), str(uuid.uuid4())
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (remote,))
    people.save_draft(kb, uid, {"about": "lab.example.org", "where": [str(remote)]})
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, %s, %s, 'bound', 'server')",
               (uid, crystal, ID))
    state = tmp_path / "state"
    with pytest.raises(people.PeopleError) as got:
        people.show(kb, state, uid, "Анна")
    assert (got.value.code, got.value.status) == ("key_elsewhere", 409)
    assert (keyfile.read(state) or {}).get("person") is None
    assert kb.execute("SELECT count(*) FROM person_key WHERE state = 'own'").fetchone()[0] == 0


def test_a_card_set_aside_for_its_date_is_checked_again_at_the_next_exchange(kb, monkeypatch):
    """signatures-6: часы отстают на три дня — визитка отложена; часы поправили — следующий обмен проверяет
    отложенные первым шагом и кладёт её, отложенной она больше не числится."""
    from amemo import ids, people_net
    from test_person_keys import Who
    remote = type("R", (), {"id": ids.uuid7(), "name": "lab"})()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (remote.id,))
    anna, ahead = Who(44), date.today() + timedelta(days=3)
    env = _own(anna, name="Анна", about="a.example.org", n=people.next_n(ahead, None), today=ahead)
    assert people_net._take_home(kb, remote, env, page=1) == 0
    assert kb.execute("SELECT aside IS NOT NULL FROM people_there WHERE id = %s", (anna.id,)).fetchone() == (True,)
    judge = people.judge_card
    monkeypatch.setattr(people, "judge_card", lambda e, p, today=None: judge(e, p, today=ahead))   # clock right
    assert people_net._recheck_aside(kb, remote) == 1
    assert kb.execute("SELECT about FROM people_card WHERE id = %s", (anna.id,)).fetchone() == ("a.example.org",)
    assert kb.execute("SELECT aside FROM people_there WHERE id = %s", (anna.id,)).fetchone() == (None,)


def test_the_owner_of_an_id_is_the_row_presented_first_as_for_the_holder(kb):
    """Чей id в заявлении «раньше я был…» (net-13, _owner_of) — по тому же правилу, что people.holder: строка,
    предъявленная первой; кто назвал тот же id позже, его не получает."""
    from test_person_keys import Who
    first, later, kid = str(uuid.uuid4()), str(uuid.uuid4()), Who(53).id
    crystal = uuid.uuid4()
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, seen, since) VALUES "
               "(%s, %s, %s, 'bound', 'server', now() - interval '2 days', now() - interval '2 days'), "
               "(%s, %s, %s, 'bound', 'server', now(), now())", (first, crystal, kid, later, uuid.uuid4(), kid))
    everyone = [{"who": first}, {"who": later}]
    assert people._owner_of(kb, kid, everyone) == {"who": first}
    assert people.holder(kb, kid) == first and people._uid_of(kb, kid) == first


def test_a_draft_without_was_keeps_the_former_id_already_answered(kb):
    """people-2: «Раньше вы были» · «Да» writes was into the draft; a later save of about and where only (the card
    window of an older build) keeps it, so the card is signed with the claim."""
    uid = str(uuid.uuid4())
    former = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ"
    people.save_draft(kb, uid, {"about": "", "where": [], "was": [former]})
    assert people.save_draft(kb, uid, {"about": "lab", "where": []})["was"] == [former]
    assert people.save_draft(kb, uid, {"about": "lab", "where": [], "was": []})["was"] == []


def test_a_server_that_backdates_an_id_does_not_take_a_card_known_from_another_crystal(kb):
    """repairs-net-0: crystal A named Anna's id X; a later crystal B sends, with since 2020, (a) its own id Z for
    Anna's uid and (b) Anna's real id X for another uid. seen stays local, so A, heard of first, still decides: the
    page shows the card of X, and X stays Anna's."""
    from datetime import datetime, timezone

    from amemo import crystals, person_keys
    from test_person_keys import AT, Who
    anna, eve = uuid.uuid4(), uuid.uuid4()
    kb.execute("INSERT INTO person (uid, name) VALUES (%s, 'Анна'), (%s, 'Ева')", (anna, eve))
    a = uuid.UUID(crystals.create(kb, "Лаборатория", agent="person:test")["id"])
    b = uuid.UUID(crystals.create(kb, "Чужой", agent="person:test")["id"])
    real, fake = Who(54), Who(55)
    now = datetime.now(timezone.utc).isoformat()
    said = real.person(anna)
    person_keys.take_person_keys(kb, anna, a, {"ids": [{"id": real.id, "state": "bound", "since": now}],
                                               "statements": [said], "public": real.public()})
    kb.execute("UPDATE person_key SET seen = seen - interval '1 hour' WHERE crystal = %s", (a,))   # A came first
    said = fake.person(anna)
    person_keys.take_person_keys(kb, anna, b, {"ids": [{"id": fake.id, "state": "bound",
                                                        "since": "2020-01-01T00:00:00Z"}],
                                               "statements": [said], "public": fake.public()})
    forger = keys.derive(bytes([99]) * 32, "computer")
    forged = keys.sign_claim(forger, {"what": "person", "at": AT, "uid": str(eve), "id": real.id,
                                      "key": forger.id()})
    person_keys.take_person_keys(kb, eve, b, {"ids": [{"id": real.id, "state": "bound",
                                                       "since": "2020-01-01T00:00:00Z"}],
                                              "statements": [forged],
                                              "public": {forger.id(): keys.b64url(forger.public())}})
    assert kb.execute("SELECT count(*) FROM person_key WHERE crystal = %s", (b,)).fetchone()[0] == 2
    today = date.today()
    for who, about in ((real, "настоящая"), (fake, "подменённая")):
        env = people.sign_own(who.pair, who.id, name="Анна", about=about, n=people.next_n(today, None), today=today)
        verdict, fields = people.judge_card(env, who.pair.public(), today=today)
        people.keep_card(kb, env, who.pair.public(), fields)
    assert people.holder(kb, real.id) == str(anna) and people._uid_of(kb, real.id) == str(anna)
    assert people.person(kb, str(anna), None)["card"]["about"] == "настоящая"
    assert people.person(kb, str(eve), None).get("card") is None


def test_a_member_who_names_another_s_id_cannot_put_the_removed_card_back(kb, world):
    """repairs-net-3: Борис убрал визитку токеном (порог, той же версии). Вера назвала его id своим позже и кладёт
    старую подписанную визитку: older — та же версия проходит порог только у того, кто держит id."""
    import dataclasses

    from amemo import people_net, sync_docs
    from test_person_keys import principal
    crystal = sync_docs.team_crystal(kb)
    boris, member = _member(kb, world)
    env = _own(boris)
    people_net.take(kb, member, {"cards": [env], "mine": [boris.id]}, crystal=crystal)
    assert people_net.delete_mine(kb, member.person, crystal=crystal) == {"removed": 1, "held": []}
    vera = dataclasses.replace(principal(kb, world["reader"]), role="reader")
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, seen, since) VALUES (%s, %s, %s, 'waiting', "
               "'put', now() + interval '1 second', now() + interval '1 second')", (vera.person, crystal, boris.id))
    assert people_net.take(kb, vera, {"cards": [env], "mine": [boris.id]}, crystal=crystal)["results"] == ["older"]
    assert kb.execute("SELECT signed FROM people_card WHERE id = %s", (boris.id,)).fetchone()[0] is None
    assert people_net.take(kb, member, {"cards": [env], "mine": [boris.id]}, crystal=crystal)["results"] == ["kept"]


class _ClickedMeanwhile:
    """Сервер отвечает kept на PUT, а человек за это время нажал «Убрать» (или «Показать» во время DELETE)."""

    def __init__(self, kb, click):
        self.kb, self.click, self.calls = kb, click, []

    def request(self, method, path, json_body=None):
        self.calls.append((method, path))
        self.kb.execute(self.click)
        return _Answer(200, {"results": ["kept"]}) if method == "PUT" else _Answer(204, {})


def test_a_click_during_the_request_is_not_overwritten_by_the_answer(kb):
    """repairs-net-5: «Убрать» во время PUT — ответ kept не стирает его, следующий обмен убирает визитку; «Показать»
    во время DELETE — строка остаётся."""
    from amemo import ids, people_net
    remote = type("R", (), {"id": ids.uuid7(), "name": "lab"})()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (remote.id,))
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, NULL, %s, 'own', 'here')",
               (uuid.uuid4(), ID))
    today = date.today()
    env = people.sign_own(PAIR, ID, name="Анна", n=people.next_n(today, None), today=today)
    people.keep_card(kb, env, PAIR.public(), people.judge_card(env, PAIR.public(), today=today)[1])
    kb.execute("INSERT INTO people_there (remote, id, want) VALUES (%s, %s, true)", (remote.id, ID))
    remove = "UPDATE people_there SET want = false, result = 'remove'"
    assert people_net._send_own(kb, remote, _ClickedMeanwhile(kb, remove)) == 1
    assert kb.execute("SELECT want, result FROM people_there WHERE id = %s", (ID,)).fetchone() == (False, "remove")
    show = "UPDATE people_there SET want = true, result = NULL"
    assert people_net._send_own(kb, remote, _ClickedMeanwhile(kb, show)) == 1
    assert kb.execute("SELECT want, result FROM people_there WHERE id = %s", (ID,)).fetchone() == (True, None)


def test_a_removal_the_server_held_is_kept_for_a_revocation(kb):
    """repairs-net-4: DELETE /people/cards/me answers {removed: 0, held: [id]} (another uid of that server presented
    the id first): the row stays as held, not deleted, and «Убрать» with the key signs a revocation for it."""
    from amemo import ids, people_net
    remote = type("R", (), {"id": ids.uuid7(), "name": "lab"})()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (remote.id,))
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, NULL, %s, 'own', 'here')",
               (uuid.uuid4(), ID))
    today = date.today()
    env = people.sign_own(PAIR, ID, name="Анна", n=people.next_n(today, None), today=today)
    people.keep_card(kb, env, PAIR.public(), people.judge_card(env, PAIR.public(), today=today)[1])
    people.threshold(kb, ID)
    kb.execute("INSERT INTO people_there (remote, id, want, result) VALUES (%s, %s, false, 'unshow')",
               (remote.id, ID))

    class Held:
        def request(self, method, path, json_body=None):
            return _Answer(200, {"removed": 0, "held": [ID]})
    assert people_net._send_own(kb, remote, Held()) == 0
    assert kb.execute("SELECT want, result FROM people_there WHERE id = %s", (ID,)).fetchone() == (False, "held")
    assert people_net._send_own(kb, remote, Held()) == 0                    # nothing is sent again by itself


class _FarServer:
    """The server of a crystal kept in brief: no connection until `there`; every request is written down."""

    def __init__(self):
        self.there, self.calls, self.timeout, self.word = False, [], 60.0, "kept"

    def request(self, method, path, *, params=None, json_body=None, **kw):
        from amemo import sync
        self.calls.append((method, path))
        if not self.there:
            raise sync.TransportError("no connection")
        if path == "/api/v1/sync/state":
            return _Answer(200, {"format": sync.FORMAT, "features": ["people", "keys"], "key_sets": [keys.SET]})
        return _Answer(200, {"results": [self.word]}) if method == "PUT" else _Answer(204, None)

    def cards(self):
        return [m for m, path in self.calls if path.startswith("/api/v1/people/cards")]


def _moved(kb, *, sync: bool = True) -> tuple[str, list]:
    """Новый ключ: его визитка лежит в A, прежняя осталась в A и в B, в C она ещё не дошла. Кристалл B — «кратко»,
    если sync снят."""
    from amemo import ids
    from versions_support import cloud_crystal
    me, today = str(uuid.uuid4()), date.today()
    remotes = [type("R", (), {"id": ids.uuid7(), "name": name})() for name in ("a", "b", "c")]
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, next_id) VALUES (%s, NULL, %s, 'own', 'here', "
               "NULL), (%s, NULL, %s, 'replaced', 'here', %s)", (me, ID, me, OTHER.id(), ID))
    for pair, name in ((OTHER, "Анна Прежняя"), (PAIR, "Анна")):
        env = people.sign_own(pair, pair.id(), name=name, n=people.next_n(today, None), today=today)
        people.keep_card(kb, env, pair.public(), people.judge_card(env, pair.public(), today=today)[1])
    for r in remotes:
        crystal = cloud_crystal(kb) if r.name == "b" else None
        kb.execute("INSERT INTO remote (id, name, url, token, crystal, sync) VALUES (%s, %s, %s, 'amt_x', %s, %s)",
                   (r.id, r.name, f"https://{r.name}.example.org", crystal, sync or r.name != "b"))
        kb.execute("INSERT INTO people_there (remote, id, want, result) VALUES (%s, %s, true, %s)",
                   (r.id, OTHER.id(), "wait" if r.name == "c" else "seen"))
    kb.execute("INSERT INTO people_there (remote, id, want, result) VALUES (%s, %s, true, 'seen')", (remotes[0].id, ID))
    return me, remotes


def _states(crystals) -> dict:
    return {c["crystal"]: (c["want"], c["result"], c.get("former", False)) for c in crystals}


def test_the_card_of_a_former_id_is_seen_where_it_lies_and_leaves_only_by_a_press(kb):
    """Новый id: прежняя визитка в B видна как former, без нажатия туда ничего не идёт; «Убрать» убирает её там и не
    трогает новую в A. Снятая галочка в A уносит и прежнюю: старой визитки там не остаётся."""
    from amemo import people_net
    me, (a, b, c) = _moved(kb)
    assert _states(people._clouds(kb)) == {"a": (True, "seen", False), "b": (False, None, True),
                                           "c": (False, None, False)}
    server = _Refusing("kept")
    assert [people_net._send_own(kb, r, server) for r in (a, b, c)] == [0, 0, 0] and server.calls == []
    with pytest.raises(people.PeopleError):
        people.remove_former(kb, me, "Анна", None)
    assert _states(people.remove_former(kb, me, "Анна", str(a.id))["crystals"])["a"] == (True, "seen", False)
    assert _states(people.remove_former(kb, me, "Анна", str(b.id))["crystals"])["b"] == (False, "unshow", True)
    assert [people_net._send_own(kb, r, server) for r in (a, b, c)] == [0, 1, 0]
    assert server.calls == [("DELETE", "/api/v1/people/cards/me")]
    assert _states(people._clouds(kb)) == {"a": (True, "seen", False), "b": (False, None, False),
                                           "c": (False, None, False)}
    kb.execute("UPDATE people_there SET want = false, result = 'unshow' WHERE id = %s", (ID,))
    assert people_net._send_own(kb, a, server) == 1 and _states(people._clouds(kb))["a"] == (False, None, False)


def test_remove_takes_the_former_cards_too_and_the_token_goes_before_the_revocation(kb, monkeypatch):
    """«Убрать» уносит обе визитки. DELETE снимает на сервере всё под id участника и стёр бы лежащий отзыв, поэтому
    отзыв идёт после него. Своей визитки ещё нет — прежние уходят и так."""
    from amemo import keyfile, people_net
    me, (a, b, c) = _moved(kb)
    monkeypatch.setattr(keyfile, "read", lambda state: {"person": {"state": "open"}})
    monkeypatch.setattr(keyfile, "opened", lambda state, opener: bytes(range(16)))
    people.remove_own(kb, None, me, "Анна")
    server = _Refusing("kept")
    assert people_net._send_own(kb, a, server) == 2 and [m for m, _ in server.calls] == ["DELETE", "PUT"]
    assert people_net._send_own(kb, b, server) == 1 and [m for m, _ in server.calls] == ["DELETE", "PUT", "DELETE"]
    assert people_net._send_own(kb, c, server) == 0
    kb.execute("DELETE FROM people_card WHERE id = %s", (ID,))
    kb.execute("INSERT INTO people_there (remote, id, want, result) VALUES (%s, %s, true, 'seen')", (b.id, OTHER.id()))
    assert _states(people.remove_own(kb, None, me, "Анна")["crystals"])["b"] == (False, "unshow", True)


def test_a_former_card_leaves_a_crystal_in_brief_with_the_press_and_waits_without_connection(start, kb, monkeypatch):
    """Кристалл «кратко» обмена не ведёт: DELETE уходит этим нажатием. Нет связи — строка ждёт и говорит об этом."""
    from amemo import person_keys, sync
    from test_service_write import V1
    server = _FarServer()
    person = start(person=True)
    monkeypatch.setattr(person_keys, "send", lambda *a: None)
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: server)
    _, (_, b, _) = _moved(kb, sync=False)

    def press():
        answer = person.request("DELETE", f"{V1}/people/me/former", json={"remote": str(b.id)})
        assert answer.status_code == 200, answer.text
        return _states(answer.json()["crystals"])["b"]
    assert press() == (False, "unshow", True) and server.cards() == []
    server.there = True
    assert press() == (False, None, False) and server.cards() == ["DELETE"]
    # снятая галочка, чей уход там ещё ждёт: то же нажатие шлёт и его, а показанная в A визитка остаётся
    kb.execute("INSERT INTO people_there (remote, id, want, result) VALUES (%s, %s, false, 'unshow')", (b.id, ID))
    assert press() == (False, None, False) and server.cards() == ["DELETE", "DELETE"]
    assert _states(people._clouds(kb))["a"] == (True, "seen", False)


def test_a_card_and_its_removal_go_to_a_crystal_in_brief_with_the_press_and_wait_without_connection(kb, monkeypatch):
    """people-network-1: a crystal in brief has no exchange. «Показать» and «Убрать» send the card themselves; no
    connection — the row waits, and the same press repeats it. Another click there never carries the card."""
    from amemo import far, ids, people_net, person_keys, sync
    from versions_support import cloud_crystal
    remote, server = ids.uuid7(), _FarServer()
    monkeypatch.setattr(person_keys, "HOME", ["state"])
    monkeypatch.setattr(person_keys, "_owner", lambda conn, remote: uuid.UUID(int=1))
    monkeypatch.setattr(person_keys, "send", lambda *a: None)
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, sync) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', %s, false)", (remote, cloud_crystal(kb)))
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, NULL, %s, 'own', 'here')",
               (uuid.uuid4(), ID))
    today = date.today()
    env = people.sign_own(PAIR, ID, name="Анна", n=people.next_n(today, None), today=today)
    people.keep_card(kb, env, PAIR.public(), people.judge_card(env, PAIR.public(), today=today)[1])
    kb.execute("INSERT INTO people_there (remote, id, want) VALUES (%s, %s, true)", (remote, ID))
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: server)

    def row():
        return kb.execute("SELECT want, result FROM people_there WHERE remote = %s AND id = %s",
                          (remote, ID)).fetchone()
    assert people_net.send_in_brief(kb) is True and row() == (True, None) and server.cards() == []
    server.there = True
    far.bring(kb, sync.get(kb, "lab"), now=True)                   # a click on a topic is not a press of the card
    assert server.calls[-1][1] == "/api/v1/sync/state" and server.cards() == [] and row() == (True, None)
    assert people_net.send_in_brief(kb) is True and row() == (True, "kept") and server.cards() == ["PUT"]
    assert people_net.servers_with_cards(kb) == {str(remote): True}
    assert people_net.send_in_brief(kb) is False                     # nothing waits: nothing is asked
    # the administrator closed the id and opened it again: the press offers the same card once more, and what the
    # server holds is known at once (its list does not move)
    kb.execute("UPDATE people_there SET result = 'removed', at = current_date")
    server.word = "same"
    assert people_net.send_in_brief(kb) is True and row() == (True, "same") and server.cards() == ["PUT", "PUT"]
    assert kb.execute("SELECT t.n = c.n FROM people_there t JOIN people_card c ON c.id = t.id").fetchone() == (True,)
    server.calls = [c for c in server.calls if c[0] != "PUT"]
    # «Убрать» without connection waits as long as it needs, and the Profile sees it
    people.threshold(kb, ID)
    kb.execute("UPDATE people_there SET want = false, result = 'remove', at = current_date - 400")
    server.there = False
    assert people_net.send_in_brief(kb) is True and row() == (False, "remove")
    people_net.trim_home(kb)
    people_net.forget(kb, remote)                  # connected again or moved: the server there still shows the card
    assert [(c["want"], c["result"]) for c in people._clouds(kb)] == [(False, "remove")]
    server.there = True
    assert people_net.send_in_brief(kb) is True and row() is None
    assert server.cards() == ["DELETE"]
    # a disconnected crystal cannot be asked again: nothing waits there
    kb.execute("INSERT INTO people_there (remote, id, want, result) VALUES (%s, %s, false, 'remove')", (remote, ID))
    kb.execute("UPDATE remote SET token = '', sync_state = 'detached'")
    assert people_net.send_in_brief(kb) is False
    assert [(c["want"], c["result"]) for c in people._clouds(kb)] == [(False, None)]


@pytest.mark.parametrize("named", [False, True])
def test_a_former_key_found_reaches_a_crystal_in_brief_with_the_press(kb, monkeypatch, named):
    """people-network-12: «Ввести ключ» signs the pointer and, when the own card does not name the former id yet, the
    card again: both leave with one sending. The card that names it already stays there; only the pointer goes."""
    from amemo import ids, people_net, person_keys, sync
    from versions_support import cloud_crystal
    remote, server, me, today = ids.uuid7(), _FarServer(), uuid.uuid4(), date.today()
    server.there = True
    monkeypatch.setattr(person_keys, "HOME", ["state"])
    monkeypatch.setattr(person_keys, "_owner", lambda conn, remote: me)
    monkeypatch.setattr(person_keys, "send", lambda *a: None)
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: server)
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, sync) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', %s, false)", (remote, cloud_crystal(kb)))
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, next_id) VALUES (%s, NULL, %s, 'own', 'here', "
               "NULL), (%s, NULL, %s, 'replaced', 'import', %s)", (me, ID, me, OTHER.id(), ID))
    env = people.sign_own(PAIR, ID, name="Анна", was=[OTHER.id()] if named else (), n=people.next_n(today, None),
                          today=today)
    people.keep_card(kb, env, PAIR.public(), people.judge_card(env, PAIR.public(), today=today)[1])
    kb.execute("INSERT INTO people_there (remote, id, want, result, n) VALUES (%s, %s, true, 'seen', %s)",
               (remote, ID, people.next_n(today, None)))
    assert people_net.send_in_brief(kb) is False                     # nothing waits before the key is entered
    people.found(kb, me, OTHER, PAIR)
    assert people_net.send_in_brief(kb) is True
    assert server.cards() == (["PUT"] if named else ["PUT", "PUT"])
    assert dict(kb.execute("SELECT id, result FROM people_there").fetchall()) == \
        {ID: "seen" if named else "kept", OTHER.id(): "kept"}
    assert people_net.send_in_brief(kb) is False


def test_the_press_of_the_card_answers_with_what_the_server_of_a_crystal_in_brief_said(start, kb, monkeypatch):
    """people-network-1: the answer of POST /people/me/show and /people/me/remove is read after the sending."""
    from amemo import ids, sync
    from test_service_write import V1
    from versions_support import cloud_crystal
    remote, server = str(ids.uuid7()), _FarServer()
    server.there = True
    kb.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, sync) VALUES (%s, 'lab', "
               "'https://lab.example.org', 'amt_x', %s, 'Лаборатория', false)", (remote, cloud_crystal(kb)))
    monkeypatch.setattr(sync, "transport_for", lambda conn, name: server)
    person = start(person=True)
    assert person.put(f"{V1}/people/me", json={"about": "", "where": [remote]}).status_code == 200
    shown = person.post(f"{V1}/people/me/show")
    assert shown.status_code == 200, shown.text
    assert [(c["want"], c["result"]) for c in shown.json()["crystals"]] == [(True, "kept")]
    server.there = False
    gone = person.post(f"{V1}/people/me/remove").json()
    assert [(c["want"], c["result"]) for c in gone["crystals"]] == [(False, "remove")]
    server.there = True
    again = person.post(f"{V1}/people/me/remove").json()              # the same press once more
    assert [(c["want"], c["result"]) for c in again["crystals"]] == [(False, None)]


def test_a_known_person_s_card_set_aside_keeps_its_seven_days(kb, monkeypatch):
    """repairs-net-6: Anna's card has been known for a month (row read 30 days ago); her new version is set aside
    for its date. The next exchange, still with the slow clock, keeps it aside; once the clock is right it is taken."""
    from amemo import ids, people_net
    from test_person_keys import Who
    remote = type("R", (), {"id": ids.uuid7(), "name": "lab"})()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (remote.id,))
    anna, ahead = Who(45), date.today() + timedelta(days=2)
    assert people_net._take_home(kb, remote, _own(anna, name="Анна", about="old"), page=0) == 1
    kb.execute("UPDATE people_there SET at = current_date - 30 WHERE id = %s", (anna.id,))
    env = _own(anna, name="Анна", about="new", n=people.next_n(ahead, None), today=ahead)
    assert people_net._take_home(kb, remote, env, page=1) == 0
    assert people_net._recheck_aside(kb, remote) == 0                          # still ahead: stays aside
    assert kb.execute("SELECT aside IS NOT NULL FROM people_there WHERE id = %s", (anna.id,)).fetchone() == (True,)
    judge = people.judge_card
    monkeypatch.setattr(people, "judge_card", lambda e, p, today=None: judge(e, p, today=ahead))   # clock right
    assert people_net._recheck_aside(kb, remote) == 1
    assert kb.execute("SELECT about FROM people_card WHERE id = %s", (anna.id,)).fetchone() == ("new",)


class _Words:
    """Сервер, который на PUT отвечает словами по очереди; каждый запрос записан: (id визитки, mine)."""

    def __init__(self, *words):
        self.words, self.asked = list(words), []

    def request(self, method, path, json_body=None):
        assert (method, path) == ("PUT", "/api/v1/people/cards")
        claim = keys.parse_signed(json_body["cards"][0]["signed"])
        self.asked.append((claim["id"], json_body["mine"]))
        return _Answer(200, {"results": [self.words.pop(0)]})


def _found(kb):
    """Свой id с показанной визиткой, прежний — указатель на него; сервер, где своя уже лежит."""
    from amemo import ids
    remote, me, today = type("R", (), {"id": ids.uuid7(), "name": "lab"})(), uuid.uuid4(), date.today()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (remote.id,))
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, next_id) VALUES (%s, NULL, %s, 'own', 'here', "
               "NULL), (%s, NULL, %s, 'replaced', 'import', %s)", (me, ID, me, OTHER.id(), ID))
    for pair, fields in ((PAIR, {"name": "Анна", "was": [OTHER.id()]}), (OTHER, {"now": ID})):
        env = people.sign_own(pair, pair.id(), n=people.next_n(today, None), today=today, **fields)
        people.keep_card(kb, env, pair.public(), people.judge_card(env, pair.public(), today=today)[1])
    kb.execute("INSERT INTO people_there (remote, id, want) VALUES (%s, %s, true)", (remote.id, ID))
    return remote, me


def test_the_pointer_of_a_former_id_goes_only_where_the_own_card_lies(kb):
    """net-13: своя визитка ещё не принята сервером — указатель не уходит; лежит — уходит один раз. Сервер не знает
    прежнего id за этим uid (other) — тот же указатель идёт как любая визитка; отказ повторяется не раньше завтра."""
    from amemo import people_net
    remote, _ = _found(kb)
    server = _Words("kept")
    assert people_net._send_former(kb, remote, server) == 0 and server.asked == []
    kb.execute("UPDATE people_there SET result = 'kept'")
    assert people_net._send_former(kb, remote, server) == 1
    assert server.asked == [(OTHER.id(), sorted([ID, OTHER.id()]))]
    assert people_net._send_former(kb, remote, server) == 0 and len(server.asked) == 1
    kb.execute("DELETE FROM people_there WHERE id = %s", (OTHER.id(),))
    server = _Words("other", "later")
    assert people_net._send_former(kb, remote, server) == 0
    assert server.asked == [(OTHER.id(), sorted([ID, OTHER.id()])), (OTHER.id(), [])]
    assert people_net._send_former(kb, remote, server) == 0 and len(server.asked) == 2
    kb.execute("UPDATE people_there SET at = at - 1 WHERE id = %s", (OTHER.id(),))
    assert people_net._send_former(kb, remote, _Words("kept")) == 1


def test_the_server_takes_the_pointer_of_a_replaced_id_and_not_its_card(kb, world):
    """own_word: заменённый id того же uid — указатель kept, обычная визитка other. Список отдаёт указатель всем."""
    from amemo import people_net, sync_docs
    from test_person_keys import Who
    crystal = sync_docs.team_crystal(kb)
    boris, member = _member(kb, world)
    old = Who(45)
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, next_id) VALUES (%s, %s, %s, 'replaced', "
               "'put', %s)", (member.person, crystal, old.id, boris.id))
    mine = [boris.id, old.id]
    pointer = _own(old, now=boris.id)
    cards = [_own(boris, was=[old.id]), _own(old), pointer]
    assert people_net.take(kb, member, {"cards": cards, "mine": mine}, crystal=crystal)["results"] == \
        ["kept", "other", "kept"]
    assert pointer["signed"] in [c["signed"] for c in people_net.listing(kb, after=0, limit=100)["cards"]]


def _older(kb, me):
    """Ещё один прежний id: его указатель ведёт к среднему (OTHER), а своя визитка называет обоих."""
    first, today = keys.derive(bytes([3]) * 16, "identity"), date.today()
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, next_id) VALUES (%s, NULL, %s, 'replaced', "
               "'import', %s)", (me, first.id(), OTHER.id()))
    for pair, n, fields in ((first, 0, {"now": OTHER.id()}), (PAIR, 1, {"name": "Анна",
                                                                       "was": [first.id(), OTHER.id()]})):
        env = people.sign_own(pair, pair.id(), n=people.next_n(today, None) + n, today=today, **fields)
        people.keep_card(kb, env, pair.public(), people.judge_card(env, pair.public(), today=today)[1])
    return first.id()


def test_every_pointer_of_a_chain_goes_where_only_the_newest_card_lies(kb):
    """Три id одного человека: на сервере, где видна только нынешняя визитка, нужны оба указателя, ближний первым."""
    from amemo import people_net
    remote, me = _found(kb)
    first = _older(kb, me)
    kb.execute("UPDATE people_there SET result = 'kept'")
    server = _Words("kept", "kept")
    assert people_net._send_former(kb, remote, server) == 2
    assert [kid for kid, _ in server.asked] == [OTHER.id(), first]
    assert people_net._send_former(kb, remote, server) == 0


def test_the_server_takes_a_chain_of_pointers_from_a_reader(kb, world):
    """Читатель чужих визиток не несёт: указатель на средний id — свой, потому что тот уже ведёт к принятому. Лишних
    указателей так не положить: на всю цепочку их столько же, сколько прежних id в визитке."""
    from amemo import people_net, sync_docs
    from test_person_keys import Who
    crystal = sync_docs.team_crystal(kb)
    me, caller = _member(kb, world, "reader")
    first, second = Who(45), Who(46)

    def word(who, now) -> str:
        return people_net.take(kb, caller, {"cards": [_own(who, now=now)], "mine": [me.id, who.id]},
                               crystal=crystal)["results"][0]
    assert word(first, second.id) == "other"                  # the middle one says nothing yet
    assert word(second, me.id) == "kept" and word(first, second.id) == "kept"
    assert word(Who(47), first.id) == "kept" and word(Who(48), second.id) == "other"


def test_a_pointer_and_a_revocation_older_than_a_year_are_still_taken_and_passed_on(kb, world, monkeypatch):
    """The former secret is not kept, so a pointer cannot be signed again: the server, a reader and «Передавать» take it
    at any age, as a revocation. A card with a text of the same day is refused."""
    from amemo import ids, people_net, sync_docs
    from test_person_keys import Who
    crystal, n = sync_docs.team_crystal(kb), 10_000
    today = people.card_day(n) + timedelta(days=400)
    boris, member = _member(kb, world)
    old, far, plain = Who(45), Who(46), Who(47)
    kb.execute("INSERT INTO person_key (person, crystal, id, state, by, next_id) VALUES (%s, %s, %s, 'replaced', "
               "'put', %s)", (member.person, crystal, old.id, boris.id))
    mine, brought = _own(old, n=n, now=boris.id), _own(far, n=n, now=Who(48).id)
    text = _own(plain, n=n)
    body = {"cards": [mine, _own(boris, n=n, gone=True), brought, text], "mine": [boris.id, old.id]}
    assert people_net.take(kb, member, body, crystal=crystal, today=today)["results"] == \
        ["kept", "kept", "kept", "bad"]
    people.keep_card(kb, text, plain.pair.public(), people.judge_card(text, plain.pair.public(), today=today)[1])
    kb.execute("UPDATE people_card SET got_at = now() - interval '8 days'")
    there = {c["id"] for c in people_net.candidates(kb, ids.uuid7(), [], today=today)}
    assert there == {old.id, boris.id, far.id}

    class Later(date):
        @classmethod
        def today(cls):
            return today
    monkeypatch.setattr(people_net, "date", Later)
    remote = type("R", (), {"id": ids.uuid7(), "name": "lab"})()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (remote.id,))
    assert [people_net._take_home(kb, remote, env, page=0) for env in (mine, brought, text)] == [1, 1, 0]


@pytest.mark.parametrize("role", ["member", "reader"])
def test_the_server_takes_the_pointer_of_a_former_id_it_knows_under_no_uid_or_an_older_one(kb, world, role):
    """Прежний id, которого сервер у этого uid не знает: указатель на принятый id берётся и у читателя, и когда прежний
    остался принят у исключённого uid. У действующего участника чужим ключом визитку не заменить; закрытый — нет."""
    from amemo import people_net, sync_docs, team
    from test_person_keys import Who, present
    crystal = sync_docs.team_crystal(kb)
    me, caller = _member(kb, world, role)
    old, other = Who(46), world["reader" if role == "member" else "member"]["uid"]

    def word(who, **kw) -> str:
        body = {"cards": [_own(who, **kw)], "mine": [me.id, who.id]}
        return people_net.take(kb, caller, body, crystal=crystal)["results"][0]
    assert word(old) == "other"                               # not a pointer: a card of an id nobody accepted
    assert word(old, now=Who(47).id) == "other"               # a pointer to somebody else
    present(kb, other, old, "invite")
    assert word(old, now=me.id) == "other"                    # the id of an active member
    team.remove(kb, other, actor=uuid.UUID(world["admin"]["uid"]))
    kb.execute("UPDATE person_key SET state = 'barred' WHERE id = %s", (old.id,))
    assert word(old, now=me.id) == "other"
    kb.execute("UPDATE person_key SET state = 'bound' WHERE id = %s", (old.id,))
    assert word(old, now=me.id) == "kept"
    assert word(Who(48), now=me.id) == "kept"                 # known under no uid at all
    assert word(Who(49), now=me.id) == "kept"
    assert word(Who(50), now=me.id) == "other"                # fresh keys are free: as many as a card has former ids
    assert word(old, now=me.id) == "same"


def test_a_proven_former_id_stays_in_the_card_when_another_computer_changes_it(kb, tmp_path, monkeypatch):
    """Второй компьютер: черновик о прежнем id не знает, а обе визитки пришли с сервера. «Готово» подписывает новый
    текст с тем же was, «Раньше вы были» не спрашивается, указатель поедет ещё раз."""
    from amemo import keyfile
    remote, me = _found(kb)
    kb.execute("INSERT INTO people_there (remote, id, n, result) VALUES (%s, %s, 1, 'kept')", (remote.id, OTHER.id()))
    assert people.mine(kb, str(me), "Анна")["before"] == []
    people.save_draft(kb, str(me), {"about": "новое", "where": [str(remote.id)], "was": []})
    monkeypatch.setattr(keyfile, "read", lambda state: {"person": {"state": "open"}})
    monkeypatch.setattr(keyfile, "opened", lambda state, opener=None: bytes(range(16)))
    people.show(kb, tmp_path / "state", str(me), "Анна")
    assert kb.execute("SELECT about, was FROM people_card WHERE id = %s", (ID,)).fetchone() == ("новое", [OTHER.id()])
    assert kb.execute("SELECT n, result FROM people_there WHERE id = %s", (OTHER.id(),)).fetchone() == (None, None)
