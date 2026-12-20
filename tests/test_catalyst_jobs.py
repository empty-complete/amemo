"""Public HTTP entry points and durable attempt fencing on real PostgreSQL."""
from concurrent.futures import ThreadPoolExecutor

import pytest

from amemo import crystals, db, visibility
from amemo.catalyst import dispatch, jobs, recovery, scope

URL = "/api/v1/catalyst/jobs"
BODY = {"client_key": "client", "thread": "chat", "intent": "usage",
        "context": {"scope": {"crystals": [], "atoms": []}}, "limits": {}}


def test_graph_rejects_cycles_missing_and_size_before_sort():
    assert jobs.layers({"a": [], "b": [], "r": ["a", "b"]}) == [("a", "b"), ("r",)]
    for invalid in ({"a": ["b"]}, {"a": ["a"]}, {str(i): [] for i in range(65)}):
        with pytest.raises(jobs.Refused):
            jobs.layers(invalid)


def test_owner_http_job_execution_and_replay(serve, pg):
    client = serve()
    assert client.post(URL, json=BODY).status_code == 403
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    with ThreadPoolExecutor(2) as ex:
        responses = list(ex.map(lambda _: client.post(URL, json=BODY), range(2)))
    assert all(r.status_code == 202 for r in responses)
    receipt = responses[0].json()
    assert responses[1].json() == receipt
    job = receipt["id"]
    assert client.post(URL, json={**BODY, "thread": "different"}).status_code == 409
    assert client.post(URL, json={**BODY, "client_key": "other", "context": {}}).status_code == 400
    assert client.post(URL, json={**BODY, "client_key": "other", "context": {"scope": {}}}).status_code == 403
    assert client.post(URL, json={**BODY, "client_key": "other", "intent": "shell"}).status_code == 400
    state = client.app.state
    assert not recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: False)
    assert recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: True)
    done = client.get(f"{URL}/{job}").json()
    assert done["state"] == "completed" and done["steps"][0]["result"] == {"roles": []}
    assert client.post(URL, json=BODY).json() == receipt
    with pytest.raises(jobs.Refused, match="not_found"):
        jobs.inspect(pg, state.catalyst_registry, "other", job)


def test_old_attempt_cannot_complete_after_pause_resume(pg, dsn):
    db.prepare(pg)
    reg = dispatch.default_registry()
    job = jobs.create(pg, reg, "base/person:ann", BODY)["id"]
    ticket = jobs.claim(pg, reg, "base/person:ann", job, lambda: True)
    request = {"action_key": "pause", "action": "pause", "expected_version": 2}
    paused = jobs.action(pg, reg, "base/person:ann", job, request)
    assert jobs.action(pg, reg, "base/person:ann", job, request) == paused
    with pytest.raises(jobs.Refused, match="key_conflict"):
        jobs.action(pg, reg, "base/person:ann", job, {**request, "action": "cancel"})
    jobs.action(pg, reg, "base/person:ann", job, {"action_key": "resume", "action": "resume", "expected_version": paused["version"]})
    fresh = jobs.claim(pg, reg, "base/person:ann", job, lambda: True)
    jobs.execute(lambda: db.connect(dsn), reg, ticket, lambda: True)
    jobs.execute(lambda: db.connect(dsn), reg, fresh, lambda: True)
    result = jobs.inspect(pg, reg, "base/person:ann", job)
    assert result["state"] == "completed"
    assert [s["state"] for s in result["steps"]] == ["interrupted", "completed"]


def test_previously_visible_result_hidden_after_epoch_change(pg, dsn):
    db.prepare(pg)
    reg = dispatch.default_registry()
    job = jobs.create(pg, reg, "base/person:ann", BODY)["id"]
    assert recovery.tick(lambda: db.connect(dsn), reg, "base/person:ann", lambda: True)
    reg.resolve = lambda conn, owner, context: {**dispatch.empty_scope(conn, owner, context), "revision": "new"}
    with pytest.raises(jobs.Refused, match="scope_changed"):
        jobs.inspect(pg, reg, "base/person:ann", job)
    with pytest.raises(jobs.Refused, match="scope_changed"):
        jobs.create(pg, reg, "base/person:ann", BODY)


def test_priority_preserves_a_job_but_restoring_access_does_not_revive_it(pg, dsn):
    principal = "person:ann"
    owner = f"base/{principal}"
    db.prepare(pg, owner=principal)
    crystal = crystals.main_id(pg)
    reg = dispatch.default_registry()

    def resolve(conn, owner_key, context):
        assert owner_key == owner
        assert visibility.current() == frozenset({crystal})
        return {"scope": context["scope"], "revision": "probe/1", "inputs": {}, "tools": ["usage"]}

    def change(mode):
        scope.update(pg, principal, {"version": scope.settings(pg, principal)["version"],
                                     "crystal": str(crystal), "mode": mode, "priority": "high"})

    reg.register_intent("scoped_usage", lambda snapshot: [dispatch.Step("summary", "usage")], resolve=resolve)
    body = {**BODY, "intent": "scoped_usage", "context": {"scope": {"crystals": [str(crystal)], "atoms": None}}}
    job = jobs.create(pg, reg, owner, body)["id"]
    assert recovery.tick(lambda: db.connect(dsn), reg, owner, lambda: True)
    change("service")
    assert jobs.inspect(pg, reg, owner, job)["state"] == "completed"
    for mode in ("deny", "service"):
        change(mode)
        with pytest.raises(jobs.Refused, match="scope_changed"):
            jobs.inspect(pg, reg, owner, job)
        with pytest.raises(jobs.Refused, match="scope_changed"):
            jobs.create(pg, reg, owner, body)


def test_graph_restarts_without_replaying_completed_dependencies(pg, dsn):
    db.prepare(pg)
    reg = dispatch.default_registry()
    seen = []

    def step(envelope):
        seen.append((envelope.step, envelope.instruction, envelope.parents))
        return dispatch.Outcome({"key": envelope.step})

    reg.register_step("analyze", dispatch.StepType("analyst", "Read the input.", frozenset(), step))
    reg.register_intent("chain", lambda snapshot: [dispatch.Step("a", "analyze"), dispatch.Step("b", "analyze", ("a",))])
    owner = "base/person:ann"
    job = jobs.create(pg, reg, owner, {**BODY, "intent": "chain"})["id"]
    connect = lambda: db.connect(dsn)
    assert recovery.tick(connect, reg, owner, lambda: True)
    attempt = jobs.claim(pg, reg, owner, job, lambda: True)
    pg.execute("UPDATE catalyst_step SET lease_until=now() WHERE attempt_id=%s", (attempt["attempt"],))
    assert recovery.tick(connect, reg, owner, lambda: True)
    assert jobs.inspect(pg, reg, owner, job)["state"] == "completed"
    assert seen == [("a", "Read the input.", {}), ("b", jobs.RESUME + "\nRead the input.", {"a": {"key": "a"}})]
