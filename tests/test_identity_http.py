"""Человек службы из приложения (спецификация 2026-12-13-amemo-person-identity-design; аудит G10): имя для показа
и uid меняет человек в своём окне, а не только amemo identity в терминале; авторство записей читает это имя."""
import uuid

import contract
from amemo import identity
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
    assert contract.check(renamed, "/identity", "patch") == {**me, "name": "Анна Петрова"}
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
