"""Расхождение на сервере команды (спецификация синхронизации, «Расхождение»; план, задача 5): правка от
устаревшей ревизии не отклоняется, а ждёт решения с пунктом divergence; решает любой участник; ничей текст не
теряется."""
import pytest

from test_service_write import V1, batch, fact
from test_team_service import auth

pytest_plugins = ["test_team_service"]          # фикстуры world, server_ (и kb, start — через test_service_write)


def labels(kb, record_id) -> dict[int, tuple[str, str]]:
    rows = kb.execute("SELECT n, payload->'label'->>'ru', review_state FROM atom_revision WHERE atom_id = %s "
                      "ORDER BY n", (record_id,)).fetchall()
    return {n: (label, state) for n, label, state in rows}


def current(kb, record_id) -> int:
    return kb.execute("SELECT n FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]


def edit(client, world, role, record_id, base, label):
    body = {"proposals": [{"target": "atom", "record_id": record_id, "base_revision": base,
                           "payload": fact(label=label)}]}
    response = client.post(f"{V1}/submit", json=body, headers=auth(world, role))
    assert response.status_code == 200, response.text
    return response.json()["records"][0]


@pytest.fixture
def diverged(server_, world, kb):
    """Запись (n=1) администратора; участник правит от 1 (n=2, текущая); администратор правит от 1 — расхождение."""
    client = server_()
    made = client.post(f"{V1}/submit", json=batch(fact(label="Исходный текст")), headers=auth(world, "admin")).json()
    record_id = made["records"][0]["record_id"]
    edit(client, world, "member", record_id, 1, "Правка участника")
    late = edit(client, world, "admin", record_id, 1, "Правка администратора")
    item = client.get(f"{V1}/review/items", params={"record": f"atm:{record_id}"},
                      headers=auth(world, "reader")).json()
    divergence = [i for i in item if i["reason"] == "divergence"]
    return {"client": client, "record_id": record_id, "late": late, "item": divergence}


def test_a_stale_edit_waits_with_a_divergence_item_and_both_texts_are_kept(diverged, kb):
    record_id = diverged["record_id"]
    assert diverged["late"]["review_state"] == "pending"
    assert current(kb, record_id) == 2
    assert labels(kb, record_id) == {1: ("Исходный текст", "none"), 2: ("Правка участника", "none"),
                                     3: ("Правка администратора", "pending")}
    assert len(diverged["item"]) == 1
    details = kb.execute("SELECT details FROM review_item WHERE id = %s", (diverged["item"][0]["id"],)).fetchone()[0]
    assert (details["base_revision"], details["current_revision"]) == (1, 2)


def resolve(diverged, world, outcome, role="member"):
    item_id = diverged["item"][0]["id"]
    response = diverged["client"].post(f"{V1}/review/items/{item_id}/resolve", json={"outcome": outcome},
                                       headers=auth(world, role))
    assert response.status_code == 200, response.text
    return response.json()


def test_any_member_takes_the_divergent_edit(diverged, world, kb):
    resolve(diverged, world, "confirmed")
    record_id = diverged["record_id"]
    assert current(kb, record_id) == 3
    assert labels(kb, record_id)[3] == ("Правка администратора", "accepted")
    assert labels(kb, record_id)[2] == ("Правка участника", "none")              # текст участника — в истории


def test_declining_keeps_the_server_version_and_the_declined_text(diverged, world, kb):
    resolve(diverged, world, "refuted")
    record_id = diverged["record_id"]
    assert current(kb, record_id) == 2
    assert labels(kb, record_id)[3] == ("Правка администратора", "declined")


def test_a_later_edit_does_not_close_the_divergence_and_taking_it_does_not_overwrite_it(diverged, world, kb):
    """После расхождения вышла ещё одна правка (n=4): «принять» расходящуюся (n=3) не пишет её поверх n=4 молча —
    её тело встаёт новой ждущей ревизией с новым пунктом divergence (решение после проверки, M3)."""
    record_id = diverged["record_id"]
    edit(diverged["client"], world, "member", record_id, 2, "Ещё правка участника")
    assert current(kb, record_id) == 4
    state = kb.execute("SELECT state FROM review_item WHERE id = %s", (diverged["item"][0]["id"],)).fetchone()[0]
    assert state == "queued"
    resolve(diverged, world, "confirmed")
    texts = labels(kb, record_id)
    assert current(kb, record_id) == 4 and texts[4][0] == "Ещё правка участника"
    assert texts[5] == ("Правка администратора", "pending") and texts[3] == ("Правка администратора", "accepted")
    again = kb.execute("SELECT details FROM review_item WHERE record_id = %s AND reason = 'divergence' "
                       "AND state = 'queued'", (record_id,)).fetchone()[0]
    assert (again["base_revision"], again["current_revision"]) == (2, 4)


def test_taking_a_divergent_edit_right_after_it_writes_on_top(diverged, world, kb):
    """Текущая — та, от которой правка разошлась: принятие делает правку текущей (n=3 > текущей 2)."""
    resolve(diverged, world, "confirmed")
    assert current(kb, diverged["record_id"]) == 3


def test_a_reader_does_not_resolve(diverged, world):
    item_id = diverged["item"][0]["id"]
    response = diverged["client"].post(f"{V1}/review/items/{item_id}/resolve", json={"outcome": "confirmed"},
                                       headers=auth(world, "reader"))
    assert response.status_code == 403


def test_a_personal_base_still_refuses_a_stale_edit(start):
    client = start(person=True)
    made = client.post(f"{V1}/submit", json=batch(fact(label="Исходный текст"))).json()
    record_id = made["records"][0]["record_id"]
    first = {"proposals": [{"target": "atom", "record_id": record_id, "base_revision": 1,
                            "payload": fact(label="Правка 1")}]}
    assert client.post(f"{V1}/submit", json=first).status_code == 200
    second = {"proposals": [{"target": "atom", "record_id": record_id, "base_revision": 1,
                             "payload": fact(label="Правка 2")}]}
    response = client.post(f"{V1}/submit", json=second)
    assert response.status_code == 422
    assert any(i["code"] == "revision_stale" for i in response.json()["issues"])
