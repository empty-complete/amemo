"""Дубликаты по HTTP (план 2026-12-15-amemo-duplicates, задача 11): похожие под полем записи, предложенный текст,
объединение, отмена и «это разные»; права — человек своей службы и таблица ролей сервера команды."""
import uuid

import pytest

from amemo import crystals, records
from merge_support import MODEL, OWNER, PERSON, owner_pair
from test_service_write import V1
from test_team_service import ORIGIN, auth, refused, server_, world  # noqa: F401 — фикстуры сервера команды

pytest_plugins = ["test_service_write"]          # фикстуры kb и start
UID = "019a0000-0000-7000-8000-000000000009"


def test_candidates_hint_under_the_capture_field(start, kb):
    a, _ = owner_pair(kb)
    client = start(person=True)
    got = client.get(f"{V1}/duplicates/candidates", params={"kind": "person", "label": "В.В. Пальчиковский"})
    assert got.status_code == 200
    refs = [(i["ref"], i["rule"]) for i in got.json()["items"]]
    assert (f"atm:{a}", "initials") in refs
    note = client.get(f"{V1}/duplicates/candidates", params={"kind": "note", "label": "Пальчиковский В.В."})
    assert note.json() == {"items": []}


def test_candidates_without_a_crystal_look_in_every_crystal(start, kb):
    """«Все кристаллы»: the namesake in a second crystal is found; a named crystal keeps the search to it."""
    lab = crystals.create(kb, "Лаборатория", agent=PERSON)["id"]
    body = {"kind": "person", "label": {"ru": "Иванов Пётр"}, "summary_plain": {"ru": "Иванов Пётр"},
            "basis": "author"}
    made = records.commit(kb, [records.Item("atom", body)], agent=PERSON, crystal=uuid.UUID(lab)).revisions[0]
    client = start(person=True)
    params = {"kind": "person", "label": "Иванов Пётр"}
    every = client.get(f"{V1}/duplicates/candidates", params=params).json()["items"]
    assert f"atm:{made.record_id}" in [i["ref"] for i in every]
    main = client.get(f"{V1}/duplicates/candidates", params={**params, "crystal": str(crystals.main_id(kb))})
    assert f"atm:{made.record_id}" not in [i["ref"] for i in main.json()["items"]]


def test_person_merges_previews_undoes_and_marks_different(start, kb):
    a, b = owner_pair(kb)
    client = start(person=True)
    preview = client.get(f"{V1}/merges/preview", params={"survivor": f"atm:{a}", "retired": f"atm:{b}"}).json()
    assert preview["survivor"] == f"atm:{a}" and preview["differs"] == ["key", "summary_plain"]
    text = {**{k: preview["body"][k] for k in ("label",)}, "summary_plain": {"ru": "Главный инженер; подписал акт."}}
    done = client.post(f"{V1}/merges", json={"survivor": f"atm:{a}", "retired": f"atm:{b}", "text": text})
    assert done.status_code == 201, done.text
    merge_id = done.json()["id"]
    view = client.get(f"{V1}/records/atm:{b}").json()
    assert view["merge"]["into"]["ref"] == f"atm:{a}" and view["merge"]["into"]["undoable"] is True
    again = client.post(f"{V1}/merges", json={"survivor": f"atm:{a}", "retired": f"atm:{b}"})
    assert again.status_code == 409 and again.json()["code"] == "merge_retired"
    undone = client.post(f"{V1}/merges/{merge_id}/undo", json={})
    assert undone.status_code == 200, undone.text
    twice = client.post(f"{V1}/merges/{merge_id}/undo", json={})
    assert twice.status_code == 409 and twice.json()["code"] == "merge_not_undoable"
    assert twice.json()["why"] == "already_undone"
    distinct = client.post(f"{V1}/duplicates/distinct", json={"a": f"atm:{a}", "b": f"atm:{b}",
                                                              "reason": "Father and son."})
    assert distinct.status_code == 201 and distinct.json()["reason"] == "Father and son."


def test_person_scans_for_duplicates_on_demand(start, kb):
    """G20: кнопка «Найти дубликаты» в очереди проверки — POST /duplicates/scan: пара встаёт в очередь, второй
    запуск ничего не добавляет; модель обход не запускает."""
    a, b = owner_pair(kb)
    assert start().post(f"{V1}/duplicates/scan", json={}).status_code == 403
    client = start(person=True)
    first = client.post(f"{V1}/duplicates/scan", json={})
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["pairs"] == 1 and body["merged"] == [] and body["stopped"] is False
    [queued] = body["queued"]
    assert {queued["record"], queued["pair"]} == {f"atm:{a}", f"atm:{b}"}
    again = client.post(f"{V1}/duplicates/scan", json={}).json()
    assert again["pairs"] == 0 and again["queued"] == []


def test_a_model_does_not_merge(start, kb):
    a, b = owner_pair(kb)
    client = start()
    response = client.post(f"{V1}/merges", json={"survivor": f"atm:{a}", "retired": f"atm:{b}"})
    assert response.status_code == 403
    assert client.post(f"{V1}/duplicates/distinct", json={"a": f"atm:{a}", "b": f"atm:{b}"}).status_code == 403


def test_a_model_is_told_what_to_do_over_http(start, kb):
    a, _ = owner_pair(kb)
    client = start()
    response = client.post(f"{V1}/submit", json={
        "crystal": str(crystals.main_id(kb)), "proposals": [{"target": "atom", "payload": dict(OWNER)}],
    })
    assert response.status_code == 422
    [issue] = [i for i in response.json()["issues"] if i["code"] == "same_thing"]
    assert issue["message"].startswith(f'Not written: this person has the same name as atm:{a} ')


# --- сервер команды ---

def _pair(kb):
    a = records.commit(kb, [records.Item("atom", dict(OWNER))], agent=MODEL).revisions[0].record_id
    b = records.commit(kb, [records.Item("atom", dict(OWNER))], agent=MODEL).revisions[0].record_id
    return a, b


@pytest.mark.parametrize("role", ["reader", "member", "admin"])
def test_team_roles_for_merging(server_, world, kb, role):  # noqa: F811
    client = server_()
    a, b = _pair(kb)
    body = {"survivor": f"atm:{a}", "retired": f"atm:{b}"}
    assert client.get(f"{V1}/merges/preview", params=body, headers=auth(world, role)).status_code == 200
    response = client.post(f"{V1}/merges", json=body, headers=auth(world, role, **ORIGIN))
    if role == "reader":
        assert refused(response)
        return
    assert response.status_code == 201, response.text
    assert client.post(f"{V1}/merges/{response.json()['id']}/undo", json={},
                       headers=auth(world, role, **ORIGIN)).status_code == 200


def test_team_member_model_does_not_merge(server_, world, kb):  # noqa: F811
    client = server_()
    a, b = _pair(kb)
    response = client.post(f"{V1}/merges", json={"survivor": f"atm:{a}", "retired": f"atm:{b}"},
                           headers=auth(world, "member", **ORIGIN, **{"X-Amemo-Agent": "model:claude"}))
    assert refused(response)


def test_team_member_undoes_only_their_own_merge(server_, world, kb):  # noqa: F811
    client = server_()
    a, b = _pair(kb)
    by_admin = client.post(f"{V1}/merges", json={"survivor": f"atm:{a}", "retired": f"atm:{b}"},
                           headers=auth(world, "admin", **ORIGIN)).json()["id"]
    assert refused(client.post(f"{V1}/merges/{by_admin}/undo", json={}, headers=auth(world, "member", **ORIGIN)))
    assert refused(client.post(f"{V1}/merges/{uuid.UUID(int=9)}/undo", json={},
                               headers=auth(world, "member", **ORIGIN)))
    assert client.post(f"{V1}/merges/{by_admin}/undo", json={},
                       headers=auth(world, "admin", **ORIGIN)).status_code == 200


@pytest.mark.parametrize("path", [f"{V1}/duplicates/clear/merge", f"{V1}/duplicates/scan", f"{V1}/merges/{UID}/undo",
                                  f"{V1}/records/atm:{UID}/merge/undo", f"{V1}/duplicates/distinct/{UID}/withdraw"])
def test_only_the_person_of_the_app_merges_the_group_undoes_and_withdraws(start, kb, path):
    """session.person_only (PR #188): с cookie человека, но с заголовком агента — отказ person_required."""
    client = start(person=True)
    refused = client.post(path, json={"items": []}, headers={"X-Amemo-Agent": "model:claude"})
    assert refused.status_code == 403 and refused.json()["code"] == "person_required"
