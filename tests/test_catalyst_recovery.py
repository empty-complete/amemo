import pytest

from amemo import db
from amemo.catalyst import dispatch, jobs, recovery, resources
from test_catalyst_jobs import BODY
from test_catalyst_resources import registry


def test_restart_is_not_approval():
    assert recovery.resume("waiting_user", True, True, False) == "waiting_user"
    assert recovery.resume("interrupted", True, False, False) == "paused"
    assert recovery.resume("interrupted", True, True, True) == "waiting_user"
    assert recovery.resume("interrupted", True, True, False) == "queued"


@pytest.mark.parametrize(("paid", "sent"), [(False, False), (True, False), (True, True)])
def test_restart_fences_out_prior_worker_and_uncertain_submission(pg, paid, sent):
    db.prepare(pg)
    choice = dispatch.Connection("account", "codex-api", "gpt-5.4", cost=1, tokens=1, calls=1) if paid else dispatch.Connection(cost=0, tokens=0, calls=0)
    reg = registry(choice)
    resources.configure(pg, "base/person:ann", reg, {"cost": 2, "tokens": 1, "calls": 1})
    job = jobs.create(pg, reg, "base/person:ann", {**BODY, "intent": "measure"})["id"]
    if paid:
        pg.execute("UPDATE catalyst_job SET switch='paid',consent=jsonb_build_object("
                   "'keys',jsonb_build_array(jsonb_build_array('account','codex-api')),'cost',1,'left',1,"
                   "'since',clock_timestamp()) WHERE id=%s", (job,))
    old = jobs.claim(pg, reg, "base/person:ann", job, lambda: True)
    if paid:
        row = jobs._row(pg, "base/person:ann", job)
        assert jobs._balance(pg, row)["consent"]["left"] == 0
    assert jobs.claim(pg, reg, "base/person:ann", job, lambda: True) is None
    pg.execute("UPDATE catalyst_step SET lease_until=now(),uncertain=%s,dispatched=%s WHERE attempt_id=%s",
               (sent, sent, old["attempt"]))
    recovery.expired(pg, reg, "base/person:ann", lambda: True)
    assert jobs.inspect(pg, reg, "base/person:ann", job)["state"] == ("waiting_user" if sent else "queued")
    with pg.transaction(), pytest.raises(jobs.Refused, match="attempt_expired"):
        jobs.fenced(pg, reg, old, lambda: True)
    if paid and not sent:
        assert jobs._balance(pg, row)["consent"]["left"] == 1
    assert bool(jobs.claim(pg, reg, "base/person:ann", job, lambda: True)) is (not sent)


def test_last_attempt_and_a_broken_job_do_not_block_the_next_job(pg, dsn, monkeypatch):
    db.prepare(pg)
    owner = "base/person:ann"
    reg = registry(dispatch.Connection(cost=0, tokens=0, calls=0))

    def make(key):
        request = {**BODY, "client_key": key, "thread": key, "intent": "measure"}
        return jobs.create(pg, reg, owner, request)["id"]

    full = make("full")
    ticket = jobs.claim(pg, reg, owner, full, lambda: True)
    pg.execute("UPDATE catalyst_step SET attempt=1000,status='failed',reason='provider_limit' WHERE attempt_id=%s",
               (ticket["attempt"],))
    broken, ready = make("broken"), make("ready")
    claim = jobs.claim
    seen = []

    def one(conn, registry, owner, job, live):
        seen.append(str(job))
        if str(job) == broken:
            raise RuntimeError("bad job")
        return claim(conn, registry, owner, job, live)

    monkeypatch.setattr(jobs, "claim", one)
    assert recovery.tick(lambda: db.connect(dsn), reg, owner, lambda: True)
    assert seen == [full, broken, ready]
    assert jobs.inspect(pg, reg, owner, full)["state"] == "failed"
    assert jobs.inspect(pg, reg, owner, ready)["state"] == "completed"


def test_broken_windows_registration_with_managed_cache_is_kept(tmp_path, monkeypatch):
    from subprocess import CompletedProcess
    from amemo.maintenance import schedule

    env = {"LOCALAPPDATA": str(tmp_path)}
    plan = schedule.plan(env, amemo=["amemo"], windows=True)
    file = plan.changes[0].path
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(plan.changes[0].after, encoding="utf-16")
    remove = schedule.plan(env, amemo=["amemo"], windows=True, remove=True)
    monkeypatch.setattr(schedule, "registration_absent", lambda *args: False)
    recorded = schedule.task_xml(["foreign.exe"]).encode("utf-16")
    monkeypatch.setattr(schedule.subprocess, "run", lambda *a, **k: CompletedProcess([], 0, stdout=recorded))
    with pytest.raises(schedule.ScheduleError):
        schedule.verify_retirement(remove, env)
    assert file.exists()


def test_replays_verified_response_without_second_paid_request(pg, dsn):
    from amemo.agents import accounts
    from amemo.maintenance.attest import ModelEvidence

    db.prepare(pg)
    owner = "base/person:ann"
    account = accounts.add(pg, "openai", "stub", "fixture-key")
    choice = dispatch.Connection(account, "codex-api", "gpt-5.4", cost=2, tokens=800, calls=1)
    reg = dispatch.default_registry()
    sent = []
    invocations = []

    class ProcessStopped(BaseException):
        pass

    def transport(choice, keys, instruction, inputs, parents, attempt):
        sent.append(attempt)
        return "saved reply", ModelEvidence(choice.client, choice.model, choice.model, "observed", "digest",
                                            str(attempt), (choice.model,)), 54

    def handle(envelope):
        value = envelope.generate()
        invocations.append(value)
        if len(invocations) == 1:
            raise ProcessStopped()
        return dispatch.Outcome({"text": value})

    reg.complete = transport
    reg.register_step("analyze", dispatch.StepType("analyst", "Read.", frozenset(), handle, (choice,)))
    reg.register_intent("analyze", lambda s: [dispatch.Step("single", "analyze")])
    resources.configure(pg, owner, reg, {"cost": 2, "calls": 1, "tokens": 800})
    job = jobs.create(pg, reg, owner, {**BODY, "intent": "analyze"})["id"]
    connect = lambda: db.connect(dsn)
    with pytest.raises(ProcessStopped):
        recovery.tick(connect, reg, owner, lambda: True)
    pg.execute("UPDATE catalyst_step SET lease_until=now() WHERE job=%s", (job,))
    assert recovery.tick(connect, reg, owner, lambda: True)
    assert len(sent) == 1 and invocations == ["saved reply", "saved reply"]
    history = jobs.inspect(pg, reg, owner, job)
    assert history["state"] == "completed" and history["steps"][1]["result"] == {"text": "saved reply"}
    assert pg.execute("SELECT sum(calls),sum(tokens) FROM catalyst_usage WHERE billing_event='settled'").fetchone() == (1, 54)


def test_desktop_pipe_publishes_a_bounded_lease_for_child_processes(pg, dsn, monkeypatch):
    from time import monotonic
    from types import SimpleNamespace

    db.prepare(pg)
    owner = "base/person:ann"
    app = SimpleNamespace(state=SimpleNamespace(
        catalyst_owner=owner, pool=SimpleNamespace(connection=lambda: db.connect(dsn), closed=False)))
    monkeypatch.setattr(recovery, "_external", (recovery.SESSION, 0))
    monkeypatch.setattr(recovery, "_deadline", monotonic() + 6)
    recovery.observe(app)
    assert recovery.live()
    flags = ["desktop_session", recovery.SESSION]
    with monkeypatch.context() as child:
        child.setattr(recovery, "SESSION", "independent-worker")
        child.setattr(recovery, "_deadline", 0)
        assert recovery.credential_live(pg, flags)
    assert pg.execute("SELECT expires_at <= clock_timestamp()+interval '6 seconds' FROM catalyst_app_lease "
                      "WHERE owner=%s", (owner,)).fetchone() == (True,)
    recovery.close_session(app)
    assert not recovery.live() and not recovery.credential_live(pg, flags)


def test_existing_service_cannot_reuse_a_revoked_desktop_lease(pg, dsn, monkeypatch):
    from time import monotonic
    from amemo.ids import uuid7

    db.prepare(pg)
    owner = "base/person:ann"
    first, second = str(uuid7()), str(uuid7())
    assert recovery.renew(pg, owner, first)
    assert not recovery.renew(pg, owner, second)
    monkeypatch.setattr(recovery, "_external", (first, monotonic() + 8))
    assert recovery.live() and recovery.credential_live(pg, ["desktop_session", first])
    reg = dispatch.default_registry()
    job = jobs.create(pg, reg, owner, BODY)["id"]
    ticket = jobs.claim(pg, reg, owner, job, recovery.live)
    assert ticket["session_id"] == first
    recovery.release(pg, owner, first)
    assert not recovery.credential_live(pg, ["desktop_session", first])
    assert jobs.claim(pg, reg, owner, job, recovery.live) is None
    with pg.transaction(), pytest.raises(jobs.Refused, match="attempt_expired"):
        jobs.fenced(pg, reg, ticket, recovery.live)
    assert recovery.renew(pg, owner, second)
    recovery.release(pg, owner, first)
    assert recovery.valid(pg, second) and not recovery.valid(pg, first)


def test_changed_input_plans_again_instead_of_pausing(pg, dsn):
    db.prepare(pg)
    owner = "base/person:ann"
    seen = {"text": "first"}
    reg = registry(dispatch.Connection(cost=0, tokens=0, calls=0))
    reg.register_intent(
        "reread",
        lambda s: [dispatch.Step("read", "measure"), dispatch.Step("sum", "measure", ("read",))],
        resolve=lambda conn, o, ctx: {"scope": ctx["scope"], "revision": "reread/1", "inputs": dict(seen),
                                      "tools": []},
    )
    resources.configure(pg, owner, reg, {"cost": 10})
    job = jobs.create(pg, reg, owner, {**BODY, "intent": "reread"})["id"]
    connect = lambda: db.connect(dsn)
    jobs.execute(connect, reg, jobs.claim(pg, reg, owner, job, lambda: True), lambda: True)
    seen["text"] = "edited"
    # the next claim builds a new plan from the edited input and starts again from its first step
    ticket = jobs.claim(pg, reg, owner, job, lambda: True)
    assert ticket["spec"]["key"] == "read" and ticket["row"]["snapshot"]["inputs"] == {"text": "edited"}
    assert pg.execute("SELECT state FROM catalyst_job WHERE id=%s", (job,)).fetchone() == ("running",)
    jobs.execute(connect, reg, ticket, lambda: True)
    jobs.execute(connect, reg, jobs.claim(pg, reg, owner, job, lambda: True), lambda: True)
    history = jobs.inspect(pg, reg, owner, job)
    assert history["state"] == "completed" and [s["step"] for s in history["steps"]] == ["read", "sum"]
    # the earlier plan keeps its attempt and charge under a renamed key
    renamed = pg.execute("SELECT step FROM catalyst_step WHERE job=%s AND step LIKE '%%~%%'", (job,)).fetchall()
    assert [step.split("~")[0] for (step,) in renamed] == ["read"]

    # an input that keeps changing pauses the job for the owner, as before
    other = jobs.create(pg, reg, owner, {**BODY, "client_key": "other", "thread": "t2", "intent": "reread"})["id"]
    pg.execute("UPDATE catalyst_job SET replans=%s WHERE id=%s", (jobs.MAX_REPLANS, other))
    seen["text"] = "edited again"
    assert jobs.claim(pg, reg, owner, other, lambda: True) is None
    assert pg.execute("SELECT state,held FROM catalyst_job WHERE id=%s", (other,)).fetchone() == (
        "paused", "replan_limit")
    # a refused try of a held job moves only its next time, not its version
    pg.execute("UPDATE catalyst_job SET retry_at=now() WHERE id=%s", (other,))
    (version,) = pg.execute("SELECT version FROM catalyst_job WHERE id=%s", (other,)).fetchone()
    assert jobs.claim(pg, reg, owner, other, lambda: True) is None
    assert pg.execute("SELECT state,version,retry_at>now() FROM catalyst_job WHERE id=%s", (other,)).fetchone() == (
        "paused", version, True)
    with pg.transaction(force_rollback=True):
        jobs.action(pg, reg, owner, other, {"action_key": "again", "action": "resume", "expected_version": version})
        assert pg.execute("SELECT state,held,replans FROM catalyst_job WHERE id=%s", (other,)).fetchone() == (
            "queued", None, 0)
        assert jobs.claim(pg, reg, owner, other, lambda: True)["row"]["snapshot"]["inputs"] == seen
    # A service hold still ends at its deadline.
    pg.execute("UPDATE catalyst_job SET deadline=now()-interval '1 day',retry_at=now() WHERE id=%s", (other,))
    assert jobs.claim(pg, reg, owner, other, lambda: True) is None
    assert pg.execute("SELECT state,ended FROM catalyst_job WHERE id=%s", (other,)).fetchone() == (
        "failed", "job_deadline")


def test_moving_a_connection_does_not_fence_a_running_step(pg):
    db.prepare(pg)
    owner = "base/person:ann"
    reg = registry(dispatch.Connection(cost=0, tokens=0, calls=0))
    resources.configure(pg, owner, reg, {"cost": 10})
    (before,) = pg.execute("SELECT revision FROM catalyst_settings WHERE owner=%s", (owner,)).fetchone()
    order = list(reversed(resources.PRIORITY))
    assert resources.configure(pg, owner, reg, {"order": order})["order"] == order
    # the next step reads the new order and limits; a step already running keeps its fence
    assert pg.execute("SELECT revision FROM catalyst_settings WHERE owner=%s", (owner,)).fetchone() == (before,)
    resources.configure(pg, owner, reg, {"cost": 20, "tokens": 5000, "calls": 4, "parallel": 1})
    assert pg.execute("SELECT revision FROM catalyst_settings WHERE owner=%s", (owner,)).fetchone() == (before,)
    resources.configure(pg, owner, reg, {"mode": "economy" if resources.settings(pg, owner)["mode"] != "economy"
                                         else "balanced"})
    assert pg.execute("SELECT revision FROM catalyst_settings WHERE owner=%s", (owner,)).fetchone() != (before,)


def test_a_close_before_the_call_is_sent_leaves_the_job_queued(pg, dsn):
    db.prepare(pg)
    owner = "base/person:ann"
    reg = registry(dispatch.Connection(cost=0, tokens=0, calls=0))
    resources.configure(pg, owner, reg, {"cost": 2, "tokens": 1, "calls": 1})
    job = jobs.create(pg, reg, owner, {**BODY, "intent": "measure"})["id"]
    ticket = jobs.claim(pg, reg, owner, job, lambda: True)
    # the app closes before the step sends anything: the step is interrupted, the job is not ended
    jobs.execute(lambda: db.connect(dsn), reg, ticket, lambda: False)
    assert jobs.inspect(pg, reg, owner, job)["state"] == "queued"
    assert pg.execute("SELECT status,reason FROM catalyst_step WHERE attempt_id=%s",
                      (ticket["attempt"],)).fetchone() == ("interrupted", "attempt_expired")
    assert recovery.tick(lambda: db.connect(dsn), reg, owner, lambda: True)
    assert jobs.inspect(pg, reg, owner, job)["state"] == "completed"
