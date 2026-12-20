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


@pytest.mark.parametrize("paid", [False, True])
def test_restart_fences_out_prior_worker_and_uncertain_submission(pg, paid):
    db.prepare(pg)
    choice = dispatch.Connection("account", "codex-api", "gpt-5.4", cost=1, tokens=1, calls=1) if paid else dispatch.Connection(cost=0, tokens=0, calls=0)
    reg = registry(choice)
    resources.configure(pg, "base/person:ann", reg, {"cost": 2, "tokens": 1, "calls": 1})
    job = jobs.create(pg, reg, "base/person:ann", {**BODY, "intent": "measure"})["id"]
    old = jobs.claim(pg, reg, "base/person:ann", job, lambda: True)
    assert jobs.claim(pg, reg, "base/person:ann", job, lambda: True) is None
    pg.execute("UPDATE catalyst_step SET lease_until=now() WHERE attempt_id=%s", (old["attempt"],))
    recovery.expired(pg, reg, "base/person:ann", lambda: True)
    assert jobs.inspect(pg, reg, "base/person:ann", job)["state"] == ("waiting_user" if paid else "queued")
    with pg.transaction(), pytest.raises(jobs.Refused, match="attempt_expired"):
        jobs.fenced(pg, reg, old, lambda: True)
    assert bool(jobs.claim(pg, reg, "base/person:ann", job, lambda: True)) is (not paid)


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
