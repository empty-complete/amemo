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


def test_no_per_step_question_for_a_later_connection_without_payment(pg):
    """The first connection has no known price under the budget; the next one in the owner's order needs no
    payment per use and runs at once. The old one-step question is gone; only a paid key is ever asked about."""
    db.prepare(pg)
    reg = registry(dispatch.Connection(id="first", cost=None, tokens=0, calls=0), dispatch.Connection(id="second", cost=2, tokens=0, calls=0))
    resources.configure(pg, "base/person:ann", reg, {"cost": 2})
    job = jobs.create(pg, reg, "base/person:ann", {**BODY, "intent": "measure"})["id"]
    ticket = jobs.claim(pg, reg, "base/person:ann", job, lambda: True)
    assert ticket["connection"].id == "second"
    assert jobs.inspect(pg, reg, "base/person:ann", job)["proposal"] is None
