"""Кристаллы в HTTP v1 и CLI (спецификация 2026-12-13-amemo-crystals-design): ответы по контракту, права, отказы,
параметр crystal, создание записи в кристалле. starlette.testclient на настоящей базе (PostgreSQL 18)."""
import contract
from amemo import crystals, ids, records
from amemo.records import Item
from test_cli import js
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
