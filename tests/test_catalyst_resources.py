from concurrent.futures import ThreadPoolExecutor

import pytest
from psycopg.types.json import Jsonb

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


@pytest.mark.parametrize(("bounds", "state"), [
    ({}, "waiting_budget"), ({"cost": 2}, "running"), ({"cost": 2, "tokens": 799}, "waiting_budget")])
def test_the_money_alone_holds_a_key_until_another_number_is_set(pg, bounds, state):
    """The page of the keys asks only for the money of a day."""
    db.prepare(pg)
    owner = "base/person:ann"
    reg = registry(dispatch.Connection("account", "codex-api", "gpt-5.4", cost=2, tokens=800, calls=1))
    resources.configure(pg, owner, reg, bounds)
    job = jobs.create(pg, reg, owner, {**BODY, "intent": "measure"})["id"]
    jobs.claim(pg, reg, owner, job, lambda: True)
    assert jobs.inspect(pg, reg, owner, job)["state"] == state


def test_the_update_drops_the_numbers_no_page_asks_for_and_turns_the_second_look_on(pg, migrations_before):
    owner = "base/person:ann"
    key = {"id": "account", "client": "claude-api", "model": "claude-sonnet-5-5", "effort": "low"}
    with migrations_before("0106_catalyst_numbers.sql"):
        db.prepare(pg)
        pg.execute("INSERT INTO catalyst_settings (owner, policy) VALUES (%s, %s)", (owner, Jsonb(
            {"cost": 500, "runs": 3, "parallel": 1, "tokens": 9, "calls": 2, "chat_reserve": 5, "mode": "economy",
             "roles": dict.fromkeys(("catalyst", "linker", "reviewer", "verifier", "analyst"), key)})))
        pg.execute("INSERT INTO catalyst_team (owner) VALUES (%s)", (owner,))
        for role in ("reviewer", "verifier", "analyst"):
            pg.execute("INSERT INTO catalyst_role_state (owner, role_id, archived) VALUES (%s, %s, true)",
                       (owner, role))
    db.prepare(pg)
    # the money and the mode were chosen by hand and stay, and so does a model that its helper still shows
    assert resources.settings(pg, owner) == resources.DEFAULTS | {
        "cost": 500, "mode": "economy", "roles": {"analyst": key}}
    # so does a helper switched off by hand; the two without a switch of their own work
    assert pg.execute("SELECT role_id FROM catalyst_role_state WHERE archived").fetchall() == [("analyst",)]
