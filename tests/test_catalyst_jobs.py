"""Public HTTP entry points and durable attempt fencing on real PostgreSQL."""
from concurrent.futures import ThreadPoolExecutor

import pytest

from amemo import crystals, db, rights, visibility
from amemo.catalyst import dispatch, jobs, recovery, resources, scope

URL = "/api/v1/catalyst/jobs"
BODY = {"client_key": "client", "thread": "chat", "intent": "usage",
        "context": {"scope": {"crystals": [], "atoms": []}}, "limits": {}}


def test_graph_rejects_cycles_missing_and_size_before_sort():
    assert jobs.layers({"a": [], "b": [], "r": ["a", "b"]}) == [("a", "b"), ("r",)]
    for invalid in ({"a": ["b"]}, {"a": ["a"]}, {str(i): [] for i in range(65)}):
        with pytest.raises(jobs.Refused):
            jobs.layers(invalid)


def test_owner_http_job_execution_and_replay(serve, pg, monkeypatch):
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
    # browser mode, no desktop session: nothing will claim the job, so it is not in progress
    monkeypatch.setattr(recovery, "live", lambda: False)
    assert client.get(URL).json() == {"jobs": [], "active": 0, "running": [], "session": False}
    # a live session runs it: a queued job counts as active for the crystal until it finishes
    monkeypatch.setattr(recovery, "live", lambda: True)
    assert client.get(URL).json() == {"jobs": [], "active": 1, "running": [job], "session": True}
    state = client.app.state
    assert not recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: False)
    assert recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: True)
    done = client.get(f"{URL}/{job}").json()
    assert done["state"] == "completed" and done["steps"][0]["result"] == {"roles": []}
    # it finished: it leaves the running list, and its own record says how it ended
    assert client.get(URL).json() == {"jobs": [], "active": 0, "running": [], "session": True}
    assert done["session"] is True
    assert client.post(URL, json=BODY).json() == receipt
    with pytest.raises(jobs.Refused, match="not_found"):
        jobs.inspect(pg, state.catalyst_registry, "other", job)


def test_unknown_dispatch_is_visible_and_can_be_stopped_without_resending(serve, pg):
    client = serve()
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    state = client.app.state
    registry, owner = state.catalyst_registry, state.catalyst_owner
    paid = dispatch.Connection("account", "codex-api", "gpt-5.4", cost=2, tokens=800, calls=1)
    registry.register_step("metered", dispatch.StepType("analyst", "Read.", frozenset(),
                                                        lambda e: dispatch.Outcome({}), (paid,)))
    registry.register_intent("metered", lambda s: [dispatch.Step("single", "metered")])
    resources.configure(pg, owner, registry, {"tokens": 800, "cost": 2, "calls": 1})
    job = client.post(URL, json={**BODY, "intent": "metered"}).json()["id"]
    ticket = jobs.claim(pg, registry, owner, job, lambda: True)
    pg.execute("UPDATE catalyst_step SET dispatched=true,uncertain=true,lease_until=now() WHERE attempt_id=%s",
               (ticket["attempt"],))
    recovery.expired(pg, registry, owner, lambda: True)

    pending, = client.get(URL).json()["jobs"]
    assert pending["id"] == job and pending["proposal"] is None
    assert pending["steps"][0]["reason"] == "unconfirmed_dispatch"
    url = f"{URL}/{job}/actions"
    action = {"action_key": "stop", "expected_version": pending["version"]}
    assert client.post(url, json={**action, "action": "confirm"}).status_code == 409
    assert client.post(url, json={**action, "action": "resume"}).status_code == 409
    action["expected_version"] = pending["version"] - 1        # the last version an older page saw
    assert client.post(url, json={**action, "action": "pause"}).json()["code"] == "state_conflict"
    receipt = client.post(url, json={**action, "action": "cancel"}).json()
    assert receipt["state"] == "cancelled"
    assert client.post(url, json={**action, "action": "cancel"}).json() == receipt
    assert not client.get(URL).json()["jobs"]
    assert jobs.claim(pg, registry, owner, job, lambda: True) is None
    assert pg.execute("SELECT billing_event,cost FROM catalyst_usage WHERE attempt_id=%s",
                      (ticket["attempt"],)).fetchall() == [("reserved", 2)]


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
    # another revision of the inputs alone leaves a finished answer visible
    assert jobs.inspect(pg, reg, "base/person:ann", job)["state"] in jobs.TERMINAL
    # a new permission epoch hides it
    scope.revoke(pg, "person:ann")
    with pytest.raises(jobs.Refused, match="scope_changed"):
        jobs.inspect(pg, reg, "base/person:ann", job)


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
        rights.choose(pg, principal, "catalyst", seen=rights.version(pg, principal), crystal=crystal, mode=mode)

    reg.register_intent("scoped_usage", lambda snapshot: [dispatch.Step("summary", "usage")], resolve=resolve)
    body = {**BODY, "intent": "scoped_usage", "context": {"scope": {"crystals": [str(crystal)], "atoms": None}}}
    job = jobs.create(pg, reg, owner, body)["id"]
    assert recovery.tick(lambda: db.connect(dsn), reg, owner, lambda: True)
    scope.update(pg, principal, {"version": rights.version(pg, principal), "crystal": str(crystal),
                                 "priority": "high"})
    assert jobs.inspect(pg, reg, owner, job)["state"] == "completed"
    for mode in ("deny", "service"):
        change(mode)
        with pytest.raises(jobs.Refused, match="scope_changed"):
            jobs.inspect(pg, reg, owner, job)
        with pytest.raises(jobs.Refused, match="scope_changed"):
            jobs.create(pg, reg, owner, body)


@pytest.mark.parametrize("stop", ("cancel", "deadline"))
def test_stopping_after_one_completed_step_preserves_partial_result(pg, dsn, stop):
    db.prepare(pg)
    owner = "base/person:ann"
    reg = dispatch.default_registry()
    reg.register_intent("two", lambda s: [dispatch.Step("a", "usage"), dispatch.Step("b", "usage", ("a",))])
    job = jobs.create(pg, reg, owner, {**BODY, "intent": "two"})["id"]
    assert recovery.tick(lambda: db.connect(dsn), reg, owner, lambda: True)
    if stop == "deadline":
        pg.execute("UPDATE catalyst_job SET deadline=now() WHERE id=%s", (job,))
        assert jobs.claim(pg, reg, owner, job, lambda: True) is None
    else:
        version = jobs.inspect(pg, reg, owner, job)["version"]
        stop = {"action_key": "stop", "action": "cancel", "expected_version": version}
        assert jobs.action(pg, reg, owner, job, stop)["stopped"] is True
        assert "stopped" not in jobs.action(pg, reg, owner, job, {**stop, "action_key": "again"})
    result = jobs.inspect(pg, reg, owner, job)
    assert result["state"] == "partial"
    assert [(s["step"], s["state"]) for s in result["steps"]] == [("a", "completed")]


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


def test_twelve_long_whole_records_pass_the_size_check_before_the_cut():
    """The check before planning must not refuse what fit cuts later: 12 records of 4000 Cyrillic characters."""
    from uuid import uuid4

    crystal = str(uuid4())
    sources = [{"atom": str(uuid4()), "crystal": crystal, "revision": str(uuid4()), "number": 1, "field": "body",
                "language": "ru", "start": 0, "end": 4000, "quote": "ж" * 4000} for _ in range(12)]
    context = {"scope": {"crystals": [crystal], "atoms": [s["atom"] for s in sources]}, "message": "?",
               "sources": sources}
    assert jobs.normalized(context)["scope"]["atoms"] == sorted(s["atom"] for s in sources)
