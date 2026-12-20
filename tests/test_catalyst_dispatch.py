from concurrent.futures import ThreadPoolExecutor

import pytest

from amemo import db
from amemo.agents import accounts
from amemo.catalyst import dispatch, jobs
from test_catalyst_jobs import BODY


def test_attempt_credentials_are_isolated(pg, dsn, monkeypatch):
    db.prepare(pg)
    a = accounts.add(pg, "openai", "A", "test-account-A")
    b = accounts.add(pg, "openai", "B", "test-account-B")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "not-for-these-attempts")

    def get(account):
        with db.connect(dsn) as c:
            return accounts.for_attempt(c, provider="openai", account=account)

    with ThreadPoolExecutor(2) as ex:
        assert list(ex.map(get, (a, b))) == [{"OPENAI_API_KEY": "test-account-A"}, {"OPENAI_API_KEY": "test-account-B"}]
    assert accounts.effective(pg, {})["OPENAI_API_KEY"] == "test-account-B"
    with pytest.raises(accounts.AccountError):
        accounts.for_attempt(pg, provider="claude", account=a)


def test_capability_is_revoked_after_completion(pg, dsn):
    db.prepare(pg)
    saved = []
    reg = dispatch.default_registry()

    def handle(envelope):
        saved.append(envelope.call)
        with pytest.raises(jobs.Refused, match="forbidden"):
            envelope.call("publish", {})
        return dispatch.Outcome(envelope.call("usage", {}))

    reg.register_step("read_usage", dispatch.StepType("catalyst", "Read measured usage.", frozenset({"usage"}), handle))
    reg.register_intent("report", lambda s: [dispatch.Step("report", "read_usage")])
    job = jobs.create(pg, reg, "base/person:ann", {**BODY, "intent": "report"})["id"]
    ticket = jobs.claim(pg, reg, "base/person:ann", job, lambda: True)
    jobs.execute(lambda: db.connect(dsn), reg, ticket, lambda: True)
    assert jobs.inspect(pg, reg, "base/person:ann", job)["state"] == "completed"
    with pytest.raises(jobs.Refused, match="attempt_expired"):
        saved[0]("usage", {})
    with pytest.raises(ValueError):
        reg.register_step("writer", dispatch.StepType("researcher", "Publish.", frozenset({"publish"}), handle))


def test_registered_text_adapter_attests_and_bills_once(pg, dsn):
    from amemo.catalyst import resources
    from amemo.maintenance.attest import ModelEvidence

    db.prepare(pg)
    owner = "base/person:ann"
    account = accounts.add(pg, "openai", "fixture", "test-credential")
    spec = dispatch.Connection(account, "codex-api", "gpt-5.4", None, 2, 1024, 1)
    reg = dispatch.default_registry()
    seen = []

    def transport(choice, keys, instruction, inputs, parents, attempt):
        seen.append((keys, instruction, inputs, parents))
        return "bounded", ModelEvidence(choice.client, choice.model, choice.model, "observed", "digest",
                                        str(attempt), (choice.model,)), 41

    def text(envelope):
        answer = envelope.generate()
        with pytest.raises(jobs.Refused, match="already_dispatched"):
            envelope.generate()
        return dispatch.Outcome({"answer": answer})

    reg.complete = transport
    reg.register_step("analyze", dispatch.StepType("analyst", "Analyze.", frozenset(), text, (spec,)))
    reg.register_intent("analyze", lambda s: [dispatch.Step("result", "analyze")])
    resources.configure(pg, owner, reg, {"cost": 2, "tokens": 1024, "calls": 1})
    job = jobs.create(pg, reg, owner, {**BODY, "intent": "analyze"})["id"]
    ticket = jobs.claim(pg, reg, owner, job, lambda: True)
    jobs.execute(lambda: db.connect(dsn), reg, ticket, lambda: True)
    assert seen == [({"OPENAI_API_KEY": "test-credential"}, "Analyze.", {}, {})]
    assert jobs.inspect(pg, reg, owner, job)["steps"][0]["result"] == {"answer": "bounded"}
    assert pg.execute("SELECT requested_model,observed_model,cost,tokens,calls FROM catalyst_usage "
                      "WHERE billing_event='settled'").fetchall() == [("gpt-5.4", "gpt-5.4", None, 41, 1)]
