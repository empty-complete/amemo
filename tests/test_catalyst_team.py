import pytest

from test_catalyst_orchestrator import dialogue_run as dialogue_run

from amemo.catalyst import jobs, recovery
from amemo.catalyst.team.changes import choice_key
from amemo.catalyst.builtins import ROLES
from amemo.catalyst.team import registry


def test_factory_and_archiving():
    assert set(registry.factory()) == set(ROLES)
    assert registry.archive_candidate(90, pinned=False, running=False)
    assert not registry.archive_candidate(89, pinned=False, running=False)
    assert not registry.archive_candidate(100, pinned=True, running=False)
    assert not registry.archive_candidate(100, pinned=False, running=True)


@pytest.mark.parametrize("role", ["catalyst", "archivist", "../custom"])
def test_custom_role_cannot_shadow_factory(role):
    with pytest.raises(ValueError):
        registry.validate_role({**registry.factory()["analyst"], "id": role})


URL = "/api/v1/catalyst/team"


def review(client, action, data):
    generation = client.get(URL).json()["generation"]
    reply = client.post(URL + "/preview", json=dict(generation=generation, action=action, data=data))
    assert reply.status_code == 200, reply.text
    return reply.json()


def accept(client, preview):
    reply = client.post(
        URL + "/apply", json={"id": preview["id"], "fingerprint": preview["fingerprint"], "confirm": True}
    )
    assert reply.status_code == 200, reply.text
    return reply.json()


def test_http_owner_only_and_stale_preview(serve):
    client = serve()
    assert client.get(URL).status_code == 403
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    assert client.get(URL, headers={"X-Amemo-Agent": "model:local"}).status_code == 403
    a = review(client, "select", dict(style="scholar", language="ru"))
    b = review(client, "select", dict(style="explorer", language="en"))
    state = accept(client, a)
    assert state["style"] == "scholar" and state["head"] and len(state["history"]) == 1
    assert (
        client.post(URL + "/apply", json={"id": b["id"], "fingerprint": b["fingerprint"], "confirm": True}).status_code
        == 409
    )


def test_two_roles_share_model_but_keep_identity_history_and_archive(dialogue_run, pg):
    client, app, body, calls, _ = dialogue_run
    choice = choice_key(client.get(URL).json()["choices"][0])
    role = registry.factory()["analyst"]
    for key, alias in [("reader-one", "First"), ("reader-two", "Second")]:
        accept(
            client,
            review(client, "role", {"role": {**role, "id": key}, "local": {"connection_id": choice, "alias": alias}}),
        )

    def ask(key, request_id):
        return client.post(
            "/api/v1/catalyst/dialogue",
            json={
                **body,
                "intent": key,
                "client_key": request_id,
                "context": {**body["context"], "mentions": [{"kind": "role", "id": key}], "ui_language": "ru"},
            },
        )

    result = ask("reader-one", "run")
    assert result.status_code == 200, result.text
    job = result.json()
    accept(client, review(client, "local", {"id": "reader-one", "patch": {"alias": "New name"}}))
    assert recovery.tick(app.pool.connection, app.catalyst_registry, app.catalyst_owner, lambda: True)
    stored = jobs.inspect(pg, app.catalyst_registry, app.catalyst_owner, job["id"])["steps"][0]
    assert stored["label"] == "First" and stored["role"] == "reader-one" and stored["result"]["findings"]
    assert len(calls) == 1
    accept(client, review(client, "local", {"id": "reader-one", "patch": {"archived": True}}))
    assert ask("reader-one", "denied").status_code == 409
    roles = client.get("/api/v1/catalyst/dialogue/mentions", params={"kind": "role", "q": "reader-"}).json()["items"]
    assert roles == [{"id": "reader-two", "label": "Second"}]
    thread = client.get("/api/v1/catalyst/dialogue/threads/" + job["thread"]).json()["items"]
    assert thread[0]["job"]["steps"][0]["label"] == "First"
    state = accept(client, review(client, "local", {"id": "reader-one", "patch": {"archived": False}}))
    other = next(r for r in state["roles"] if r["id"] == "reader-two")
    assert other["alias"] == "Second" and other["connection_id"] == choice
    assert ask("reader-one", "restored").status_code == 200


def test_a_rewritten_task_reaches_its_helper_and_an_own_helper_needs_no_model(dialogue_run):
    client, app, body, _, _ = dialogue_run
    told, transport = [], app.catalyst_registry.complete

    def complete(choice, keys, instruction, *rest):
        told.append(instruction)
        return transport(choice, keys, instruction, *rest)

    def ask(intent, key):
        mentions = [] if intent == "compare" else [{"kind": "role", "id": intent}]
        context = {**body["context"], "mentions": mentions, "ui_language": "ru"}
        return client.post("/api/v1/catalyst/dialogue", json={**body, "intent": intent, "client_key": key,
                                                              "context": context})

    def tick():
        assert recovery.tick(app.pool.connection, app.catalyst_registry, app.catalyst_owner, lambda: True)

    app.catalyst_registry.complete = complete
    state = accept(client, review(client, "task", {"id": "dialectician", "task": "Спорь мягко."}))
    assert {r["id"]: r["task"] for r in state["roles"] if r["task"]} == {"dialectician": "Спорь мягко."}
    assert ask("compare", "told").status_code == 200
    tick()
    tick()
    assert ["Спорь мягко." in text for text in told] == [True, False]
    own = {**registry.factory()["analyst"], "id": "translator", "name": "Переводчик", "instruction": "Переводи."}
    accept(client, review(client, "role", {"role": own}))
    reply = ask("translator", "own")
    assert reply.status_code == 200, reply.text
    tick()
    assert told[-1].startswith("Переводи.")
    accept(client, review(client, "local", {"id": "dialectician", "patch": {"archived": True}}))
    assert ask("compare", "off").json()["code"] == "role_unavailable"
    state = accept(client, review(client, "remove", {"id": "translator"}))
    assert "translator" not in {r["id"] for r in state["roles"]}


def test_temporary_role_can_only_be_used_by_its_first_job(dialogue_run):
    client, app, body, _, _ = dialogue_run
    choice = choice_key(client.get(URL).json()["choices"][0])
    role = {**registry.factory()["analyst"], "id": "once"}
    preview = review(client, "temporary", {"role": role, "local": {"connection_id": choice}})
    assert "once" not in preview["files"]["catalyst.json"]
    accept(client, preview)
    request = {**body, "intent": "once", "context": {**body["context"], "mentions": [{"kind": "role", "id": "once"}]}}
    first = client.post("/api/v1/catalyst/dialogue", json=request)
    assert first.status_code == 200, first.text
    assert client.post("/api/v1/catalyst/dialogue", json={**request, "client_key": "again"}).status_code == 409
    assert recovery.tick(app.pool.connection, app.catalyst_registry, app.catalyst_owner, lambda: True)
    assert client.get("/api/v1/catalyst/jobs/" + first.json()["id"]).json()["steps"][0]["state"] == "completed"


def test_declining_idle_suggestion_leaves_role_available(serve, pg):
    client = serve()
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    role = registry.factory()["analyst"] | {"id": "quiet-role"}
    original = accept(client, review(client, "role", {"role": role}))
    pg.execute("UPDATE catalyst_role_state SET created=now()-interval '91 days' WHERE role_id=%s", (role["id"],))
    item = next(r for r in client.get(URL).json()["roles"] if r["id"] == role["id"])
    assert item["archive_suggested"] and not item["archived"]
    offer = review(client, "local", {"id": role["id"], "patch": {"archived": True}})
    reply = client.post(URL + "/apply", json={"id": offer["id"], "fingerprint": offer["fingerprint"], "confirm": False})
    assert reply.status_code == 400 and client.get(URL).json()["head"] == original["head"]
    assert role["id"] in {
        r["id"] for r in client.get("/api/v1/catalyst/dialogue/mentions", params={"kind": "role"}).json()["items"]
    }


def test_revoking_local_tool_between_preview_and_dispatch_pauses_job(dialogue_run):
    client, app, body, calls, _ = dialogue_run
    binding = choice_key(client.get(URL).json()["choices"][0])
    role = registry.factory()["analyst"] | {"id": "checked-reader"}
    accept(client, review(client, "role", {"role": role, "local": {"connection_id": binding, "read_selected": True}}))
    reply = client.post(
        "/api/v1/catalyst/dialogue",
        json={
            **body,
            "intent": role["id"],
            "context": {**body["context"], "mentions": [{"kind": "role", "id": role["id"]}]},
        },
    )
    reply.raise_for_status()
    job = reply.json()["id"]
    with app.pool.connection() as conn:
        assert jobs._row(conn, app.catalyst_owner, job)["plan"]["specialist"]["tools"] == ["open_sources"]
    accept(client, review(client, "local", {"id": role["id"], "patch": {"read_selected": False}}))
    with app.pool.connection() as conn:
        assert jobs.claim(conn, app.catalyst_registry, app.catalyst_owner, job, lambda: True) is None
        assert jobs.inspect(conn, app.catalyst_registry, app.catalyst_owner, job)["state"] == "paused"
    assert not calls
