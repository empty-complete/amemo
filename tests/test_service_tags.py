"""Теги в HTTP v1 (спецификация 2026-12-21-amemo-tag-management-design): весь список, переименование и объединение,
права.
starlette.testclient на настоящей базе (PostgreSQL 18)."""
import pytest

import contract
from amemo import api, records
from amemo.records import Item
from amemo.service import access
from test_cloud_access import CLOUD
from test_service_core import tokens_file
from test_service_write import BOT, V1, problem

pytest_plugins = ["test_service_write", "test_cloud_access"]     # фикстуры kb, start, svc

PATH = "/tags/rename"


def note(kb, label, tags, agent=BOT) -> str:
    payload = {"kind": "fact", "label": {"ru": label}, "summary_plain": {"ru": label}, "tags": tags}
    done = records.commit(kb, [Item("atom", payload)], agent=agent)
    return f"atm:{done.revisions[0].record_id}"


def tags_of(kb, ref) -> list[str]:
    return kb.execute("SELECT payload->'tags' FROM atom_current WHERE atom_id = %s", (ref[4:],)).fetchone()[0]


def rename(client, **body):
    return client.post(f"{V1}{PATH}", json=body)


def test_all_tags_come_whole_and_count_records(start, kb):
    client = start(person=True)
    for i in range(60):
        note(kb, f"Заметка {i}", [f"t{i:02d}"])
    note(kb, "Две метки", ["t00", "Научка"])
    got = contract.check(client.get(f"{V1}/tags", params={"all": "true"}), "/tags")
    assert len(got) == 61                                          # без all список кончается на 50
    assert {"tag": "t00", "count": 2} in got and {"tag": "Научка", "count": 1} in got
    assert [x["tag"] for x in got if x["tag"].startswith("t")] == [f"t{i:02d}" for i in range(60)]
    assert len(client.get(f"{V1}/tags").json()) == 50
    for extra in ({"q": "t"}, {"limit": "5"}, {"order": "recent"}, {"order": "frequent"}):
        problem(client.get(f"{V1}/tags", params={"all": "true", **extra}), 400, "bad_request", "/tags")
    problem(client.get(f"{V1}/tags", params={"all": "maybe"}), 400, "bad_request", "/tags")


def test_all_tags_distinguish_document_cards_without_changing_the_total(start, kb):
    client = start(person=True)
    note(kb, "Мысль", ["ветер"])
    doc = {"kind": "document", "label": {"ru": "Отчёт"}, "tags": ["ветер"]}
    records.commit(kb, [Item("atom", doc)], agent=BOT)
    card = {**doc, "tags": ["ветер", "отчёт"], "bib": {"type": "report", "title": "О ветре"}}
    records.commit(kb, [Item("atom", card)], agent="person:anna")
    got = contract.check(client.get(f"{V1}/tags", params={"all": "true"}), "/tags")
    assert {"tag": "ветер", "count": 3, "documents": 1} in got
    assert {"tag": "отчёт", "count": 1, "documents": 1} in got
    assert {"tag": "ветер", "count": 3} in client.get(f"{V1}/tags").json()


def test_rename_and_merge_by_the_person(start, kb):
    client = start(person=True)
    first = note(kb, "Первая", ["yfxer"])
    got = contract.check(rename(client, **{"from": "yfxer", "to": "наука"}), PATH, "post")
    assert got == {"from": "yfxer", "to": "наука", "merged": False, "changed": 1, "links_retired": 0, "skipped": []}
    assert tags_of(kb, first) == ["наука"]
    note(kb, "Вторая", ["Научка"])
    note(kb, "Третья", ["Научка"])
    body = problem(rename(client, **{"from": "наука", "to": "научка"}), 409, "tag_exists", PATH, "post")
    assert body["target"] == {"tag": "Научка", "count": 2, "change": 1, "stay": 0}
    assert tags_of(kb, first) == ["наука"]
    got = contract.check(rename(client, **{"from": "наука", "to": "Научка", "merge": True}), PATH, "post")
    assert got["merged"] is True and got["to"] == "Научка" and got["changed"] == 1
    assert tags_of(kb, first) == ["Научка"]


def test_refusals(start, kb):
    client = start(person=True)
    note(kb, "Первая", ["yfxer"])
    note(kb, "Вторая", ["Научка"])
    problem(rename(client, to="x"), 400, "bad_request", PATH, "post")
    problem(rename(client, **{"from": "yfxer", "to": "x", "merge": 1}), 400, "bad_request", PATH, "post")
    problem(rename(client, **{"from": "нет", "to": "x"}), 404, "tag_not_found", PATH, "post")
    problem(rename(client, **{"from": "yfxer", "to": "два слова"}), 422, "tag_invalid", PATH, "post")
    body = problem(rename(client, **{"from": "yfxer", "to": "научка", "merge": True}), 409, "tag_exists", PATH,
                   "post")                                  # подтверждена не та цель
    assert body["target"]["tag"] == "Научка"
    note(kb, "Третья", ["два слова"])
    body = problem(rename(client, **{"from": "yfxer", "to": "два слова", "merge": True}), 409, "tag_unwritable",
                   PATH, "post")
    assert body["target"] == {"tag": "два слова", "count": 1}


def test_only_the_person_of_the_app(start, kb, tmp_path):
    ref = note(kb, "Первая", ["yfxer"])
    model = start()
    problem(rename(model, **{"from": "yfxer", "to": "x"}), 403, "person_required", PATH, "post")
    person = start(person=True)
    problem(person.post(f"{V1}{PATH}", json={"from": "yfxer", "to": "x"}, headers={"X-Amemo-Agent": "model:x"}),
            403, "person_required", PATH, "post")
    shared = start({"AMEMO_TOKENS": tokens_file(tmp_path, ("t-write", "person:anna", True))})
    shared.headers["Authorization"] = "Bearer t-write"
    problem(rename(shared, **{"from": "yfxer", "to": "x"}), 403, "person_required", PATH, "post")
    assert tags_of(kb, ref) == ["yfxer"]


def test_team_server_does_not_offer_it():
    rule = access.HTTP[("POST", f"{V1}{PATH}")]
    refusal = access.decide(rule, None, model=False, what="renaming a tag")
    assert (refusal.status, refusal.code) == (403, "off_in_team") and "every member" in refusal.detail


def test_cloud_chat_does_not_reach_it(svc, kb):
    ref = note(kb, "Первая", ["yfxer"])
    svc.open_()
    assert svc.post(f"{CLOUD}{V1}{PATH}", json={"from": "yfxer", "to": "x"}).status_code == 404
    assert tags_of(kb, ref) == ["yfxer"]


def test_library_refuses_a_model(kb):
    note(kb, "Первая", ["yfxer"])
    with pytest.raises(api.Forbidden):
        api.tags_rename(kb, "yfxer", "x", agent="model:x")
