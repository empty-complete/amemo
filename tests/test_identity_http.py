"""Человек службы из приложения (спецификация 2026-12-13-amemo-person-identity-design; аудит G10): имя для показа
и uid меняет человек в своём окне, а не только amemo identity в терминале; авторство записей читает это имя."""
import uuid

import contract
from amemo import identity, ids
from test_service_write import PERSON, V1, problem

pytest_plugins = ["test_service_write"]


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
