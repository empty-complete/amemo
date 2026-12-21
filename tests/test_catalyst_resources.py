from concurrent.futures import ThreadPoolExecutor

import pytest

from amemo import db
from amemo.catalyst import dispatch, jobs, resources
from test_catalyst_jobs import BODY


def registry(*choices):
    reg = dispatch.default_registry()
    reg.register_step("measure", dispatch.StepType("analyst", "Measure.", frozenset(),
                                                   lambda e: dispatch.Outcome({}), choices))
    reg.register_intent("measure", lambda s: [dispatch.Step("first", "measure")])
    return reg


def test_unknown_cost_or_switch_never_spends_a_hard_budget():
    assert resources.admit(9, 2, 8, False) == "waiting_budget"
    assert resources.admit(9, 2, None, False) == "waiting_budget"
    assert resources.admit(9, 2, 7, True) == "waiting_user"
    assert resources.admit(9, 2, 7, False) == "ready"


def test_competing_reservations_and_billing_receipts(pg, dsn):
    db.prepare(pg)
    choice = dispatch.Connection(cost=7, tokens=0, calls=0)
    reg = registry(choice)
    resources.configure(pg, "base/person:ann", reg, {"cost": 7})
    ids = [jobs.create(pg, reg, "base/person:ann", {**BODY, "client_key": t, "thread": t, "intent": "measure"})["id"]
           for t in ("a", "b")]

    def claim(job):
        with db.connect(dsn) as c:
            return jobs.claim(c, reg, "base/person:ann", job, lambda: True)

    with ThreadPoolExecutor(2) as ex:
        tickets = [t for t in ex.map(claim, ids) if t]
    assert len(tickets) == 1
    attempt = tickets[0]["attempt"]
    for _ in range(2):
        resources.record(pg, attempt, "settled", choice, (7, 0, 0))
    assert pg.execute("SELECT sum(cost) FROM catalyst_usage WHERE billing_event='settled'").fetchone()[0] == 7
    with pytest.raises(jobs.Refused, match="billing_conflict"):
        resources.record(pg, attempt, "settled", choice, (6, 0, 0))


def test_offer_bound_to_price_expiry_step_and_version(pg):
    db.prepare(pg)
    reg = registry(dispatch.Connection(id="first", cost=None, tokens=0, calls=0), dispatch.Connection(id="second", cost=2, tokens=0, calls=0))
    resources.configure(pg, "base/person:ann", reg, {"cost": 2})
    job = jobs.create(pg, reg, "base/person:ann", {**BODY, "intent": "measure"})["id"]
    assert jobs.claim(pg, reg, "base/person:ann", job, lambda: True) is None
    status = jobs.inspect(pg, reg, "base/person:ann", job)
    assert status["state"] == "waiting_user" and status["proposal"]["connection"]["cost"] == 2
    accept = dict(action_key="decide", expected_version=status["version"], action="confirm")
    with pytest.raises(jobs.Refused, match="proposal_expired"):
        jobs.action(pg, reg, "base/person:ann", job, {**accept, "proposal_id": "wrong"})
    pg.execute("UPDATE catalyst_job SET proposal=jsonb_set(proposal,'{expires}','0') WHERE id=%s", (job,))
    with pytest.raises(jobs.Refused, match="proposal_expired"):
        jobs.action(pg, reg, "base/person:ann", job, {**accept, "proposal_id": status["proposal"]["id"]})
    assert not pg.execute("SELECT FROM catalyst_usage").fetchall()


def test_approved_switch_rechecks_budget_and_wait_does_not_switch(pg):
    db.prepare(pg)
    choices = (dispatch.Connection(id="preferred", tokens=9, cost=0, calls=0), dispatch.Connection(id="alternate", tokens=3, cost=0, calls=0))
    reg = registry(*choices)
    owner = "base/person:ann"
    resources.configure(pg, owner, reg, {"tokens": 7, "chat_reserve": 4})

    def offer(key):
        job = jobs.create(pg, reg, owner, {**BODY, "thread": key, "client_key": key, "intent": "measure"})["id"]
        assert jobs.claim(pg, reg, owner, job, lambda: True) is None
        row = jobs.inspect(pg, reg, owner, job)
        return job, dict(action_key=key, expected_version=row["version"], proposal_id=row["proposal"]["id"])

    job, decision = offer("wait")
    jobs.action(pg, reg, owner, job, {**decision, "action": "wait"})
    pg.execute("UPDATE catalyst_job SET retry_at=now() WHERE id=%s", (job,))
    assert jobs.claim(pg, reg, owner, job, lambda: True) is None
    assert jobs.inspect(pg, reg, owner, job)["state"] == "waiting_budget"
    job, decision = offer("confirm")
    jobs.action(pg, reg, owner, job, {**decision, "action": "confirm"})
    resources.configure(pg, owner, reg, {"tokens": 5})
    assert jobs.claim(pg, reg, owner, job, lambda: True) is None
    assert jobs.inspect(pg, reg, owner, job)["state"] == "waiting_budget"
