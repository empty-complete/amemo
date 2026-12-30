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


def test_a_late_edit_of_a_program_is_judged_by_the_text_it_was_made_from(server_, world, kb):
    """Программа прочла ревизию 1 с длинным названием и правит пояснение, а человек тем временем название сократил:
    названия она не меняла — это расхождение, а не отказ (amemo/check/writing.py)."""
    client = server_()
    long = "К" * 81
    made = client.post(f"{V1}/submit", json=batch(fact(label=long)), headers=auth(world, "admin")).json()
    record_id = made["records"][0]["record_id"]
    edit(client, world, "member", record_id, 1, "Кронштейн")
    late = {"target": "atom", "record_id": record_id, "base_revision": 1,
            "payload": fact(label=long, summary_plain={"ru": "Кронштейн держит один анкер."})}
    headers = auth(world, "member", **{"X-Amemo-Agent": "model:claude"})
    response = client.post(f"{V1}/submit", json={"proposals": [late]}, headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["records"][0]["review_state"] == "pending"
    assert labels(kb, record_id)[2] == ("Кронштейн", "none") and current(kb, record_id) == 2


def shown(diverged, kb) -> dict:
    """The ids of the two texts on the screen: the main version now and the proposal of the item."""
    main = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (diverged["record_id"],)).fetchone()[0]
    proposal = kb.execute("SELECT atom_revision_id FROM review_item WHERE id = %s",
                          (diverged["item"][0]["id"],)).fetchone()[0]
    return {"main": str(main), "proposal": str(proposal)}


def resolve(diverged, world, outcome, role="member", status=200, **extra):
    item_id = diverged["item"][0]["id"]
    response = diverged["client"].post(f"{V1}/review/items/{item_id}/resolve", json={"outcome": outcome, **extra},
                                       headers=auth(world, role))
    assert response.status_code == status, response.text
    return response.json()


def test_taking_an_edit_that_changed_the_same_place_asks_and_writes_nothing(diverged, world, kb):
    """Both changed the title since revision 1: accepting is a merge, and the place is named — today's request of an
    older client gets the same answer instead of replacing the other person's text."""
    record_id = diverged["record_id"]
    before = labels(kb, record_id)
    asked = resolve(diverged, world, "confirmed", status=409)
    assert asked["code"] == "merge_places"
    assert [p["path"].split("~")[0] for p in asked["places"]] == ["label.ru"]
    assert asked["places"][0]["own"] == "Правка участника" and asked["places"][0]["cloud"] == "Правка администратора"
    assert "label" in asked["whole_removes"]
    assert asked["main"] == shown(diverged, kb)["main"] and asked["proposal"] == shown(diverged, kb)["proposal"]
    assert labels(kb, record_id) == before and current(kb, record_id) == 2
    state = kb.execute("SELECT state FROM review_item WHERE id = %s", (diverged["item"][0]["id"],)).fetchone()[0]
    assert state == "queued"


def test_any_member_takes_the_divergent_edit_by_choosing_the_place(diverged, world, kb):
    asked = resolve(diverged, world, "confirmed", status=409)
    resolve(diverged, world, "confirmed", choices={asked["places"][0]["path"]: "cloud"},
            shown={**shown(diverged, kb), "digest": asked["digest"]})
    record_id = diverged["record_id"]
    # the merge is a revision of its own above the proposal: the proposal is never current on the way
    assert current(kb, record_id) == 4
    assert labels(kb, record_id)[4] == ("Правка администратора", "none")
    assert labels(kb, record_id)[3] == ("Правка администратора", "accepted")
    assert labels(kb, record_id)[2] == ("Правка участника", "none")              # текст участника — в истории


def test_taking_the_proposal_whole_is_a_separate_choice(diverged, world, kb):
    resolve(diverged, world, "confirmed", whole=True, shown=shown(diverged, kb))
    assert labels(kb, diverged["record_id"])[current(kb, diverged["record_id"])][0] == "Правка администратора"


def test_declining_keeps_the_server_version_and_the_declined_text(diverged, world, kb):
    resolve(diverged, world, "refuted")
    record_id = diverged["record_id"]
    assert current(kb, record_id) == 2
    assert labels(kb, record_id)[3] == ("Правка администратора", "declined")


def test_taking_a_proposal_after_another_edit_asks_again(diverged, world, kb):
    """После расхождения вышла ещё одна правка (n=4): «принять» расходящуюся (n=3) объединяет её с n=4 от её базы
    (n=1). Обе изменили название — место спора, ничего не записано; выбор — объединённая ревизия поверх n=4."""
    record_id = diverged["record_id"]
    edit(diverged["client"], world, "member", record_id, 2, "Ещё правка участника")
    assert current(kb, record_id) == 4
    state = kb.execute("SELECT state FROM review_item WHERE id = %s", (diverged["item"][0]["id"],)).fetchone()[0]
    assert state == "queued"
    # an older client's plain accept: the main version moved after the item was asked — the places again
    asked = resolve(diverged, world, "confirmed", status=409)
    assert asked["code"] == "version_moved"
    assert [p["own"] for p in asked["places"]] == ["Ещё правка участника"]
    assert current(kb, record_id) == 4
    resolve(diverged, world, "confirmed", choices={asked["places"][0]["path"]: "cloud"},
            shown={"main": asked["main"], "proposal": asked["proposal"], "digest": asked["digest"]})
    texts = labels(kb, record_id)
    assert current(kb, record_id) == 5 and texts[5] == ("Правка администратора", "none")
    assert texts[4][0] == "Ещё правка участника" and texts[3] == ("Правка администратора", "accepted")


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


def test_a_stale_edit_with_the_current_text_is_answered_same_and_waits_nowhere(server_, world, kb):
    """loss-8: the edit was made from revision 1, but its text is already the current one (another member wrote
    the same): no waiting revision and no divergence item; the answer names the current revision as «same: main»."""
    client = server_()
    made = client.post(f"{V1}/submit", json=batch(fact(label="Исходный текст")), headers=auth(world, "admin")).json()
    record_id = made["records"][0]["record_id"]
    edit(client, world, "member", record_id, 1, "Одна и та же правка")
    body = {"proposals": [{"target": "atom", "record_id": record_id, "base_revision": 1,
                           "payload": fact(label="Одна и та же правка")}]}
    response = client.post(f"{V1}/submit", json=body, headers=auth(world, "admin"))
    assert response.status_code == 200, response.text
    assert response.json()["records"][0]["created"] is False
    assert labels(kb, record_id) == {1: ("Исходный текст", "none"), 2: ("Одна и та же правка", "none")}
    assert kb.execute("SELECT count(*) FROM review_item WHERE record_id = %s AND reason = 'divergence'",
                      (record_id,)).fetchone()[0] == 0


def test_a_member_merges_a_draft_on_the_team_server_and_nothing_is_written(server_, world, kb):
    """simple-9 on a team server: «Продолжить» in the browser of a member; a reader may not, nothing is written."""
    client = server_()
    made = client.post(f"{V1}/submit", json=batch(fact(label="Исходный текст")), headers=auth(world, "admin")).json()
    record_id = made["records"][0]["record_id"]
    base = kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]
    edit(client, world, "member", record_id, 1, "Правка участника")
    before = labels(kb, record_id)
    path = f"{V1}/records/atm:{record_id}/versions/draft/preview"
    body = {"base_revision": str(base), "payload": fact(label="Черновик администратора")}
    response = client.post(path, json=body, headers=auth(world, "admin"))
    assert response.status_code == 200, response.text
    assert response.json()["heads"]["mine"] == str(base)
    assert client.post(path, json=body, headers=auth(world, "reader")).status_code == 403
    assert labels(kb, record_id) == before


def test_a_draft_joined_without_a_question_is_written_over_the_revision_it_was_joined_with(server_, world, kb):
    """spec-27 live-5: «Записать» beside another's save. The two changed different parts: the preview has no places,
    and its body goes out in the same press with the number of the current revision — both changes stay, no item."""
    client = server_()
    made = client.post(f"{V1}/submit", json=batch(fact(label="Исходный текст")), headers=auth(world, "admin")).json()
    record_id = made["records"][0]["record_id"]

    def head():
        return str(kb.execute("SELECT id FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0])

    base = head()

    def write(role, n, body):
        proposal = {"target": "atom", "record_id": record_id, "base_revision": n, "payload": body}
        response = client.post(f"{V1}/submit", json={"proposals": [proposal]}, headers=auth(world, role))
        assert response.status_code == 200, response.text

    write("member", 1, fact(label="Исходный текст", summary_plain={"ru": "Пояснение участника."}))
    preview = client.post(f"{V1}/records/atm:{record_id}/versions/draft/preview", headers=auth(world, "admin"),
                          json={"base_revision": base, "payload": fact(label="Правка администратора")}).json()
    assert preview["places"] == [] and preview["heads"]["other"] == head()
    write("admin", 2, preview["result"]["payload"])
    assert labels(kb, record_id) == {1: ("Исходный текст", "none"), 2: ("Исходный текст", "none"),
                                     3: ("Правка администратора", "none")}
    joined = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()[0]
    assert joined["summary_plain"] == {"ru": "Пояснение участника."}
    assert kb.execute("SELECT count(*) FROM review_item WHERE record_id = %s AND reason = 'divergence'",
                      (record_id,)).fetchone()[0] == 0
