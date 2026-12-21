"""Team jobs run on any one connection: the owner's Claude Code or Codex, a Claude API key or an OpenAI API key.

Nothing here calls a provider: the transport and the client process are fakes.
"""
import json
from pathlib import Path

import pytest

from amemo import crystals, records
from amemo.agents import accounts
from amemo.catalyst import adapters, jobs, recovery, resources, tariffs
from amemo.catalyst.dispatch import Connection, Refused
from amemo.maintenance import executors
from amemo.maintenance.attest import ModelEvidence
from amemo.maintenance.executors import Result

URL = "/api/v1/catalyst/dialogue"
CLAUDE_RESULT = json.loads((Path(__file__).parent / "fixtures/linking/claude_print_result.json").read_text())


def finding(claim, cites):
    return {"claim": claim, "kind": "comparison", "status": "needs_context", "alternative": "Different dates",
            "limitations": "Two excerpts", "action": "compare_revisions", "evidence": cites}


def atom(pg, title, text):
    return records.commit(pg, [records.Item("atom", {"kind": "note", "label": {"en": title},
                          "summary_plain": {"en": title}, "body": {"en": text}, "basis": "assumed"})],
                          agent="person:ann").revisions[0]


@pytest.fixture
def compare(serve, pg):
    client = serve()
    client.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    first, second = atom(pg, "Morning", "same same"), atom(pg, "Evening", "other text")
    ids = [str(first.record_id), str(second.record_id)]
    a, b = client.post(URL + "/context", json={"atoms": ids, "language": "en"}).json()["sources"]
    context = {"scope": {"atoms": ids, "crystals": [str(crystals.main_id(pg))]},
               "message": "Compare the two positions.", "sources": [a, b]}
    calls = []

    def transport(choice, keys, instruction, inputs, parents, attempt):
        calls.append((choice.client, choice.model, keys))
        role = "reviewer" if parents else "dialectician"
        text = json.dumps({"findings": [finding("Analysis", [a, b])]})
        observed = choice.client in ("claude-api", "claude-code")
        return text, ModelEvidence(choice.client, choice.model, choice.model if observed else None,
                                   "observed" if observed else "unknown", role + str(attempt), str(attempt),
                                   (choice.model,) if observed else ()), None

    client.app.state.catalyst_registry.complete = transport
    body = {"thread": None, "client_key": "connections", "intent": "compare", "context": context}
    return client, body, calls


def run(client, rounds=2):
    state = client.app.state
    for _ in range(rounds):
        recovery.tick(state.pool.connection, state.catalyst_registry, state.catalyst_owner, lambda: True)


def signin(monkeypatch):
    """The keeper's Claude Code is installed and signed in (the default keeper model)."""
    monkeypatch.setattr(executors, "available", lambda client, env=None: None if client == "claude-code"
                        else "executor_missing")


def test_without_any_connection_the_refusal_says_what_to_connect(compare, monkeypatch):
    client, body, _ = compare
    monkeypatch.setattr(executors, "available", lambda client, env=None: "executor_missing")
    denied = client.post(URL, json=body)
    assert denied.status_code == 409 and denied.json()["code"] == "connection_required"


def test_claude_api_key_alone_runs_a_question_with_context(compare, pg, monkeypatch):
    client, body, calls = compare
    monkeypatch.setattr(executors, "available", lambda client, env=None: "executor_missing")
    accounts.add(pg, "claude", "Work key", "fake-claude-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 4}).raise_for_status()
    assert [c.model for c in tariffs.candidates(pg)] == list(tariffs.CLAUDE)
    job = client.post(URL, json=body)
    assert job.status_code == 200, job.text
    run(client)
    assert [(c, m) for c, m, _ in calls] == [("claude-api", "claude-sonnet-5-5"), ("claude-api", "claude-opus-5-5")]
    assert all(keys == {"ANTHROPIC_API_KEY": "fake-claude-key"} for _, _, keys in calls)
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_an_active_key_wins_over_the_installed_client_of_the_same_provider(compare, pg, monkeypatch):
    """The keeper runs Claude Code on a Claude API key: `claude` is on PATH but has no login of its own, so the
    job runs on the key and never tries a sign-in turn."""
    client, body, calls = compare
    signin(monkeypatch)
    accounts.add(pg, "claude", "Work key", "fake-claude-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 4}).raise_for_status()
    assert {c.client for c in tariffs.candidates(pg)} == {"claude-api"}
    client.post(URL, json=body).raise_for_status()
    run(client)
    assert calls and {c for c, _, _ in calls} == {"claude-api"}
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_own_claude_code_runs_without_any_key_and_counts_runs(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    choice, = tariffs.candidates(pg)
    assert (choice.id, choice.client, choice.model, choice.cost, choice.tokens, choice.calls) == (
        "signin", "claude-code", "claude-opus-5-5", 0, 0, 1)
    # money limits stay at 0: a subscription needs none of them
    job = client.post(URL, json=body)
    assert job.status_code == 200, job.text
    run(client)
    assert calls == [("claude-code", "claude-opus-5-5", {}), ("claude-code", "claude-opus-5-5", {})]
    state, = pg.execute("SELECT state FROM catalyst_job").fetchone()
    assert state in ("completed", "partial")
    reviewer, = pg.execute("SELECT result FROM catalyst_step WHERE step='reviewer'").fetchone()
    assert reviewer["independent"] is False
    usage = {u["role"]: u for u in client.get("/api/v1/catalyst/settings").json()["usage"]}
    assert usage["reviewer"]["cost"] == 0 and usage["reviewer"]["calls"] == 1


def limited(client, calls, reason="provider_limit"):
    """Claude Code answers with a refusal (its limit, a time-out or no login); other connections answer."""
    registry = client.app.state.catalyst_registry
    answer = registry.complete
    state = {"limited": True}

    def transport(choice, keys, instruction, inputs, parents, attempt):
        if choice.client == "claude-code" and state["limited"]:
            calls.append((choice.client, choice.model, keys))
            refused = Refused(reason)
            refused.runs = 0
            raise refused
        return answer(choice, keys, instruction, inputs, parents, attempt)

    registry.complete = transport
    return state


def the_job(client, pg):
    state = client.app.state
    job, = pg.execute("SELECT id FROM catalyst_job").fetchone()
    return job, jobs.inspect(pg, state.catalyst_registry, state.catalyst_owner, job)


def answer_offer(client, pg, action):
    state = client.app.state
    job, row = the_job(client, pg)
    return jobs.action(pg, state.catalyst_registry, state.catalyst_owner, job,
                       {"action_key": action, "expected_version": row["version"], "action": action,
                        "proposal_id": row["proposal"]["id"]})


def test_a_subscription_limit_offers_the_key_once_and_the_answer_covers_the_job(compare, pg, monkeypatch):
    """Claude Code reaches its limit: the turn settles at no cost and amemo asks once whether to continue on the
    paid OpenAI key; «continue» runs every remaining step on the key without asking again or retrying Claude."""
    client, body, calls = compare
    signin(monkeypatch)
    accounts.add(pg, "openai", "Work key", "fake-openai-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 10}).raise_for_status()
    limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_user" and row["proposal"]["switch"] == "provider_limit"
    assert [c for c, _, _ in calls] == ["claude-code"]
    refused = pg.execute("SELECT s.status, s.reason, b.cost, b.calls FROM catalyst_step s "
                         "JOIN catalyst_usage b ON b.attempt_id=s.attempt_id AND b.billing_event='settled' "
                         "WHERE s.step='dialectician'").fetchall()
    assert refused == [("failed", "provider_limit", 0, 0)]
    answer_offer(client, pg, "confirm")
    run(client, rounds=4)
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api", "codex-api"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_the_next_connection_is_not_told_to_resume_a_run_it_never_saw(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    accounts.add(pg, "openai", "Work key", "fake-openai-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 10}).raise_for_status()
    limited(client, calls)
    registry = client.app.state.catalyst_registry
    answer, prompts = registry.complete, []

    def recording(choice, keys, instruction, inputs, parents, attempt):
        prompts.append((choice.client, instruction))
        return answer(choice, keys, instruction, inputs, parents, attempt)

    registry.complete = recording
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    answer_offer(client, pg, "confirm")
    run(client, rounds=4)
    paid = [text for c, text in prompts if c == "codex-api"]
    assert paid and not any(text.startswith(jobs.RESUME) for text in paid)


def test_waiting_for_the_subscription_really_waits_and_tries_it_again(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    accounts.add(pg, "openai", "Work key", "fake-openai-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 10}).raise_for_status()
    limit = limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    answer_offer(client, pg, "wait")
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_budget"
    run(client, rounds=2)
    assert [c for c, _, _ in calls] == ["claude-code"]            # nothing before the retry time
    limit["limited"] = False                                       # the limit has reset
    pg.execute("UPDATE catalyst_job SET retry_at=now()")
    run(client, rounds=4)
    assert [c for c, _, _ in calls] == ["claude-code", "claude-code", "claude-code"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_a_refusal_with_nothing_else_that_can_run_stops_the_job_at_once(compare, pg, monkeypatch):
    """The only other connection is an OpenAI key with no budget: the job ends with the real reason at once and
    can be asked again, instead of waiting for budget for a day."""
    client, body, calls = compare
    signin(monkeypatch)
    accounts.add(pg, "openai", "Work key", "fake-openai-key")
    limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    state, = pg.execute("SELECT state FROM catalyst_job").fetchone()
    assert state == "failed"
    assert pg.execute("SELECT reason FROM catalyst_step WHERE step='dialectician'").fetchone()[0] == "provider_limit"
    assert calls == [("claude-code", "claude-opus-5-5", {})]


def test_a_client_without_a_login_is_tried_once_per_job(compare, pg, monkeypatch):
    """Claude Code has no login: it is remembered for the whole job, not tried again on the reviewer step."""
    client, body, calls = compare
    signin(monkeypatch)
    accounts.add(pg, "openai", "Work key", "fake-openai-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 10}).raise_for_status()
    limited(client, calls, "provider_refused")
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    assert the_job(client, pg)[1]["proposal"]["switch"] == "provider_refused"
    answer_offer(client, pg, "confirm")
    run(client, rounds=4)
    assert [c for c, _, _ in calls].count("claude-code") == 1
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_a_sign_in_turn_cut_off_by_a_restart_is_settled_and_repeated(compare, pg, monkeypatch):
    """The service stopped while Claude Code was answering: the outcome is free and known, so the step is settled
    at no cost and repeated instead of waiting for the owner as an unconfirmed dispatch."""
    client, body, calls = compare
    signin(monkeypatch)
    client.post(URL, json=body).raise_for_status()
    state = client.app.state
    job, = pg.execute("SELECT id FROM catalyst_job").fetchone()
    assert jobs.claim(pg, state.catalyst_registry, state.catalyst_owner, job, lambda: True)
    pg.execute("UPDATE catalyst_step SET dispatched=true, uncertain=true, lease_until=clock_timestamp()")
    run(client, rounds=3)
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")
    first, = pg.execute("SELECT b.cost FROM catalyst_step s JOIN catalyst_usage b ON b.attempt_id=s.attempt_id "
                        "AND b.billing_event='settled' WHERE s.step='dialectician' AND s.attempt=1").fetchone()
    assert first == 0 and [c for c, _, _ in calls] == ["claude-code", "claude-code"]


def test_independent_review_on_needs_a_second_model(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    pg.execute("UPDATE maintenance_state SET independent_review=true WHERE id=1")
    client.post(URL, json=body).raise_for_status()
    run(client)
    reason, = pg.execute("SELECT reason FROM catalyst_step WHERE step='reviewer'").fetchone()
    assert reason == "independence_unverified"


def test_unconfirmable_step_is_refused_before_any_paid_review(compare, pg, monkeypatch):
    """The checked step's model was never confirmed (as with Codex): with independent review on, the reviewer step
    is refused before the paid key is called, with a text that names the reason."""
    client, body, calls = compare
    signin(monkeypatch)
    accounts.add(pg, "openai", "Work key", "fake-openai-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 10}).raise_for_status()
    pg.execute("UPDATE maintenance_state SET independent_review=true WHERE id=1")
    answer = client.app.state.catalyst_registry.complete

    def unconfirmed(choice, keys, instruction, inputs, parents, attempt):
        text, evidence, tokens = answer(choice, keys, instruction, inputs, parents, attempt)
        return text, ModelEvidence(choice.client, choice.model, None, "unknown", evidence.evidence_sha256,
                                   str(attempt), ()), tokens

    client.app.state.catalyst_registry.complete = unconfirmed
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    assert [c for c, _, _ in calls] == ["claude-code"]
    reason, = pg.execute("SELECT reason FROM catalyst_step WHERE step='reviewer'").fetchone()
    assert reason == "independence_unprovable"
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] == "partial"


def test_the_reviewer_takes_a_second_model_when_one_is_connected(compare, pg, monkeypatch):
    """Claude Code checks the question and an OpenAI key is connected: with independent review on, the reviewer
    runs on the OpenAI model instead of repeating Claude Code and failing as not independent."""
    client, body, calls = compare
    signin(monkeypatch)
    accounts.add(pg, "openai", "Work key", "fake-openai-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 10}).raise_for_status()
    pg.execute("UPDATE maintenance_state SET independent_review=true WHERE id=1")
    answer = client.app.state.catalyst_registry.complete

    def observed(choice, keys, instruction, inputs, parents, attempt):
        text, evidence, tokens = answer(choice, keys, instruction, inputs, parents, attempt)
        return text, ModelEvidence(choice.client, choice.model, choice.model, "observed", evidence.evidence_sha256,
                                   str(attempt), (choice.model,)), tokens

    client.app.state.catalyst_registry.complete = observed
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api"]
    reviewer, reason = pg.execute("SELECT status, reason FROM catalyst_step WHERE step='reviewer'").fetchone()
    assert (reviewer, reason) == ("completed", None)
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_without_independent_review_the_reviewer_keeps_the_owners_order(compare, pg, monkeypatch):
    """Claude Code plus an OpenAI key with no budget, independent review off: both steps run on Claude Code at
    once; the key is never put ahead of the subscription and no approval is asked."""
    client, body, calls = compare
    signin(monkeypatch)
    accounts.add(pg, "openai", "Work key", "fake-openai-key")
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    assert [c for c, _, _ in calls] == ["claude-code", "claude-code"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_subscription_runs_are_limited_by_count(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    client.put("/api/v1/catalyst/settings", json={"runs": 1}).raise_for_status()
    client.post(URL, json=body).raise_for_status()
    run(client)
    assert len(calls) == 1
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] == "waiting_budget"
    assert resources.DEFAULTS["runs"] > 0


def test_claude_code_turn_uses_the_documented_headless_command(monkeypatch):
    seen = {}

    def spawn(argv, *, env, timeout, cwd, input_text):
        seen.update(argv=argv, env=env, timeout=timeout, prompt=input_text)
        return Result("done", None, stdout=json.dumps({**CLAUDE_RESULT, "result": '{"findings": []}'}))

    spec = Connection("signin", "claude-code", "claude-opus-5-5", "low", 0, 0, 1)
    env = {"PATH": "/usr/bin", "HOME": "/home/x", "ANTHROPIC_API_KEY": "service-key", "OPENAI_API_KEY": "k",
           "AMEMO_DSN": "postgres://secret"}
    text, evidence, tokens = adapters.signin_response(spec, "Role rules.", {"message": "m"}, {}, "a1",
                                                      env=env, spawn=spawn)
    assert text == '{"findings": []}' and tokens is None
    assert evidence.source == "observed" and evidence.model == "claude-opus-5-5"
    argv = seen["argv"]
    assert argv[:2] == ["claude", "-p"] and "--tools=" in argv and "--no-session-persistence" in argv
    assert argv[argv.index("--model") + 1] == "claude-opus-5-5" and argv[argv.index("--effort") + 1] == "low"
    assert seen["prompt"].startswith("Role rules.\n\n") and '"message": "m"' in seen["prompt"]
    assert not {"ANTHROPIC_API_KEY", "OPENAI_API_KEY", "AMEMO_DSN"} & set(seen["env"])
    assert seen["timeout"] <= 75


def test_codex_turn_reads_its_answer_file_and_never_gets_a_key(monkeypatch):
    seen = {}

    def spawn(argv, *, env, timeout, cwd, input_text):
        seen.update(argv=argv, env=env, prompt=input_text)
        Path(argv[argv.index("--output-last-message") + 1]).write_text('{"findings": []}', encoding="utf-8")
        return Result("done", None, stdout='{"type":"turn.completed"}\n')

    spec = Connection("signin", "codex", "gpt-5.5-codex", None, 0, 0, 1)
    text, evidence, _ = adapters.signin_response(spec, "Role rules.", {}, {}, "a2",
                                                 env={"PATH": "/usr/bin", "OPENAI_API_KEY": "k"}, spawn=spawn)
    assert text == '{"findings": []}' and evidence.source == "unknown" and evidence.requested == "gpt-5.5-codex"
    assert seen["argv"][:3] == ["codex", "exec", "--json"] and "read-only" in seen["argv"]
    assert "OPENAI_API_KEY" not in seen["env"] and seen["prompt"] == '{"inputs": {}, "dependencies": {}}'


@pytest.mark.parametrize("reason, code, runs", [("auth_required", "provider_refused", 0),
                                                ("timeout", "provider_timeout", 1),
                                                ("usage_limit", "provider_limit", 0)])
def test_failed_client_turn_says_why_it_failed(reason, code, runs):
    """No login and a reached limit are not runs; a turn that ran out of time is."""
    spec = Connection("signin", "claude-code", "claude-opus-5-5", None, 0, 0, 1)
    with pytest.raises(Refused, match=code) as refused:
        adapters.signin_response(spec, "r", {}, {}, "a3", env={"PATH": "/usr/bin"},
                                 spawn=lambda *a, **k: Result("failed", reason))
    assert refused.value.runs == runs


def test_switch_off_stops_new_jobs_and_lets_running_ones_finish(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    assert client.get("/api/v1/catalyst/settings").json()["enabled"] is True
    first = client.post(URL, json=body)
    assert first.status_code == 200, first.text
    registry = client.app.state.catalyst_registry
    answer = registry.complete

    def switch_off_mid_step(*args):
        # the owner turns Catalyst off while the first step is with the model
        if not calls:
            client.put("/api/v1/catalyst/settings", json={"enabled": False}).raise_for_status()
        return answer(*args)

    registry.complete = switch_off_mid_step
    run(client)
    assert len(calls) == 2
    assert pg.execute("SELECT count(*) FROM catalyst_step WHERE status='completed'").fetchone()[0] == 2
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")
    denied = client.post(URL, json={**body, "client_key": "after-switch"})
    assert denied.status_code == 409 and denied.json()["code"] == "catalyst_off"
    assert client.put("/api/v1/catalyst/settings", json={"enabled": "no"}).status_code == 400
    client.put("/api/v1/catalyst/settings", json={"enabled": True}).raise_for_status()
    assert client.post(URL, json={**body, "client_key": "after-switch"}).status_code == 200
