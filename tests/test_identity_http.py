"""Человек службы из приложения (спецификация 2026-12-13-amemo-person-identity-design; аудит G10): имя для показа
и uid меняет человек в своём окне, а не только amemo identity в терминале; авторство записей читает это имя."""
import uuid

import contract
from amemo import identity, ids
from test_service_write import PERSON, V1, problem

pytest_plugins = ["test_service_write", "test_team_service", "sync_support"]


def test_the_person_in_the_app_renames_themselves_and_their_records_are_signed_with_it(start, kb):
    person = start(person=True)
    shown = person.get(f"{V1}/identity")
    assert shown.status_code == 200, shown.text
    me = contract.check(shown, "/identity", "get")
    assert me["agent"] == PERSON and me["name"] == "ann" and uuid.UUID(me["uid"])
    renamed = person.patch(f"{V1}/identity", json={"name": "  Анна Петрова  "})
    assert renamed.status_code == 200, renamed.text
    base = {k: me[k] for k in ("uid", "name", "agent")}           # GET несёт ещё личный ключ (net-5)
    assert contract.check(renamed, "/identity", "patch") == {**base, "name": "Анна Петрова"}
    assert identity.find(kb, PERSON) == {"uid": me["uid"], "name": "Анна Петрова"}
    # авторство: Session.person и человек ревизии — то же имя
    assert person.get(f"{V1}/session").json()["person"] == {"uid": me["uid"], "name": "Анна Петрова"}
    problem(person.patch(f"{V1}/identity", json={"name": "   "}), 400, "bad_request", "/identity", "patch")


def test_only_the_person_in_the_app_changes_the_name(start, kb):
    model = start()                                               # без cookie — модель
    problem(model.get(f"{V1}/identity"), 403, "person_required", "/identity")
    problem(model.patch(f"{V1}/identity", json={"name": "Модель"}), 403, "person_required", "/identity", "patch")
    person = start(person=True)
    refused = person.patch(f"{V1}/identity", json={"name": "Модель"}, headers={"X-Amemo-Agent": "model:helper"})
    assert refused.status_code in (400, 403)
    assert (identity.find(kb, PERSON) or {}).get("name") != "Модель"


def test_this_is_me_on_another_machine_takes_the_id_from_the_app(start, kb):
    """adopt из приложения: свой uid с другой машины — записи здесь следуют за ним; uid другого человека — отказ."""
    person = start(person=True)
    mine = {k: v for k, v in person.get(f"{V1}/identity").json().items() if k in ("uid", "name", "agent")}
    other = str(ids.uuid7())
    taken = person.post(f"{V1}/identity/adopt", json={"uid": other})
    assert taken.status_code == 200, taken.text
    assert contract.check(taken, "/identity/adopt", "post") == {**mine, "uid": other}
    assert person.get(f"{V1}/session").json()["person"]["uid"] == other
    identity.ensure(kb, "person:bob")
    bob = identity.find(kb, "person:bob")["uid"]
    problem(person.post(f"{V1}/identity/adopt", json={"uid": bob}), 409, "identity_taken", "/identity/adopt", "post")
    problem(person.post(f"{V1}/identity/adopt", json={"uid": "anna"}), 400, "bad_request", "/identity/adopt", "post")
    assert identity.find(kb, PERSON)["uid"] == other
    model = start()
    problem(model.post(f"{V1}/identity/adopt", json={"uid": str(ids.uuid7())}), 403, "person_required",
            "/identity/adopt", "post")
    assert identity.find(kb, PERSON)["uid"] == other


def test_adopt_names_the_cloud_crystals_that_know_another_id(start, kb):
    person = start(person=True)
    person.get(f"{V1}/identity")
    kb.execute("INSERT INTO remote (id, name, url, token, crystal_name, member) "
               "VALUES (%s, 'team', 'https://team.example.org', 't', 'Проект', %s)", (ids.uuid7(), ids.uuid7()))
    body = problem(person.post(f"{V1}/identity/adopt", json={"uid": str(ids.uuid7())}), 409, "identity_remote",
                   "/identity/adopt", "post")
    assert body["crystals"] == ["Проект"]


# --- «Доступ», «Имя»: PUT /team/me и имя на серверах ---

def test_a_member_changes_their_name_on_the_server_at_most_five_times_a_day(server_, world, kb):
    from amemo import team
    from test_team_service import ORIGIN, auth

    client = server_()
    for i in range(team.NAME_CHANGES):
        done = client.put(f"{V1}/team/me", json={"name": f"Борис {i}"}, headers={**auth(world, "member"), **ORIGIN})
        assert contract.check(done, "/team/me", "put")["name"] == f"Борис {i}"
    sixth = client.put(f"{V1}/team/me", json={"name": "Борис 6"}, headers={**auth(world, "member"), **ORIGIN})
    assert sixth.status_code == 429 and sixth.json()["code"] == "too_many"
    model = client.put(f"{V1}/team/me", json={"name": "Модель"},
                       headers={**auth(world, "member", **{"X-Amemo-Agent": "model:helper"}), **ORIGIN})
    assert model.status_code == 403
    assert team.member(kb, world["member"]["uid"])["name"] == f"Борис {team.NAME_CHANGES - 1}"
    listed = client.get(f"{V1}/team/authors", headers=auth(world, "admin"))
    assert contract.check(listed, "/team/authors") == {"authors": []}


def test_a_name_changed_everywhere_goes_with_the_next_exchange_and_only_then(two):
    """Без everywhere имя меняется только здесь; с ним уходит следующим обменом (PUT /team/me), один раз."""
    from amemo import sync, team

    a, server = two["a"], two["server"]
    a.exchange()
    identity.rename(a.conn, a.agent, "Алекс")                 # строки на экране не было
    a.exchange()
    assert team.member(server, a.uid)["name"] == "alex"
    assert not [s for s in a.transport.sent if s["path"] == "/api/v1/team/me"]
    identity.rename(a.conn, a.agent, "Алексей", everywhere=True)
    assert identity.name_sent(a.conn)["pending"]
    a.exchange()
    assert team.member(server, a.uid)["name"] == "Алексей"
    assert not identity.name_sent(a.conn)["pending"]
    a.exchange()
    assert len([s for s in a.transport.sent if s["path"] == "/api/v1/team/me"]) == 1
    assert sync.server_state(a.transport)["name"] == "Алексей"


def test_a_name_changed_on_another_computer_is_taken_and_not_sent_on(two):
    """Второй компьютер того же человека: сервер назвал новое имя, а здесь своё с прошлого раза не меняли — оно
    берётся в Профиль и никуда не шлётся; менял — остаётся своё."""
    from amemo import team

    a, server = two["a"], two["server"]
    a.exchange()
    team.set_name(server, uuid.UUID(a.uid), "Алекс с ноутбука")
    a.exchange()
    assert identity.find(a.conn, a.agent)["name"] == "Алекс с ноутбука"
    assert not [s for s in a.transport.sent if s["path"] == "/api/v1/team/me"]
    identity.rename(a.conn, a.agent, "Своё имя")               # здесь сменили (без everywhere)
    team.set_name(server, uuid.UUID(a.uid), "Ещё одно")
    a.exchange()
    assert identity.find(a.conn, a.agent)["name"] == "Своё имя"


def test_a_crystal_without_exchange_gets_the_name_at_once(two):
    """Кристаллу без обмена новое имя уходит сразу после сохранения; нет связи — ждёт."""
    from amemo import sync, team

    a, server = two["a"], two["server"]
    a.conn.execute("UPDATE remote SET sync = false WHERE name = 'team'")
    a.transport.cut = True
    identity.rename(a.conn, a.agent, "Алекс", everywhere=True)
    sync.send_name_now(a.conn)
    assert team.member(server, a.uid)["name"] == "alex" and identity.name_sent(a.conn)["pending"]
    a.transport.cut = False
    sync.send_name_now(a.conn)
    assert team.member(server, a.uid)["name"] == "Алекс" and not identity.name_sent(a.conn)["pending"]
