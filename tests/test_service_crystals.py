"""Кристаллы в HTTP v1 и CLI (спецификация 2026-12-13-amemo-crystals-design): ответы по контракту, права, отказы,
параметр crystal, создание записи в кристалле. starlette.testclient на настоящей базе (PostgreSQL 18)."""
import contract
from amemo import crystals, ids, records
from amemo.records import Item
from ontology_support import schema, uploaded
from test_cli import js
from test_crystal_ontology import install
from test_service_write import BOT, V1, batch, fact, post_submit, problem

pytest_plugins = ["test_service_write", "test_cli"]     # фикстуры kb, start, run


def note(kb, label, crystal=None) -> str:
    payload = {"kind": "fact", "label": {"ru": label}, "summary_plain": {"ru": label}}
    done = records.commit(kb, [Item("atom", payload)], agent=BOT, crystal=crystal)
    return f"atm:{done.revisions[0].record_id}"


def test_crystals_lifecycle_by_the_person(start, kb):
    client = start(person=True)
    listed = contract.check(client.get(f"{V1}/crystals"), "/crystals")
    assert [(c["name"], c["main"]) for c in listed["crystals"] if not c.get("purpose")] == [("Основной", True)]
    assert {c.get("purpose") for c in listed["crystals"]} == {None, "inbox", "agent_inbox", "catalyst"}
    made = client.post(f"{V1}/crystals", json={"name": "Работа"})
    assert made.status_code == 201, made.text
    work = contract.check(made, "/crystals", "post")["id"]
    renamed = contract.check(client.patch(f"{V1}/crystals/{work}", json={"name": "Работа и дом"}),
                             "/crystals/{id}", "patch")
    assert renamed["name"] == "Работа и дом"
    ref = note(kb, "Анкер М10")
    moved = contract.check(client.post(f"{V1}/crystals/{work}/atoms", json={"refs": [ref]}),
                           "/crystals/{id}/atoms", "post")
    assert moved["count"] == 1 and moved["moved"][0]["to"] == work
    main = listed["crystals"][0]["id"]
    merged = contract.check(client.post(f"{V1}/crystals/{work}/merge", json={"into": main}),
                            "/crystals/{id}/merge", "post")
    assert merged["atoms"] == 1 and merged["into"]["id"] == main and merged["from"] == work
    assert [c["id"] for c in contract.check(client.get(f"{V1}/crystals"), "/crystals")["crystals"]] == [
        c["id"] for c in listed["crystals"]]


def test_crystal_refusals(start, kb):
    client = start(person=True)
    work = client.post(f"{V1}/crystals", json={"name": "Работа"}).json()["id"]
    main = str(crystals.main_id(kb))
    problem(client.post(f"{V1}/crystals", json={"name": "работа"}), 409, "crystal_exists", "/crystals", "post")
    problem(client.post(f"{V1}/crystals/{main}/merge", json={"into": work}), 409, "crystal_main",
            "/crystals/{id}/merge", "post")
    problem(client.post(f"{V1}/crystals/{work}/merge", json={"into": work}), 422, "crystal_invalid",
            "/crystals/{id}/merge", "post")
    client.post(f"{V1}/crystals/{work}/merge", json={"into": main})
    problem(client.post(f"{V1}/crystals/{work}/atoms", json={"refs": [note(kb, "Анкер")]}), 409, "crystal_retired",
            "/crystals/{id}/atoms", "post")
    problem(client.post(f"{V1}/crystals", json={"name": " "}), 422, "crystal_invalid", "/crystals", "post")
    problem(client.post(f"{V1}/crystals", json={}), 400, "bad_request", "/crystals", "post")
    problem(client.patch(f"{V1}/crystals/{ids.uuid7()}", json={"name": "X"}), 404, "crystal_not_found",
            "/crystals/{id}", "patch")
    model = start()
    for response, path, method in (
            (model.post(f"{V1}/crystals", json={"name": "Модель"}), "/crystals", "post"),
            (model.patch(f"{V1}/crystals/{main}", json={"name": "Модель"}), "/crystals/{id}", "patch"),
            (model.post(f"{V1}/crystals/{main}/atoms", json={"refs": [note(kb, "Б")]}), "/crystals/{id}/atoms",
             "post"),
            (model.post(f"{V1}/crystals/{main}/merge", json={"into": work}), "/crystals/{id}/merge", "post")):
        assert "only a person" in problem(response, 403, "forbidden", path, method)["detail"]
    contract.check(model.get(f"{V1}/crystals"), "/crystals")                       # читает любой


def test_a_missing_kind_is_named_in_the_refusal(start, kb):
    client = start(person=True)
    work = client.post(f"{V1}/crystals", json={"name": "Работа"}).json()["id"]
    main = crystals.main_id(kb)
    doc = schema(kb, main)
    doc["concepts"].append({"scheme": "kind", "code": "round", "family": "work", "label": {"ru": "обход"}})
    install(kb, main, uploaded(doc))
    done = records.commit(kb, [Item("atom", {"kind": "round", "label": {"ru": "Обход мачты"}})], agent=BOT)
    refused = problem(client.post(f"{V1}/crystals/{work}/atoms",
                                  json={"refs": [f"atm:{done.revisions[0].record_id}"]}),
                      409, "kind_missing", "/crystals/{id}/atoms", "post")
    assert {k: refused[k] for k in ("crystal", "kind", "kind_label", "own")} == {
        "crystal": "Работа", "kind": "round", "kind_label": {"ru": "обход"}, "own": True}


def test_filter_and_capture_over_http(start, kb):
    client = start(person=True)
    work = client.post(f"{V1}/crystals", json={"name": "Работа"}).json()["id"]
    other = note(kb, "Кронштейн крепится к закладной")
    done = post_submit(client, batch(fact(), crystal=work))
    assert done.status_code == 200, done.text
    ref = done.json()["records"][0]["ref"]
    for path, params, key in (("/records", {}, "items"), ("/search", {"q": "Кронштейн"}, "items"),
                              ("/similar", {"q": "Кронштейн закладной"}, "items"),
                              ("/graph", {"limit": "all"}, "nodes"), ("/changes", {}, "events")):
        body = contract.check(client.get(f"{V1}{path}", params={**params, "crystal": work}), path)
        found = {x.get("ref") for x in body[key]}
        assert ref in found and other not in found, path
        every = contract.check(client.get(f"{V1}{path}", params=params), path)
        assert {ref, other} <= {x.get("ref") for x in every[key]}, path
    page = contract.check(client.get(f"{V1}/records"), "/records")
    assert next(i for i in page["items"] if i["ref"] == ref)["crystal"] == {"id": work, "name": "Работа"}
    problem(client.get(f"{V1}/records", params={"crystal": "work"}), 400, "bad_request", "/records")
    problem(client.get(f"{V1}/records", params={"crystal": str(ids.uuid7())}), 404, "crystal_not_found", "/records")
    problem(post_submit(client, batch(fact("@b"), crystal=str(ids.uuid7()))), 404, "crystal_not_found", "/submit",
            "post")


# --- amemo crystal ---

def test_amemo_crystal(run, kb):
    code, out, err = run("crystal", "create", "Работа", "--json")
    assert code == 0, err
    work = js(out)["id"]
    code, out, _ = run("crystal", "rename", work, "Работа и дом", "--json")
    assert code == 0 and js(out)["name"] == "Работа и дом"
    ref = note(kb, "Анкер М10")
    code, out, _ = run("crystal", "move", work, ref, "--json")
    assert code == 0 and js(out)["count"] == 1
    main = str(crystals.main_id(kb))
    code, out, _ = run("crystal", "list")
    assert code == 0 and "Работа и дом  1 record" in out and "(main)" in out
    code, _, err = run("crystal", "merge", main, "--into", work)
    assert code == 6 and "main crystal" in err
    code, out, _ = run("crystal", "merge", work, "--into", main, "--json")
    assert code == 0 and js(out)["atoms"] == 1
    code, _, err = run("crystal", "create", "Модель", "--agent", "model:x")
    assert code == 2 and "only a person" in err


def test_base_and_main_crystal_share_one_name_in_the_cli(run, kb):
    code, _, err = run("base", "name", "Мастерская")
    assert code == 0, err
    code, out, _ = run("crystal", "list", "--json")
    assert js(out)["crystals"][0] == {**js(out)["crystals"][0], "name": "Мастерская", "main": True}
    main = str(crystals.main_id(kb))
    code, _, err = run("crystal", "rename", main, "Площадка")
    assert code == 0, err
    code, out, _ = run("base", "name")
    assert code == 0 and out.strip() == "Площадка"


def test_owner_memory_actions_use_the_session_and_visible_revision(start, kb):
    owner = start(person=True)
    model = start()
    path = f"{V1}/catalyst/memory"
    assert model.get(path).status_code == 403
    assert model.put(path, json={"profile": True, "epoch": 0}).status_code == 403
    assert owner.get(path).json() == {"profile": False, "epoch": 0, "items": [], "legacy": []}
    assert owner.put(path, json={"profile": True, "epoch": 0, "owner": "person:else"}).status_code == 400
    assert owner.post(path, json={"text": "Schedule the weekly review on Friday"}).status_code == 200
    state = owner.get(path).json()
    item, = state["items"]
    assert item["purpose"] == "agreement" and item["partition"] == "linker" and not state["profile"]
    route = path + "/" + item["ref"][4:]
    corrected = {"action": "correct", "revision": 1, "text": "Schedule the weekly review on Monday"}
    assert owner.post(route, json=corrected).status_code == 200
    assert owner.post(route, json=corrected).status_code == 409
    updated, = owner.get(path).json()["items"]
    assert updated["revision"] == 2 and updated["note"] == corrected["text"]
    assert owner.post(route, json={"action": "forget", "revision": 2}).status_code == 200
    assert not owner.get(path).json()["items"]


def test_forget_blocks_transitive_recall_and_reextraction_without_changing_the_source(start, kb, store):
    import uuid

    import pytest
    from amemo import api
    from amemo.agents import memory
    from amemo.catalyst import scope
    from test_service_write import PERSON

    client = start(person=True)
    path = f"{V1}/catalyst/memory"
    assert client.put(path, json={"profile": True, "epoch": 0}).status_code == 200
    source = records.commit(kb, [Item("atom", {"kind": "note", "label": {"en": "Workshop schedule"},
                                              "body": {"en": "Fridays at noon"}})], agent=PERSON).revisions[0]
    with scope.operation(kb, PERSON):
        observation = memory.write(kb, store, None, "Workshop meetings happen on Friday", owner=PERSON,
                                   sources=[source.revision_id])
        oid = uuid.UUID(observation["ref"][4:])
        head, = kb.execute("SELECT id FROM atom_current WHERE atom_id=%s", (oid,)).fetchone()
        derived = memory.write(kb, store, None, "Leave the Friday slot free", owner=PERSON, sources=[head])
        assert len(memory.recall(kb, owner=PERSON)) == 2
    assert client.put(path, json={"profile": False, "epoch": 1}).status_code == 200
    managed = {item["ref"] for item in client.get(path).json()["items"]}
    assert managed == {observation["ref"], derived["ref"]}
    assert client.post(f"{path}/{oid}", json={"action": "forget", "revision": 1}).status_code == 200
    assert client.put(path, json={"profile": True, "epoch": 2}).status_code == 200
    with scope.operation(kb, PERSON):
        assert memory.recall(kb, owner=PERSON) == []
        with pytest.raises(api.Forbidden, match="basis unavailable"):
            memory.write(kb, store, None, "A fresh inference about the workshop", owner=PERSON,
                         sources=[source.revision_id])
        with pytest.raises(api.Forbidden, match="basis unavailable"):
            memory.write(kb, store, None, "Workshop meetings happen on Friday", owner=PERSON, sources=[])
    assert kb.execute("SELECT id FROM atom_current WHERE atom_id=%s", (source.record_id,)).fetchone() == (source.revision_id,)


def test_http_owner_and_external_requests_route_only_new_records(start, kb):
    owner, external = start(person=True), start()
    homes = {c["purpose"]: c["id"] for c in owner.get(f"{V1}/crystals").json()["crystals"] if c.get("purpose")}
    for client, purpose, label in ((owner, "inbox", "Owner choice"), (external, "agent_inbox", "External choice")):
        proposal = {"target": "atom", "payload": {"kind": "note", "basis": "assumed", "label": {"en": label},
                                                   "summary_plain": {"en": label}, "body": {"en": label}}}
        response = client.post(f"{V1}/submit", json={"proposals": [proposal], "owner": "person:spoof"})
        assert response.status_code == 200, response.text
        rid = response.json()["records"][0]["record_id"]
        assert kb.execute("SELECT crystal::text FROM atom WHERE id=%s", (rid,)).fetchone()[0] == homes[purpose]


def test_the_crystal_page_counts_only_the_chosen_crystal(start, kb):
    """«О кристалле» names one crystal and counts its records, links and queue; without it every crystal."""
    client = start(person=True)
    work = contract.check(client.post(f"{V1}/crystals", json={"name": "Работа"}), "/crystals", "post")["id"]
    a, b = note(kb, "Анкер М10", crystal=work), note(kb, "Анкер М12", crystal=work)
    records.commit(kb, [], links=[{"rel": "see_also", "src": a, "dst": b}], agent=BOT)
    note(kb, "Дома")
    whole = contract.check(client.get(f"{V1}/base"), "/base")
    one = contract.check(client.get(f"{V1}/base", params={"crystal": work}), "/base")
    assert one["name"] == "Работа" and one["counts"]["atoms"] == 2 and one["counts"]["links"] == 1
    assert one["counts"]["objects"] == 0
    assert whole["counts"]["atoms"] >= 3 and whole["counts"]["links"] >= 1
    assert one["review_open"] <= whole["review_open"]
    problem(client.get(f"{V1}/base", params={"crystal": "not-a-uuid"}), 400, "bad_request", "/base")
