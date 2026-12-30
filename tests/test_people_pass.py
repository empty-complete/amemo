"""Передача визиток (net-13; спецификация «Люди», «Как Pass Card едут»: «Чужие Pass Card на сервере: полки», «Передача»,
«Дома»): полки участников, переключатель сервера, передача только после «Включить»."""
import dataclasses
import uuid
from datetime import date

import pytest

from amemo import keys, limits, people, people_net, sync_docs

pytest_plugins = ["test_service_write", "test_team_service"]   # фикстуры kb и world


def _card(seed: int, **kw):
    pair = keys.derive(bytes([seed]) * 16, "identity")
    kid = pair.id()
    env = people.sign_own(pair, kid, **({"name": f"Человек {seed}", "n": people.next_n(date.today(), None),
                                          "today": date.today()} | kw))
    return kid, {**env, "public": {kid: keys.b64url(pair.public())}}


def _who(kb, world, role="member"):
    from test_person_keys import principal
    return dataclasses.replace(principal(kb, world[role]), role=role)


def test_a_member_s_shelf_keeps_its_limits_and_others_shelves_stay(kb, world, monkeypatch):
    """Полка полна — уходит самая старая на ней; суточный предел — later; полка другого участника цела; id
    участника чужими не приносится."""
    monkeypatch.setattr(limits, "SHELF", 2)
    monkeypatch.setattr(limits, "SHELF_A_DAY", 3)
    crystal = sync_docs.team_crystal(kb)
    boris, anna = _who(kb, world), _who(kb, world, "admin")
    first = _card(60)
    assert people_net.take(kb, anna, {"cards": [first[1]], "mine": []}, crystal=crystal)["results"] == ["kept"]
    cards = [_card(61 + i) for i in range(4)]
    words = people_net.take(kb, boris, {"cards": [c[1] for c in cards], "mine": []}, crystal=crystal)["results"]
    assert words == ["kept", "kept", "kept", "later"]
    on_shelf = kb.execute("SELECT count(*) FROM people_card WHERE brought_by = %s AND signed IS NOT NULL",
                          (boris.person,)).fetchone()[0]
    assert on_shelf == 2
    assert kb.execute("SELECT brought_by FROM people_card WHERE id = %s", (first[0],)).fetchone()[0] == anna.person
    from test_person_keys import Who, present
    vera = Who(70)
    present(kb, world["reader"]["uid"], vera, "invite")
    env = people.sign_own(vera.pair, vera.id, name="Вера", n=people.next_n(date.today(), None), today=date.today())
    env = {**env, "public": {vera.id: keys.b64url(vera.pair.public())}}
    assert people_net.take(kb, boris, {"cards": [env], "mine": []}, crystal=crystal)["results"] == ["later"]


def test_the_switch_of_the_server_removes_brought_cards_and_answers_off(kb, world):
    crystal = sync_docs.team_crystal(kb)
    boris = _who(kb, world)
    kid, env = _card(80)
    people_net.take(kb, boris, {"cards": [env], "mine": []}, crystal=crystal)
    admin = uuid.UUID(world["admin"]["uid"])
    assert people_net.set_team_people(kb, {"brought": False}, actor=admin) \
        == {"brought": False, "count": 0, "closed": []}
    assert people_net.take(kb, boris, {"cards": [_card(81)[1]], "mine": []}, crystal=crystal)["results"] == ["off"]
    assert kb.execute("SELECT count(*) FROM access_log WHERE action = 'people_brought'").fetchone()[0] == 1


def test_an_id_closed_by_the_administrator_is_named_until_it_is_opened_again(kb, world):
    """«Убрать с сервера» · «Вернуть на сервер»: закрытый id стоит в closed и визитки не берёт; после «Вернуть» его
    там нет, и визитка ложится снова."""
    crystal = sync_docs.team_crystal(kb)
    boris, admin = _who(kb, world), uuid.UUID(world["admin"]["uid"])
    kid, env = _card(82)
    assert people_net.take(kb, boris, {"cards": [env], "mine": []}, crystal=crystal)["results"] == ["kept"]
    people_net.close_id(kb, kid, actor=admin, close=True)
    assert people_net.team_people(kb) == {"brought": True, "count": 0, "closed": [kid]}
    assert people_net.take(kb, boris, {"cards": [env], "mine": []}, crystal=crystal)["results"] != ["kept"]
    people_net.close_id(kb, kid, actor=admin, close=False)
    assert people_net.team_people(kb)["closed"] == []


class _Server:
    def __init__(self):
        self.calls = []

    def request(self, method, path, json_body=None):
        self.calls.append((method, path, json_body))

        class A:
            status = 200

            @staticmethod
            def json():
                return {"cards": [], "next": 0, "results": ["kept"] * len((json_body or {}).get("cards", []))}
        return A()


def test_without_turn_on_no_card_of_others_leaves_and_after_it_old_enough_ones_do(kb, monkeypatch):
    """Передача выключена с начала — ни одного PUT с чужими; «Включить» — несёт визитки, лежащие здесь 7 дней."""
    from amemo import ids, keyfile
    monkeypatch.setattr(keyfile, "works", lambda: True)
    rid = ids.uuid7()
    # a new server: nothing of its list was read, and the list is empty (people_after stayed NULL and nothing left)
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', "
               "'https://lab.example.org', 'amt_x', 'Лаборатория')", (rid,))
    remote = type("R", (), {"id": rid, "name": "lab"})()
    kid, env = _card(90)
    fields = people.judge_card(env, keys.unb64url(env["public"][kid]))[1]
    people.keep_card(kb, env, keys.unb64url(env["public"][kid]), fields)
    kb.execute("UPDATE people_card SET got_at = now() - interval '8 days' WHERE id = %s", (kid,))
    state = {"features": ["keys", "people"], "key_sets": [keys.SET], "people": 0}
    server = _Server()
    people_net.exchange(kb, remote, server, state)
    assert not [c for c in server.calls if c[0] == "PUT"]
    people_net.set_settings(kb, {"pass": True})
    people_net.exchange(kb, remote, server, state)
    puts = [c for c in server.calls if c[0] == "PUT"]
    assert len(puts) == 1 and [keys.parse_signed(e["signed"])["id"] for e in puts[0][2]["cards"]] == [kid]
    people_net.exchange(kb, remote, server, state)
    assert len([c for c in server.calls if c[0] == "PUT"]) == 1          # раз в сутки


@pytest.mark.parametrize("body", [{}, {"pass": "yes"}, {"other": True}])
def test_settings_take_only_two_switches(body):
    with pytest.raises(people_net.CardsRefused):
        people_net.set_settings(None, body)


def test_revocations_on_the_server_keep_their_limit_and_the_oldest_becomes_a_threshold(kb, world, monkeypatch):
    """Отзывов на полке не больше REVOKED_SHELF: самый старый становится порогом (пустой signed)."""
    monkeypatch.setattr(limits, "REVOKED_SHELF", 1)
    crystal = sync_docs.team_crystal(kb)
    boris = _who(kb, world)
    revoked = []
    for seed in (110, 111):
        kid, env = _card(seed)
        people_net.take(kb, boris, {"cards": [env], "mine": []}, crystal=crystal)
        kb.execute("UPDATE people_card SET got_at = now() - interval '8 days' WHERE id = %s", (kid,))
        gone = _card(seed, gone=True, n=people.next_n(date.today(), people.next_n(date.today(), None)))[1]
        assert people_net.take(kb, boris, {"cards": [gone], "mine": []}, crystal=crystal)["results"] == ["kept"]
        revoked.append(kid)
    rows = dict(kb.execute("SELECT id, signed IS NOT NULL FROM people_card WHERE id = ANY(%s)", (revoked,)).fetchall())
    assert rows == {revoked[0]: False, revoked[1]: True}


def test_not_met_cards_at_home_keep_their_limits(kb, monkeypatch):
    """«Не встречались»: от одного сервера не больше NOT_MET_FROM_ONE — уходит самая старая; той, что 60 дней нет
    ни на одном моём сервере, нет; названная мной в счёт не идёт и остаётся."""
    from amemo import ids
    monkeypatch.setattr(limits, "NOT_MET_FROM_ONE", 2)
    rid = ids.uuid7()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name) VALUES (%s, 'lab', 'https://lab.example.org', "
               "'amt_x', 'Лаборатория')", (rid,))
    kept = []
    for seed in (120, 121, 122, 123):
        kid, env = _card(seed)
        public = keys.unb64url(env["public"][kid])
        people.keep_card(kb, env, public, people.judge_card(env, public)[1], source=rid)
        kb.execute("INSERT INTO people_there (remote, id, n) VALUES (%s, %s, 1)", (rid, kid))
        kept.append(kid)
    people.set_label(kb, kept[3], "Мой знакомый")                       # назван мной: не в счёт
    old_kid, old_env = _card(124)
    public = keys.unb64url(old_env["public"][old_kid])
    people.keep_card(kb, old_env, public, people.judge_card(old_env, public)[1], source=rid)
    kb.execute("INSERT INTO people_there (remote, id, n, at) VALUES (%s, %s, 1, current_date - 61)", (rid, old_kid))
    assert people_net.trim_home(kb) == 2
    alive = {r[0] for r in kb.execute("SELECT id FROM people_card WHERE signed IS NOT NULL").fetchall()}
    assert alive == {kept[1], kept[2], kept[3]}


def test_a_card_gone_by_age_can_come_back_and_each_list_is_read_again_after_30_days(kb):
    """people-6: a «Не встречались» card that no server showed for 60 days goes without a threshold, so the same
    version is taken again when a server lists it; every 30 days the list of a server is read from the start (only
    people_after goes back to NULL), which renews the day of every card it still shows."""
    from datetime import date, timedelta

    from amemo import ids
    rid = ids.uuid7()
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name, people_after) VALUES (%s, 'lab', "
               "'https://lab.example.org', 'amt_x', 'Лаборатория', 40)", (rid,))
    kid, env = _card(130)
    public = keys.unb64url(env["public"][kid])
    fields = people.judge_card(env, public)[1]
    people.keep_card(kb, env, public, fields, source=rid)
    kb.execute("INSERT INTO people_there (remote, id, n, at) VALUES (%s, %s, 1, current_date - 61)", (rid, kid))
    assert people_net.trim_home(kb) == 1
    assert kb.execute("SELECT count(*) FROM people_card WHERE id = %s", (kid,)).fetchone()[0] == 0
    people.keep_card(kb, env, public, fields, source=rid)
    assert kb.execute("SELECT signed IS NOT NULL FROM people_card WHERE id = %s", (kid,)).fetchone()[0]

    assert people_net._read_again(kb, rid, 40) == 40                    # the count starts today
    assert people_net._read_again(kb, rid, 40) == 40
    long_ago = (date.today() - timedelta(days=people_net.READ_AGAIN_DAYS + 1)).isoformat()
    people_net._note_server(kb, rid, read_from_start=long_ago)
    kb.execute("INSERT INTO people_there (remote, id, n) VALUES (%s, %s, 1)", (rid, kid))
    assert people_net._read_again(kb, rid, 40) is None
    assert kb.execute("SELECT people_after FROM remote WHERE id = %s", (rid,)).fetchone()[0] is None
    assert kb.execute("SELECT count(*) FROM people_there WHERE remote = %s", (rid,)).fetchone()[0] == 1
