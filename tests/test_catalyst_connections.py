"""Team jobs run on any one connection: the owner's Claude Code or Codex, a Claude API key or an OpenAI API key.

Nothing here calls a provider: the transport and the client process are fakes.
"""
import json
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

import contract
from amemo import crystals, db, needs, records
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
    return comparison(serve(), pg)


def comparison(client, pg):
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


@pytest.mark.parametrize("independent", [False, True])
def test_claude_api_key_alone_runs_a_question_with_context(compare, pg, monkeypatch, independent):
    client, body, calls = compare
    monkeypatch.setattr(executors, "available", lambda client, env=None: "executor_missing")
    accounts.add(pg, "claude", "Work key", "fake-claude-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 4}).raise_for_status()
    assert [c.model for c in tariffs.candidates(pg)] == list(tariffs.CLAUDE)
    pg.execute("UPDATE maintenance_state SET independent_review=%s WHERE id=1", (independent,))
    job = client.post(URL, json=body)
    assert job.status_code == 200, job.text
    run(client)
    assert [(c, m) for c, m, _ in calls] == [("claude-api", "claude-sonnet-5-5"), ("claude-api", "claude-opus-5-5")]
    assert all(keys == {"ANTHROPIC_API_KEY": "fake-claude-key"} for _, _, keys in calls)
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_the_update_keeps_the_cheaper_model_given_to_the_reviewer(serve, pg, migrations_before, monkeypatch):
    monkeypatch.setattr(executors, "available", lambda client, env=None: "executor_missing")
    with migrations_before("0106_catalyst_numbers.sql"):
        db.prepare(pg)
        owner = f"{crystals.main_id(pg)}/person:ann"
        key = accounts.add(pg, "claude", "Work key", "fake-claude-key")
        sonnet = {"client": "claude-api", "id": key, "model": "claude-sonnet-5-5", "effort": "low"}
        opus = {**sonnet, "model": "claude-opus-5-5"}
        roles = {"reviewer": sonnet, "linker": opus, "verifier": {**sonnet, "model": "gone"}}
        pg.execute("INSERT INTO catalyst_settings (owner, policy) VALUES (%s, %s::jsonb)",
                   (owner, json.dumps({"cost": 1000, "roles": roles})))
    client, body, calls = comparison(serve(), pg)
    # his own model differs from the one he would take by himself and stays, so his steps cost what they did before
    assert resources.settings(pg, owner)["roles"] == {"reviewer": sonnet, "linker": opus}
    client.post(URL, json=body).raise_for_status()
    # A comparison queued by a19 has this fingerprint. A different one leaves it paused with plan_changed.
    plan, snap = pg.execute("SELECT plan, snapshot FROM catalyst_job").fetchone()
    assert plan["reviewer"]["connections"] == jobs.digest(snap["revision"]["connections"][::-1])
    run(client)
    assert [(c, m) for c, m, _ in calls] == [("claude-api", "claude-sonnet-5-5")] * 2


def test_the_update_keeps_a_signin_ahead_of_a_paid_key_for_an_assigned_role(serve, pg, migrations_before, monkeypatch):
    signin(monkeypatch)
    with migrations_before("0106_catalyst_numbers.sql"):
        db.prepare(pg)
        owner = f"{crystals.main_id(pg)}/person:ann"
        accounts.add(pg, "openai", "Work key", "fake-openai-key")
        login = {"client": "claude-code", "id": "signin", "model": "claude-opus-5-5", "effort": None}
        order = ["codex-api", *resources.PRIORITY[:-1]]
        roles = dict.fromkeys(("catalyst", "linker", "reviewer", "verifier"), login)
        pg.execute("INSERT INTO catalyst_settings (owner, policy) VALUES (%s, %s::jsonb)",
                   (owner, json.dumps({"cost": 1000, "order": order, "roles": roles})))
    client, body, calls = comparison(serve(), pg)
    assert resources.settings(pg, owner)["roles"] == roles
    client.post(URL, json=body).raise_for_status()
    run(client)
    assert [c for c, _, _ in calls] == ["codex-api", "claude-code"]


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
    # every press has a key of its own, also the same answer given again
    return jobs.action(pg, state.catalyst_registry, state.catalyst_owner, job,
                       {"action_key": f"{action}-{row['version']}", "expected_version": row["version"],
                        "action": action, "proposal_id": row["proposal"]["id"]})


def keyed(client, pg, cost=1000):
    """An OpenAI key with a daily budget next to the keeper's Claude Code."""
    accounts.add(pg, "openai", "Work key", "fake-openai-key")
    client.put("/api/v1/catalyst/settings", json={"cost": cost, "tokens": 100000, "calls": 10}).raise_for_status()


def due(pg):
    """The time of the next try has come (the refusals lie a few minutes back)."""
    pg.execute("UPDATE catalyst_usage SET recorded_at=recorded_at-interval '5 minutes'")
    pg.execute("UPDATE catalyst_job SET retry_at=now()")


def news(client, pg):
    """What «Новое» shows of the jobs."""
    return needs._paid(needs.Call(pg, None, "person:ann", owner=client.app.state.catalyst_owner))


# Every way a job of Catalyst can wait or ask (catalyst.jobs makes no other). The buttons: S «Остановить»,
# L «Войти», R retry the subscription, P approve the paid offer, W «Подождать». A key means a ready key.
#
# what it waits for          reason                    key  the card    «Новое»      what wakes it
# WAITING, the time is known (state waiting_budget; the card says until when)
#   a passing failure        failed, timeout           –    S           –            its time (3 minutes, twice)
#   a limit                  limit, runs_limit         yes  S P         W P          its time, changed settings
#   the same after «wait»                              yes  S P         –            the same
#   the same                                           no   S           –            the same
#   beside a new price       amount_spent, key_changed yes  S P         S P          the same
#   a sign-in after «wait»   refused                   yes  S L R P     –            its time, the sign-in
#   the same after «wait», «paid»                      no   S L R       –            the same
#   a client after «wait»    failed, timeout           yes  S P         –            its time
#   the same after «wait», «paid»                      no   S           –            the same
#   the day of a key         key_budget                –    S           –            its time, a greater sum
#   the same, no yes to it   key_budget, will_ask      –    S           –            its time: then it asks
#   0.1.0a19: the same with no question kept           –    S           –            its time (a minute)
#   0.1.0a19: a limit later than the deadline (late)        as a limit               its time (the deadline)
# ASKING, only an answer or the named change moves it (state waiting_user)
#   a sign-in                refused                   yes  S L P       L P          the sign-in
#   the same                                           no   S L         S L          the same
#   three quick tries over   failed, timeout           yes  S R P       W P          –
#   the same                                           no   S R         S R          –
#   six tries over, whatever was answered before
#                            limit, failed, timeout    yes  S R P       W P          –
#                                                      no   S R         S R          –
#                            refused                   yes  S L R P     L P          the sign-in
#                                                      no   S L R       S L          the same
#                            amount_spent, key_changed yes  S R P       S P          –
#   a new key or price       amount_spent, key_changed yes  S P         S P          changed connections
#   the independent check    independent_review        yes  S P         S P          the same
#   the same                                           no   S R         S R          –
#   no runs a day at all     runs_limit                yes  S P         S P          that number, connections, the
#                                                                                    helper's model, the order
#   the same                                           no   S           S            the same
#   no key can be paid       key_budget                no   S           S            a greater sum, the same
#   the paid answer is lost  no question               –    S           S            – (a check: held by that name)
#   0.1.0a19: a limit as a question                         as six tries over        the next tick (a new wait)
# A check of a crystal (its report) has R beside S in every wait that names no ready key: the sign-in is tried now
# (with will_ask only the key is left, so S alone).
# HELD by the service (paused; its records, connections or settings changed), also a check of a crystal. It is tried
# each minute and says the reason of the last try, so the card and «Новое» have S alone: S L without a connection,
# S R when its records changed too often. A check of a crystal that can go to a key asks once all is back (ready): S R.
# QUEUED while the app is closed: S; the app wakes it. A sign-in just seen: S R, tried at once, not in «Новое».
# L and W on a question that asks are the answer «wait»: six new tries. «Новое» shows W only where it helps.
WAYS = [
    # state           reason                key    more                       answered  in news  resume wait confirm
    ("waiting_budget", "provider_timeout",   False, {"waiting": "retry"},        None,   False, "resume"),
    ("waiting_budget", "provider_limit",     True,  {"waiting": "subscription"}, None,   True,  "resume wait confirm"),
    ("waiting_budget", "provider_limit",     True,  {"waiting": "subscription"}, "wait", False, "resume wait confirm"),
    ("waiting_budget", "runs_limit",         False, {"waiting": "subscription"}, None,   False, "resume"),
    ("waiting_budget", "amount_spent",       True,  {"waiting": "subscription"}, "ask",  True,  "resume confirm"),
    ("waiting_budget", "provider_refused",   True,  {"waiting": "subscription"}, "wait", False, "resume wait confirm"),
    ("waiting_budget", "provider_failed",    False, {"waiting": "subscription"}, "paid", False, "resume"),
    ("waiting_budget", "key_budget",         False, {"waiting": "budget"},       "paid", False, "resume"),
    ("waiting_budget", "key_budget",         False, {"waiting": "budget", "will_ask": True}, "ask", False, "resume"),
    ("waiting_budget", None,                 False, {},                          "paid", False, "resume"),
    ("waiting_budget", "provider_limit",     True,  {"waiting": "subscription", "late": True}, None, True,
     "resume wait confirm"),
    ("waiting_user",   "provider_refused",   True,  {},               None,   True, "resume wait confirm"),
    ("waiting_user",   "provider_refused",   False, {},               None,   True, "resume wait"),
    ("waiting_user",   "provider_refused",   False, {"signed_in": True}, "wait", False, "resume wait"),
    ("waiting_user",   "provider_timeout",   True,  {},               None,   True, "resume wait confirm"),
    ("waiting_user",   "provider_failed",    False, {"manual": True}, None,   True, "resume wait"),
    ("waiting_user",   "provider_limit",     True,  {"manual": True}, "wait", True, "resume wait confirm"),
    ("waiting_user",   "provider_limit",     False, {"manual": True}, "paid", True, "resume wait"),
    ("waiting_user",   "provider_refused",   True,  {"manual": True}, "wait", True, "resume wait confirm"),
    ("waiting_user",   "amount_spent",       True,  {"manual": True}, "ask",  True, "resume confirm"),
    ("waiting_user",   "key_changed",        True,  {},               "wait", True, "confirm"),
    ("waiting_user",   "independent_review", True,  {},               None,   True, "confirm"),
    ("waiting_user",   "independent_review", False, {"manual": True}, "wait", True, "resume"),
    ("waiting_user",   "runs_limit",         True,  {"manual": True}, None,   True, "resume confirm"),
    ("waiting_user",   "runs_limit",         False, {"manual": True}, "wait", True, "resume"),
    ("waiting_user",   "key_budget",         False, {"manual": True}, None,   True, "resume"),
    ("waiting_user",   None,                 False, {},               "paid", True, ""),
    ("waiting_user",   "provider_limit",     True,  {},               None,   True, "resume wait confirm"),
    ("paused",         "replan_limit",       False, {},               None,   True, "resume"),
    ("paused",         "settings_changed",   False, {},               "paid", True, "resume"),
    ("paused",         "ready",              False, {},               None,   True, "resume"),
    ("paused",         None,                 False, {},               None,   False, "resume"),     # by the person
]


def test_a_job_that_waits_always_has_a_way_on(compare, pg, monkeypatch):
    """The whole table on one job: it can always be stopped, a standing one is in «Новое», and «wait» gives a time."""
    client, body, _ = compare
    signin(monkeypatch)
    client.post(URL, json=body).raise_for_status()
    state = client.app.state
    job, _ = the_job(client, pg)
    clock = int(pg.execute("SELECT extract(epoch FROM now()+interval '1 hour')").fetchone()[0])
    for case in WAYS:
        kept, reason, key, more, answered, shown, ways = case
        held = reason if kept == "paused" else None
        proposal = reason and not held and {"id": str(job), "step": "dialectician", "switch": reason, "cost": None,
                                            "clients": ["codex-api"] if key else [], **more}
        if "waiting" in more:
            proposal["retry"] = clock
        for op in ("cancel", "resume", "wait", "confirm"):
            with pg.transaction(force_rollback=True):
                pg.execute("UPDATE catalyst_job SET state=%s,proposal=%s,held=%s,switch=%s,waits=6,"
                           "retry_at=CASE WHEN %s='waiting_budget' THEN to_timestamp(%s) END WHERE id=%s",
                           (kept, json.dumps(proposal) if proposal else None, held, answered, kept, clock, job))
                rows = news(client, pg)
                assert [r.values["reason"] for r in rows] == ([reason or "lost"] if shown else []), case
                for row in rows:
                    contract.component("Need", row.view())
                    assert (row.values["retry"] is None) == (kept != "waiting_budget"), case
                listed = the_job(client, pg)[1]
                contract.component("CatalystJob", listed)
                try:
                    jobs.action(pg, state.catalyst_registry, state.catalyst_owner, job, {
                        "action_key": op, "action": op, "expected_version": listed["version"],
                        **({"proposal_id": proposal["id"]} if proposal else {})})
                except Refused as refused:
                    assert refused.code == "invalid_transition" and op not in ways.split() + ["cancel"], (case, op)
                    continue
                assert op in ways.split() + ["cancel"], (case, op)
                after, ahead, waits, now = pg.execute(
                    "SELECT state,retry_at>now(),waits,proposal FROM catalyst_job").fetchone()
                assert after == {"cancel": "cancelled", "wait": "waiting_budget"}.get(op, "queued"), (case, op)
                if op == "wait":
                    assert ahead and not {"manual", "signed_in"} & now.keys() and not news(client, pg), case
                    assert kept == "waiting_budget" or waits == 1, case


@pytest.mark.parametrize("opens", [datetime.fromtimestamp(1_800_000_000, timezone.utc), None])
def test_the_closed_day_of_a_key_nobody_agreed_to_is_waited_for(monkeypatch, opens):
    """Its opening brings the question that names the key, and the wait says so. A question comes at once only when
    no time can help."""
    monkeypatch.setattr(jobs, "_free", lambda *_: {})
    monkeypatch.setattr(resources, "admission", lambda *_, **__: ("waiting_budget", opens))
    definition = SimpleNamespace(role="analyst", connections=[Connection("key", "codex-api", "gpt-5.4")])
    row = {"id": "job", "owner": "me", "intent": "compare", "switch": "ask", "offered": True, "limits": {},
           "reset_at": None, "waits": 0}
    picked = jobs._pick(None, row, "read", definition, {"order": [], "roles": {}})
    if not opens:
        assert picked == (None, "waiting_user", {"switch": "key_budget", "ready": False, "manual": True})
        return
    waits = {"waiting": "budget", "budget_at": opens}
    assert picked == (None, "waiting_budget", {**waits, "will_ask": True})
    agreed = {"order": [], "roles": {"analyst": {"id": "key", "client": "codex-api", "model": "gpt-5.4",
                                                 "effort": None}}}
    assert jobs._pick(None, row, "read", definition, agreed) == (None, "waiting_budget", waits)
    kept = []
    monkeypatch.setattr(jobs, "change", lambda conn, job, state, proposal: kept.append((state, proposal)))
    monkeypatch.setattr(jobs, "_extend", lambda *_: None)
    jobs._wait(SimpleNamespace(execute=lambda *_: None), row, {**picked[2], "step": "read"}, budget_at=opens)
    ((state, asked),) = kept
    assert (state, asked["switch"], asked["will_ask"], asked["retry"]) == (
        "waiting_budget", "key_budget", True, 1_800_000_000)


def test_only_a_wait_without_a_reset_marks_its_time_as_an_estimate(monkeypatch):
    kept = []
    monkeypatch.setattr(jobs, "change", lambda conn, job, state, proposal: kept.append(proposal))
    monkeypatch.setattr(jobs, "_extend", lambda *_: None)
    conn = SimpleNamespace(execute=lambda *_: None)
    row = {"id": "job", "reset_at": None, "waits": 0}
    jobs._wait(conn, row, {"step": "read", "switch": "provider_limit"})
    assert kept[0]["retry_estimated"] is True
    reset = datetime(2099, 1, 1, tzinfo=timezone.utc)
    jobs._wait(conn, {**row, "reset_at": reset}, kept[0])
    assert kept[1]["retry"] == int(reset.timestamp()) and "retry_estimated" not in kept[1]
    jobs._wait(conn, {**row, "waits": 6}, kept[0])
    assert kept[2]["manual"] and "retry_estimated" not in kept[2]


def test_price_of_the_unfinished_steps(monkeypatch):
    def options(_registry, kind, _snap):
        return SimpleNamespace(role=kind, connections=[
            SimpleNamespace(id="key", client="codex-api", cost=c) for c in prices[kind]])

    monkeypatch.setattr(jobs.orchestrator, "definition", options)
    prices = {"read": [2, 5], "review": [3, 1], "free": []}
    plan = {"a/read": {"kind": "read"}, "a/reviewer": {"kind": "review"}, "a/local": {"kind": "free"}}

    def quote(done=(), pages=1):
        row = {"intent": "deep_revision" if pages > 1 else "compare"}
        return jobs._question(None, row, {}, plan, done, {"order": [], "roles": {}}, "a/read",
                              {"switch": "provider_limit"}, pages=pages)

    assert quote()["total_cost"] == 8
    assert quote(["a/read"])["total_cost"] == 3
    assert quote(["a/read"], 3)["total_cost"] == 2 * 5 + 6 * 3
    plan["a/recheck"] = plan["a/reviewer"]
    assert quote(["a/read", "a/reviewer"], 3)["total_cost"] == 2 * 5 + 5 * 3
    prices["review"].append(None)
    assert quote()["total_cost"] is None
    assert quote()["cost"] is None
    key = SimpleNamespace(id="key", client="codex-api", cost=4)
    consent = {"keys": [["key", "codex-api"]], "cost": 5, "left": 3}
    assert not jobs._covered({"consent": consent}, key)


def test_a_subscription_limit_offers_the_key_once_and_the_answer_covers_the_job(compare, pg, monkeypatch):
    """Claude Code reaches its limit: the turn settles at no cost and amemo asks once whether to continue on the
    paid OpenAI key; «continue» runs every remaining step on the key without asking again or retrying Claude."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_budget" and row["proposal"]["switch"] == "provider_limit"
    assert row["proposal"]["waiting"] == "subscription" and row["proposal"]["retry"]
    # The question covers the dearest model that could run, including an independent check.
    assert row["proposal"]["clients"] == ["codex-api"]
    assert row["proposal"]["cost"] == max(c.cost for c in tariffs.candidates(pg) if c.client == "codex-api")
    assert row["proposal"]["total_cost"] == 2 * row["proposal"]["cost"]
    assert "expires" not in row["proposal"] and "connection" not in row["proposal"]
    assert [c for c, _, _ in calls] == ["claude-code"]
    refused = pg.execute("SELECT s.status, s.reason, b.cost, b.calls FROM catalyst_step s "
                         "JOIN catalyst_usage b ON b.attempt_id=s.attempt_id AND b.billing_event='settled' "
                         "WHERE s.step='dialectician'").fetchall()
    assert refused == [("failed", "provider_limit", 0, 0)]
    answer_offer(client, pg, "confirm")
    with pg.transaction(force_rollback=True):
        pg.execute("UPDATE catalyst_job SET consent=consent||%s::jsonb", (json.dumps({"left": 0}),))
        state = client.app.state
        assert jobs.claim(pg, state.catalyst_registry, state.catalyst_owner, row["id"], lambda: True) is None
        assert the_job(client, pg)[1]["proposal"]["switch"] == "amount_spent"
    run(client, rounds=4)
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api", "codex-api"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_a_spent_sum_renews_only_the_paid_offer_and_still_finishes_free(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    limit = limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client)
    answer_offer(client, pg, "confirm")
    pg.execute("UPDATE catalyst_job SET consent=consent||%s::jsonb", (json.dumps({"left": 0}),))
    run(client)
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_budget" and row["switch"] == "ask"
    assert row["proposal"]["switch"] == "amount_spent" and row["proposal"]["clients"] == ["codex-api"]
    assert row["proposal"]["waiting"] == "subscription"
    limit["limited"] = False
    due(pg)
    pg.execute("UPDATE catalyst_job SET deadline=now()")
    run(client, rounds=4)
    assert the_job(client, pg)[1]["state"] in ("completed", "partial")
    assert [c for c, _, _ in calls] == ["claude-code"] * 3


def test_the_agreed_key_runs_when_its_day_opens_before_the_subscription(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    client.put("/api/v1/catalyst/settings", json={"calls": 1}).raise_for_status()
    limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client)
    pg.execute("UPDATE catalyst_job SET reset_at=now()+interval '3 days'")
    answer_offer(client, pg, "confirm")
    run(client)
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api"]
    waiting, = pg.execute("SELECT state='waiting_budget' AND now()<retry_at AND retry_at<reset_at "
                          "AND switch='paid' FROM catalyst_job").fetchone()
    assert waiting
    # the wait for the key's sum is shown with its time, and it asks nothing
    (listed,) = client.get("/api/v1/catalyst/jobs").json()["jobs"]
    asked = listed["proposal"]
    assert (asked["switch"], asked["waiting"], asked["clients"]) == ("key_budget", "budget", [])
    assert "will_ask" not in asked
    assert pg.execute("SELECT floor(extract(epoch FROM retry_at)) FROM catalyst_job").fetchone() == (asked["retry"],)
    assert not news(client, pg)
    pg.execute("UPDATE catalyst_usage SET recorded_at=recorded_at-interval '25 hours' "
               "WHERE billing_event='settled' AND client='codex-api'")
    pg.execute("UPDATE catalyst_job SET retry_at=now()")
    run(client)
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api", "codex-api"]
    assert the_job(client, pg)[1]["state"] in ("completed", "partial")


def test_a_paid_job_can_be_stopped_after_a_private_revision_changes_the_epoch(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    confirmed = answer_offer(client, pg, "confirm")
    url = f"/api/v1/catalyst/jobs/{confirmed['id']}"
    atom(pg, "Private note", "<private>For the author</private>")
    assert client.get(url).status_code == 403
    stop = {"action_key": "stop", "action": "cancel"}
    contract.component("CatalystAction", stop)
    with pytest.raises(AssertionError):
        contract.component("CatalystAction", {**stop, "action": "pause"})
    assert client.post(url + "/actions", json={**stop, "action": "pause"}).status_code == 400
    result = client.post(url + "/actions", json=stop).json()
    contract.component("CatalystReceipt", result)
    assert result["state"] == "cancelled"
    again = {**stop, "action_key": "again", "expected_version": confirmed["version"]}
    assert client.post(url + "/actions", json=again).json() == result
    assert pg.execute("SELECT count(*) FROM catalyst_decision WHERE job = %s", (confirmed["id"],)).fetchone() == (2,)


def test_the_next_connection_is_not_told_to_resume_a_run_it_never_saw(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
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


def test_waiting_for_the_subscription_survives_four_refusals_and_then_finishes(compare, pg, monkeypatch):
    """Without an answer only the subscription is used, the next try comes after 15, 30, then every 60 minutes, and a
    refused try uses none of the step's three attempts, so the job finishes once the limit resets."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    limit = limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    delays = []
    for _ in range(4):
        _, row = the_job(client, pg)
        assert row["state"] == "waiting_budget" and row["proposal"]["waiting"] == "subscription"
        assert row["proposal"]["clients"] == ["codex-api"]       # it can still be continued on the key
        delay, = pg.execute("SELECT round(extract(epoch FROM retry_at-now())/60) FROM catalyst_job").fetchone()
        delays.append(int(delay))
        run(client, rounds=2)
        assert len(calls) == 1 + len(delays) - 1                 # nothing before the time of the next try
        due(pg)
        run(client, rounds=2)
    assert delays == [15, 30, 60, 60]
    assert [c for c, _, _ in calls] == ["claude-code"] * 5
    limit["limited"] = False                                     # the limit has reset
    due(pg)
    run(client, rounds=4)
    assert [c for c, _, _ in calls] == ["claude-code"] * 7
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


@pytest.mark.parametrize("reason, answer", [("provider_limit", "resume"), ("provider_refused", "wait")])
def test_six_automatic_retries_then_an_open_question_until_the_answer(compare, pg, monkeypatch, reason, answer):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    limit = limited(client, calls, reason)
    client.post(URL, json=body).raise_for_status()
    run(client)
    answer_offer(client, pg, "wait")
    for _ in range(6):
        assert the_job(client, pg)[1]["state"] == "waiting_budget"
        due(pg)
        run(client)
    pg.execute("UPDATE catalyst_job SET deadline=now()")
    run(client)
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_user" and row["proposal"]["manual"] and len(calls) == 7
    assert pg.execute("SELECT retry_at FROM catalyst_job").fetchone() == (None,)
    # «Подождать» said before the tries were over does not hide the question
    (shown,) = news(client, pg)
    assert (shown.values["reason"], shown.values["clients"]) == (reason, ["codex-api"])
    assert shown.who["client"] == "Claude Code"
    limit["limited"] = False
    answer_offer(client, pg, answer)
    if answer == "wait":
        run(client)
        assert len(calls) == 7 and not news(client, pg)
        assert pg.execute("SELECT retry_at>now()+interval '14 minutes' FROM catalyst_job").fetchone() == (True,)
        due(pg)
    run(client, rounds=3)
    assert the_job(client, pg)[1]["state"] in ("completed", "partial")
    assert len(calls) == 9


def test_no_daily_runs_is_a_question_without_an_automatic_try(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    client.put("/api/v1/catalyst/settings", json={"runs": 0}).raise_for_status()
    client.post(URL, json=body).raise_for_status()
    run(client)
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_user" and row["proposal"]["manual"]
    assert row["proposal"]["switch"] == "runs_limit" and not calls
    assert pg.execute("SELECT retry_at FROM catalyst_job").fetchone() == (None,)
    # a key connected meanwhile is a way on: the question names it by itself
    keyed(client, pg)
    the_job(client, pg)
    run(client)
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_user" and row["proposal"]["clients"] == ["codex-api"] and not calls
    client.put("/api/v1/catalyst/settings", json={"runs": 2}).raise_for_status()
    run(client)
    assert the_job(client, pg)[1]["state"] in ("completed", "partial") and len(calls) == 2


def test_another_model_for_the_helper_wakes_the_question_no_press_can_move(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg, cost=0)
    settings = "/api/v1/catalyst/settings"
    now = client.get(settings).json()
    key = next(c for c in now["choices"]["dialectician"] if c["client"] == "codex-api")
    client.put(settings, json={"roles": {"dialectician": key}}).raise_for_status()
    client.post(URL, json=body).raise_for_status()

    def asked():
        run(client)
        _, row = the_job(client, pg)
        assert (row["state"], row["proposal"]["switch"]) == ("waiting_user", "key_budget") and not calls
        assert pg.execute("SELECT retry_at FROM catalyst_job").fetchone() == (None,)

    asked()
    client.put(settings, json={"order": now["order"][::-1]}).raise_for_status()
    assert pg.execute("SELECT retry_at<=now() FROM catalyst_job").fetchone() == (True,)
    asked()     # the helper still has the key alone, and the key has no sum
    client.put(settings, json={"roles": {}}).raise_for_status()
    run(client, rounds=3)
    assert [c for c, _, _ in calls] == ["claude-code"] * 2
    assert the_job(client, pg)[1]["state"] in ("completed", "partial")


def test_the_wait_follows_the_reset_time_the_client_names(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    registry = client.app.state.catalyst_registry
    answer = registry.complete

    def reset_in_two_hours(choice, keys, instruction, inputs, parents, attempt):
        if choice.client == "claude-code":
            calls.append((choice.client, choice.model, keys))
            refused = Refused("provider_limit")
            refused.runs, refused.reset = 0, adapters.reset_time("You've hit your usage limit. Try again in 2 hours.")
            raise refused
        return answer(choice, keys, instruction, inputs, parents, attempt)

    registry.complete = reset_in_two_hours
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    answer_offer(client, pg, "wait")
    delay, = pg.execute("SELECT round(extract(epoch FROM retry_at-now())/60) FROM catalyst_job").fetchone()
    assert delay == 120


def test_continue_on_the_key_while_waiting(compare, pg, monkeypatch):
    """The job waits for the subscription; the person changes their mind and continues on the key."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    answer_offer(client, pg, "wait")
    answer_offer(client, pg, "confirm")
    run(client, rounds=4)
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api", "codex-api"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_an_answer_still_counts_and_an_open_question_has_no_deadline(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    pg.execute("UPDATE catalyst_job SET created_at=created_at-interval '13 hours', deadline=deadline-interval '13 hours'")
    answer_offer(client, pg, "confirm")
    run(client, rounds=4)
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")
    # An unanswered question stays open, including after the execution deadline.
    limited(client, calls, "provider_refused")
    client.post(URL, json={**body, "client_key": "unanswered"}).raise_for_status()
    run(client, rounds=2)
    assert pg.execute("UPDATE catalyst_job SET deadline=now() WHERE state='waiting_user'").rowcount == 1
    run(client, rounds=1)
    assert pg.execute("SELECT count(*) FROM catalyst_job WHERE state='waiting_user'").fetchone() == (1,)


def test_the_question_survives_a_restart(compare, pg, monkeypatch, serve):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    job, row = the_job(client, pg)
    again = serve()                                               # the service started again
    again.get("/api/v1/session", headers={"Sec-Fetch-Site": "same-origin"})
    again.app.state.catalyst_registry.complete = client.app.state.catalyst_registry.complete
    listed = again.get("/api/v1/catalyst/jobs").json()["jobs"]
    assert [j["id"] for j in listed] == [str(job)] and listed[0]["proposal"]["id"] == row["proposal"]["id"]
    # the chat leaves out the jobs its open conversation already shows
    assert listed[0]["thread"] == pg.execute("SELECT thread FROM catalyst_job WHERE id=%s", (job,)).fetchone()[0]
    again.post(f"/api/v1/catalyst/jobs/{job}/actions", json={
        "action_key": "after-restart", "expected_version": row["version"], "action": "confirm",
        "proposal_id": row["proposal"]["id"]}).raise_for_status()
    run(again, rounds=4)
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api", "codex-api"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


# reason × answer × key ready or not × role assigned to the key or not
CASES = [
    # reason            answer     key    role   → calls after the refusal,           end
    ("provider_limit",   "confirm", True,  False, ["codex-api", "codex-api"],         "done"),
    ("provider_limit",   "wait",    True,  False, [],                                 "waiting_budget"),
    ("provider_limit",   None,      False, False, [],                                 "waiting_budget"),
    ("provider_limit",   None,      True,  True,  None,                               "waiting_budget"),
    ("provider_refused", "confirm", True,  False, ["codex-api", "codex-api"],         "done"),
    ("provider_refused", "wait",    True,  False, [],                                 "waiting_budget"),
    ("provider_refused", None,      False, False, [],                                 "waiting_user"),
    ("provider_failed",  "confirm", True,  False, ["codex-api", "codex-api"],         "done"),
    ("provider_failed",  None,      False, False, [],                                 "waiting_user"),
    ("provider_timeout", "wait",    True,  False, [],                                 "waiting_budget"),
]


@pytest.mark.parametrize("reason, answer, ready, assigned, after, end", CASES)
def test_one_rule_for_the_paid_key_question(compare, pg, monkeypatch, reason, answer, ready, assigned, after, end):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg, cost=1000 if ready else 0)
    if assigned:
        # the owner assigned the reviewer to the key: that is the consent already, it is never asked about
        choice = next(c for c in client.get("/api/v1/catalyst/settings").json()["choices"]["reviewer"]
                      if c["client"] == "codex-api")
        client.put("/api/v1/catalyst/settings", json={"roles": {"reviewer": choice}}).raise_for_status()
    limited(client, calls, reason)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    for _ in range(2 if reason in adapters.TEMPORARY else 0):
        # a temporary failure is tried again by itself, twice, before anything is asked
        assert the_job(client, pg)[1]["proposal"]["waiting"] == "retry"
        due(pg)
        run(client, rounds=2)
    tried = len(calls)
    assert tried == (3 if reason in adapters.TEMPORARY else 1)
    _, row = the_job(client, pg)
    if answer:
        assert row["state"] == ("waiting_budget" if reason == "provider_limit" else "waiting_user")
        assert row["proposal"]["switch"] == reason
        answer_offer(client, pg, answer)
        run(client, rounds=4)
    state, = pg.execute("SELECT state FROM catalyst_job").fetchone()
    if after is not None:
        assert [c for c, _, _ in calls][tried:] == after
    assert (state in ("completed", "partial") if end == "done" else state == end)


def test_with_a_role_assigned_to_the_key_waiting_still_finishes_the_job(compare, pg, monkeypatch):
    """After «Подождать» the subscription finishes its step and the reviewer runs on the key the owner assigned to
    it: no question, and the job does not fail."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    choice = next(c for c in client.get("/api/v1/catalyst/settings").json()["choices"]["reviewer"]
                  if c["client"] == "codex-api")
    client.put("/api/v1/catalyst/settings", json={"roles": {"reviewer": choice}}).raise_for_status()
    limit = limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    answer_offer(client, pg, "wait")
    limit["limited"] = False
    due(pg)
    run(client, rounds=4)
    assert [c for c, _, _ in calls] == ["claude-code", "claude-code", "codex-api"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_after_continue_on_the_key_a_cheaper_model_is_taken_without_another_question(compare, pg, monkeypatch):
    """The key has 30 cents for the day: the reviewer's first model costs more than is left, so the next ready one
    by the owner's order runs; no per-step question comes back."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg, cost=30)
    limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    answer_offer(client, pg, "confirm")
    run(client, rounds=4)
    mini = next(c.model for c in tariffs.candidates(pg) if c.client == "codex-api" and "mini" in c.model)
    assert [(c, m) for c, m, _ in calls][1:] == [("codex-api", mini), ("codex-api", mini)]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_amemos_own_runs_used_up_ask_the_same_one_question(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    client.put("/api/v1/catalyst/settings", json={"runs": 1}).raise_for_status()
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    _, row = the_job(client, pg)
    assert [c for c, _, _ in calls] == ["claude-code"]
    assert row["state"] == "waiting_budget" and row["proposal"]["switch"] == "runs_limit"
    assert row["proposal"]["waiting"] == "subscription" and row["proposal"]["retry"]
    assert pg.execute("SELECT retry_at>now()+interval '23 hours' FROM catalyst_job").fetchone() == (True,)
    answer_offer(client, pg, "confirm")
    run(client, rounds=3)
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api"]


def test_a_limit_with_no_paid_budget_still_waits_for_the_subscription(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    accounts.add(pg, "openai", "Work key", "fake-openai-key")
    limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    state, = pg.execute("SELECT state FROM catalyst_job").fetchone()
    assert state == "waiting_budget"
    assert pg.execute("SELECT reason FROM catalyst_step WHERE step='dialectician'").fetchone()[0] == "provider_limit"
    assert calls == [("claude-code", "claude-opus-5-5", {})]


def test_a_fresh_signin_wakes_only_the_wait_for_that_program(compare, pg, monkeypatch):
    from amemo.agents import providers

    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    limit = limited(client, calls, "provider_refused")
    client.post(URL, json=body).raise_for_status()
    run(client)
    job, row = the_job(client, pg)
    assert row["proposal"]["signin_clients"] == ["claude-code"]
    state = client.app.state
    with pg.transaction(force_rollback=True):
        # A change in the accounts renews the plan and clears the question during the person's resume.
        accounts.add(pg, "openai", "Second key", "second-fixture-key")
        pg.execute("UPDATE catalyst_job SET replans=%s WHERE id=%s", (jobs.MAX_REPLANS, job))
        resumed = jobs.action(pg, state.catalyst_registry, state.catalyst_owner, job,
                              {"action_key": "resume", "action": "resume", "expected_version": row["version"]})
        assert resumed["state"] == "queued"
        assert pg.execute("SELECT replans FROM catalyst_job WHERE id=%s", (job,)).fetchone() == (0,)
    answer_offer(client, pg, "wait")
    jobs.signed_in(pg, "other", ["claude-code"])
    jobs.signed_in(pg, state.catalyst_owner, ["codex"])
    assert pg.execute("SELECT retry_at>now() FROM catalyst_job").fetchone() == (True,)
    account = {"state": "signed_in", "label": None}
    monkeypatch.setattr(providers, "listing", lambda env, refresh: {"providers": [
        {"id": "claude", "name": "Claude", "installed": True, "account": account}]})
    providers_url = "/api/v1/chat/providers"
    client.get(providers_url + "?refresh=true").raise_for_status()
    assert pg.execute("SELECT retry_at>now() FROM catalyst_job").fetchone() == (True,)
    for refused in (True, False):
        account["state"] = "signed_out"
        client.get(providers_url).raise_for_status()
        account["state"] = "signed_in"
        client.get(providers_url).raise_for_status()        # also seen from News, without refresh
        assert pg.execute("SELECT retry_at<=now() FROM catalyst_job").fetchone() == (True,)
        assert the_job(client, pg)[1]["proposal"]["signed_in"]
        limit["limited"] = refused
        run(client, rounds=4)
        if refused:
            retry, proposal = pg.execute("SELECT retry_at,proposal FROM catalyst_job").fetchone()
            assert proposal["switch"] == "provider_refused" and not proposal.get("signed_in")
            client.get(providers_url + "?refresh=true").raise_for_status()
            same, = pg.execute("SELECT retry_at=%s AND retry_at>now() FROM catalyst_job", (retry,)).fetchone()
            assert same
    assert [c for c, _, _ in calls] == ["claude-code"] * 4


def test_a_client_without_a_login_is_tried_once_per_job(compare, pg, monkeypatch):
    """Claude Code has no login: it is remembered for the whole job, not tried again on the reviewer step."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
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
    # no second model is connected: the reviewer is refused before its turn, not run and rejected afterwards
    reason, = pg.execute("SELECT reason FROM catalyst_step WHERE step='reviewer'").fetchone()
    assert reason == "independence_unavailable" and [c for c, _, _ in calls] == ["claude-code"]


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
    # only the paid key is left for the check: the job asks with its own reason before the paid turn
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_user" and row["proposal"]["switch"] == "independent_review"
    assert [c for c, _, _ in calls] == ["claude-code"]
    answer_offer(client, pg, "confirm")
    run(client, rounds=3)
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api"]
    reviewer, reason = pg.execute("SELECT status, reason FROM catalyst_step WHERE step='reviewer'").fetchone()
    assert (reviewer, reason) == ("completed", None)
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_independent_review_never_sends_a_paid_review_on_the_checked_model(compare, pg, monkeypatch):
    """Only an OpenAI key: the question ran on gpt-5.4-mini, the reviewer's other model has no budget left. The
    review waits for the budget; it is never sent on the same mini model."""
    client, body, calls = compare
    monkeypatch.setattr(executors, "available", lambda client, env=None: "executor_missing")
    keyed(client, pg, cost=30)
    pg.execute("UPDATE maintenance_state SET independent_review=true WHERE id=1")
    answer = client.app.state.catalyst_registry.complete

    def observed(choice, keys, instruction, inputs, parents, attempt):
        text, evidence, tokens = answer(choice, keys, instruction, inputs, parents, attempt)
        return text, ModelEvidence(choice.client, choice.model, choice.model, "observed", evidence.evidence_sha256,
                                   str(attempt), (choice.model,)), tokens

    client.app.state.catalyst_registry.complete = observed
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    assert [c for c, _, _ in calls] == ["codex-api"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] == "waiting_budget"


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
                                                ("usage_limit", "provider_limit", 0),
                                                ("client_error", "provider_failed", 1),
                                                ("exit_1", "provider_failed", 1),
                                                ("killed", "provider_failed", 1)])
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
    assert client.get("/api/v1/chat/agents").json()["catalyst_enabled"] is False
    assert client.put("/api/v1/catalyst/settings", json={"enabled": "no"}).status_code == 400
    client.put("/api/v1/catalyst/settings", json={"enabled": True}).raise_for_status()
    assert client.get("/api/v1/chat/agents").json()["catalyst_enabled"] is True
    assert client.post(URL, json={**body, "client_key": "after-switch"}).status_code == 200


@pytest.mark.parametrize("text, minutes", [("5-hour limit reached ∙ resets 3pm", None),
                                           ("You've hit your usage limit. Try again in 2 hours 30 min.", 150),
                                           ("Claude AI usage limit reached|1767225600", None),
                                           ("Something else went wrong", None)])
def test_the_reset_time_a_client_names_is_read(text, minutes):
    from datetime import datetime, timezone
    now = datetime(2026, 12, 22, 10, 0, tzinfo=timezone.utc)
    at = adapters.reset_time(text, now)
    if minutes is not None:
        assert at == now.replace(hour=12, minute=30)
    elif "3pm" in text:
        assert (at.day, at.hour, at.minute) == (22, 15, 2)      # the named minute and a margin
    elif "|" in text:
        assert at == datetime.fromtimestamp(1767225600, timezone.utc)
    else:
        assert at is None


def test_a_named_time_just_past_means_soon_not_tomorrow():
    """A client names whole minutes: refused again seconds after «3:45 PM», the next try is in a few minutes."""
    from datetime import datetime, timedelta, timezone
    now = datetime(2026, 12, 22, 15, 45, 4, tzinfo=timezone.utc)
    assert adapters.reset_time("Try again at 3:45 PM.", now) == now + timedelta(minutes=2)
    assert adapters.reset_time("Try again at 3:45 PM.", now - timedelta(minutes=5)) == datetime(
        2026, 12, 22, 15, 47, tzinfo=timezone.utc)
    assert adapters.reset_time("resets 9am", now).day == 23
    # «11:59pm» refused again a minute after midnight: soon, not the next night (H4)
    after = datetime(2026, 12, 23, 0, 1, 5, tzinfo=timezone.utc)
    assert adapters.reset_time("resets 11:59pm", after) == after + timedelta(minutes=2)


def observing(client):
    """Claude Code and the keys name the model that answered (independent review can be proven)."""
    answer = client.app.state.catalyst_registry.complete

    def observed(choice, keys, instruction, inputs, parents, attempt):
        text, evidence, tokens = answer(choice, keys, instruction, inputs, parents, attempt)
        return text, ModelEvidence(choice.client, choice.model, choice.model, "observed", evidence.evidence_sha256,
                                   str(attempt), (choice.model,)), tokens

    client.app.state.catalyst_registry.complete = observed


def both_signins(monkeypatch):
    """The owner has Claude Code and Codex signed in (and maybe a key of either provider next to them)."""
    pair = [Connection(tariffs.SIGNIN_ID, "claude-code", "claude-opus-5-5", None, 0, 0, 1),
            Connection(tariffs.SIGNIN_ID, "codex", "gpt-5.5-codex", None, 0, 0, 1)]
    monkeypatch.setattr(tariffs, "signins", lambda conn, env=None: list(pair))


def test_a_role_assigned_to_the_sign_in_waits_for_it_after_continue_on_the_key(compare, pg, monkeypatch):
    """The reviewer is assigned to Claude Code. After «Продолжить на ключе API» the dialectician runs on the key, and
    the reviewer, which has no paid option, waits for the subscription and is tried again (S1)."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    choice = next(c for c in client.get("/api/v1/catalyst/settings").json()["choices"]["reviewer"]
                  if c["client"] == "claude-code")
    client.put("/api/v1/catalyst/settings", json={"roles": {"reviewer": choice}}).raise_for_status()
    limit = limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    answer_offer(client, pg, "confirm")
    run(client, rounds=3)
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_budget" and row["switch"] == "paid"
    assert row["proposal"]["waiting"] == "subscription" and row["proposal"]["switch"] == "provider_limit"
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api"]
    limit["limited"] = False
    due(pg)
    run(client, rounds=3)
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api", "claude-code"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_independent_review_with_only_a_paid_reviewer_asks_its_own_question(compare, pg, monkeypatch):
    """Claude Code answers, independent review is on and only the OpenAI key can check it: the job asks with the
    reason independent_review, never runs the key on its own, and «Подождать» is not an answer (nothing to wait
    for)."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    pg.execute("UPDATE maintenance_state SET independent_review=true WHERE id=1")
    observing(client)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    job, row = the_job(client, pg)
    assert row["state"] == "waiting_user" and row["proposal"]["switch"] == "independent_review"
    assert row["proposal"]["clients"] == ["codex-api"] and [c for c, _, _ in calls] == ["claude-code"]
    with pytest.raises(Refused) as refused:
        answer_offer(client, pg, "wait")
    assert refused.value.code == "invalid_transition"


def test_independent_review_asks_again_after_wait(compare, pg, monkeypatch):
    """«Подождать» on the subscription limit is not consent for a paid check: once the subscription has answered,
    the reviewer asks its own question before the key runs (S2)."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    pg.execute("UPDATE maintenance_state SET independent_review=true WHERE id=1")
    observing(client)
    limit = limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    answer_offer(client, pg, "wait")
    limit["limited"] = False
    due(pg)
    run(client, rounds=3)
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_user" and row["proposal"]["switch"] == "independent_review"
    assert [c for c, _, _ in calls] == ["claude-code", "claude-code"]
    answer_offer(client, pg, "confirm")
    run(client, rounds=3)
    assert [c for c, _, _ in calls] == ["claude-code", "claude-code", "codex-api"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_with_claude_code_and_codex_the_review_says_codex_does_not_name_its_model(compare, pg, monkeypatch):
    """Independent review with Claude Code and Codex and no key: Codex is the second model but cannot be confirmed,
    so the reviewer is refused with that reason, not «no second model» (S7)."""
    client, body, calls = compare
    both_signins(monkeypatch)
    pg.execute("UPDATE maintenance_state SET independent_review=true WHERE id=1")
    observing(client)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    reason, = pg.execute("SELECT reason FROM catalyst_step WHERE step='reviewer'").fetchone()
    assert reason == "independence_codex" and [c for c, _, _ in calls] == ["claude-code"]


def test_two_subscriptions_wait_for_the_earliest_reset(compare, pg, monkeypatch):
    """Claude Code resets in an hour, Codex in three days: «Подождать» tries again in an hour (S6)."""
    client, body, calls = compare
    both_signins(monkeypatch)
    accounts.add(pg, "claude", "Work key", "fake-anthropic-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 10}).raise_for_status()
    registry = client.app.state.catalyst_registry
    answer = registry.complete
    texts = {"claude-code": "You've hit your usage limit. Try again in 1 hour.",
             "codex": "You've hit your usage limit. Try again in 3 days 2 hours."}

    def resets(choice, keys, instruction, inputs, parents, attempt):
        if choice.client in texts:
            calls.append((choice.client, choice.model, keys))
            refused = Refused("provider_limit")
            refused.runs, refused.reset = 0, adapters.reset_time(texts[choice.client])
            raise refused
        return answer(choice, keys, instruction, inputs, parents, attempt)

    registry.complete = resets
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    _, row = the_job(client, pg)
    assert [c for c, _, _ in calls] == ["claude-code", "codex"]
    assert row["state"] == "waiting_budget" and row["proposal"]["clients"] == ["claude-api"]
    answer_offer(client, pg, "wait")
    delay, = pg.execute("SELECT round(extract(epoch FROM retry_at-now())/60) FROM catalyst_job").fetchone()
    assert delay == 60


def test_a_reset_after_the_deadline_keeps_a_free_try_even_after_time_offline(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    registry = client.app.state.catalyst_registry
    answer = registry.complete

    def weekly(choice, keys, instruction, inputs, parents, attempt):
        if choice.client == "claude-code":
            calls.append((choice.client, choice.model, keys))
            refused = Refused("provider_limit")
            refused.runs, refused.reset = 0, adapters.reset_time("Try again in 3 days 4 hours")
            raise refused
        return answer(choice, keys, instruction, inputs, parents, attempt)

    registry.complete = weekly
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    _, row = the_job(client, pg)
    assert not row["proposal"].get("late") and row["proposal"]["clients"] == ["codex-api"]
    retry, deadline = pg.execute("SELECT retry_at, deadline FROM catalyst_job").fetchone()
    assert (deadline - retry).days >= 1 and row["proposal"]["retry"] == int(retry.timestamp())
    pg.execute("UPDATE catalyst_job SET deadline=now(), retry_at=now()")
    registry.complete = answer
    run(client, rounds=4)
    _, row = the_job(client, pg)
    assert row["state"] in ("completed", "partial") and [c for c, _, _ in calls] == ["claude-code"] * 3


def test_temporary_failures_are_counted_per_step_and_a_success_starts_again(compare, pg, monkeypatch):
    """Two time-outs on the dialectician, then its answer; a time-out on the reviewer is still tried again by
    itself, not asked about or failed (S4)."""
    client, body, calls = compare
    signin(monkeypatch)
    registry = client.app.state.catalyst_registry
    answer = registry.complete
    plan = {"dialectician": ["timeout", "timeout", "ok"], "reviewer": ["timeout", "ok"]}
    steps = []

    def flaky(choice, keys, instruction, inputs, parents, attempt):
        step = "reviewer" if parents else "dialectician"
        calls.append((choice.client, choice.model, keys))
        steps.append(step)
        if (plan[step].pop(0) if plan[step] else "ok") == "timeout":
            refused = Refused("provider_timeout")
            refused.runs = 1
            raise refused
        return answer(choice, keys, instruction, inputs, parents, attempt)

    registry.complete = flaky
    client.post(URL, json=body).raise_for_status()
    for _ in range(16):
        run(client, rounds=1)
        _, row = the_job(client, pg)
        if row["state"] in ("completed", "partial"):
            break
        assert row["state"] in ("running", "queued", "waiting_budget")     # never asked, never failed
        if row["state"] == "waiting_budget":
            assert row["proposal"]["waiting"] == "retry"
            due(pg)
    assert steps == ["dialectician"] * 3 + ["reviewer"] * 2
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_a_lowered_api_budget_does_not_hold_back_claude_code(compare, pg, monkeypatch):
    """A paid turn was spent, then the API budget is set to 0: Claude Code costs nothing and still runs (S3)."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    limit = limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    answer_offer(client, pg, "confirm")
    run(client, rounds=4)
    limit["limited"] = False
    client.put("/api/v1/catalyst/settings", json={"cost": 0}).raise_for_status()
    client.post(URL, json={**body, "client_key": "after-budget"}).raise_for_status()
    run(client, rounds=4)
    assert [c for c, _, _ in calls][-2:] == ["claude-code", "claude-code"]
    assert {s for s, in pg.execute("SELECT state FROM catalyst_job").fetchall()} <= {"completed", "partial"}


def test_a_chosen_claude_code_whose_program_is_missing_still_asks(compare, pg, monkeypatch):
    """The owner chose Claude Code in Settings and its program disappeared: the job does not go to the key without
    the question (S8)."""
    client, body, calls = compare
    monkeypatch.setattr(executors, "available", lambda client, env=None: "executor_missing")
    pg.execute("UPDATE maintenance_state SET linker='claude-code:claude-opus-5-5' WHERE id=1")
    keyed(client, pg)
    limited(client, calls, "provider_refused")      # the turn of a missing program is refused before it starts
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_user" and row["proposal"]["switch"] == "provider_refused"
    assert [c for c, _, _ in calls] == ["claude-code"]


def test_a_stored_role_assignment_that_went_stale_is_not_consent_and_does_not_block_settings(compare, pg, monkeypatch):
    """The reviewer was assigned to Claude Code on an older keeper model and the dialectician to a key model that is
    no longer offered: the sign-in assignment follows the keeper's model, the stale key assignment counts as not
    assigned (the owner's order, no consent for the key), and other settings can still be saved (H1)."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    stale = {"reviewer": {"id": tariffs.SIGNIN_ID, "client": "claude-code", "model": "claude-opus-4-1", "effort": None},
             "dialectician": {"id": "gone", "client": "codex-api", "model": "gpt-4-old", "effort": None}}
    pg.execute("UPDATE catalyst_settings SET policy=policy || jsonb_build_object('roles', %s::jsonb)",
               (json.dumps(stale),))
    saved = client.put("/api/v1/catalyst/settings", json={"cost": 500, "roles": stale})
    assert saved.status_code == 200, saved.text
    assert saved.json()["roles"] == {"reviewer": stale["reviewer"]}     # the stale key assignment is dropped
    pg.execute("UPDATE catalyst_settings SET policy=policy || jsonb_build_object('roles', %s::jsonb)",
               (json.dumps(stale),))
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=3)
    assert [c for c, _, _ in calls] == ["claude-code", "claude-code"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def paid(calls):
    return [c for c, _, _ in calls if c in ("codex-api", "claude-api")]


# The CONSENT rule: a job spends on a key only after an answer that named this key and price, or without a question
# when it never asked, never lost a sign-in, and the order puts the key first (or no sign-in is connected).
# moment the connections change × what changes → the state the job reaches, its switch, the keys it paid for
# (a number: so many paid calls on any key)
CONSENT = [
    # moment           event            state             switch  paid calls
    ("question",      "add_key",       "waiting_user",   "ask",  []),
    ("question",      "price",         "waiting_budget", "ask",  []),
    ("question",      "order",         "waiting_budget", None,   []),
    ("after_paid",    "replace_key",   "waiting_user",   "ask",  []),
    ("after_paid",    "same_provider", "waiting_budget", "ask",  []),
    ("after_paid",    "price",         "waiting_budget", "ask",  []),
    ("after_paid",    "add_key",       "done",           "paid", ["codex-api", "codex-api"]),
    ("after_wait",    "remove_key",    "waiting_budget", "wait", []),
    # a Claude key hides the Claude Code sign-in: nothing is left to wait for, so the job asks again
    ("after_wait",    "add_key",       "waiting_user",   "wait", []),
    ("no_signin",     "none",          "done",           None,   ["codex-api", "codex-api"]),
    ("between_steps", "add_key",       "done",           None,   2),
    ("during_step",   "add_key",       "done",           None,   2),
    ("during_step",   "limits",        "done",           None,   ["codex-api", "codex-api"]),
]


@pytest.mark.parametrize("moment, event, end, switch, spent", CONSENT)
def test_the_consent_rule_over_connection_changes(compare, pg, monkeypatch, moment, event, end, switch, spent):
    client, body, calls = compare
    signed = moment not in ("no_signin", "between_steps", "during_step")
    if signed:
        signin(monkeypatch)
        limited(client, calls)
    key = accounts.add(pg, "openai", "Work key", "fake-openai-key")
    client.put("/api/v1/catalyst/settings", json={"cost": 1000, "tokens": 100000, "calls": 10}).raise_for_status()

    def happen():
        if event == "add_key":
            accounts.add(pg, "claude", "Another key", "another-fixture-key")
        elif event == "replace_key":
            accounts.remove(pg, "openai", key)
            accounts.add(pg, "claude", "Another key", "another-fixture-key")
        elif event == "same_provider":
            accounts.add(pg, "openai", "Second work key", "second-openai-key")
        elif event == "remove_key":
            accounts.remove(pg, "openai", key)
        elif event == "price":
            # the price table now asks ten times more than the answer named
            for model, (given, made, url) in list(tariffs.OPENAI.items()):
                monkeypatch.setitem(tariffs.OPENAI, model, (given * 10, made * 10, url))
                monkeypatch.setitem(tariffs.RATES, model, (given * 10, made * 10, url))
        elif event == "order":
            order = client.get("/api/v1/catalyst/settings").json()["order"]
            first = ["codex-api", *[c for c in order if c != "codex-api"]]
            client.put("/api/v1/catalyst/settings", json={"order": first}).raise_for_status()
        elif event == "limits":
            client.put("/api/v1/catalyst/settings", json={"cost": 2000, "calls": 12}).raise_for_status()

    if moment == "during_step":
        registry = client.app.state.catalyst_registry
        answer, once = registry.complete, []

        def transport(choice, keys, instruction, inputs, parents, attempt):
            if not once:
                once.append(True)
                happen()        # while the paid step runs
            return answer(choice, keys, instruction, inputs, parents, attempt)
        registry.complete = transport
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=1 if moment == "between_steps" else 3)
    if moment in ("after_paid", "after_wait"):
        answer_offer(client, pg, "confirm" if moment == "after_paid" else "wait")
    if moment != "during_step":
        happen()
    if moment == "question" and event == "price":
        job, version, proposal = pg.execute("SELECT id,version,proposal FROM catalyst_job").fetchone()
        state = client.app.state
        with pytest.raises(Refused) as exc:
            jobs.action(pg, state.catalyst_registry, state.catalyst_owner, job,
                        {"action_key": "old", "expected_version": version, "action": "confirm",
                         "proposal_id": proposal["id"]})
        assert exc.value.code in ("scope_changed", "settings_changed")
    the_job(client, pg)          # the page reads the job once after the change
    if moment == "after_wait":
        due(pg)
    run(client, rounds=4)
    state, now = pg.execute("SELECT state,switch FROM catalyst_job").fetchone()
    assert (state in ("completed", "partial") if end == "done" else state == end), state
    assert now == switch
    if isinstance(spent, int):
        assert len(paid(calls)) == spent
    else:
        assert paid(calls) == spent
    if moment == "after_paid" and event in ("same_provider", "price"):
        question = the_job(client, pg)[1]["proposal"]
        assert question["switch"] == "key_changed" and question["waiting"] == "subscription"
    if (moment, event) == ("after_wait", "add_key"):
        question = the_job(client, pg)[1]["proposal"]
        assert question["switch"] == "key_changed" and question["clients"]


def test_with_two_claude_code_models_a_role_runs_on_the_one_assigned(compare, pg, monkeypatch):
    """Independent review on with the keeper on Claude Code Opus and the reviewer on Claude Code Sonnet: the
    dialectician assigned to Sonnet runs on Sonnet, and Settings keep that exact choice (round 5, item 2)."""
    client, body, calls = compare
    signin(monkeypatch)
    pg.execute("UPDATE maintenance_state SET independent_review=true, linker='claude-code:claude-opus-5-5', "
               "reviewer='claude-code:claude-sonnet-5-5' WHERE id=1")
    options = client.get("/api/v1/catalyst/settings").json()["choices"]["dialectician"]
    sonnet = next(c for c in options if c["client"] == "claude-code" and c["model"] == "claude-sonnet-5-5")
    assert any(c["client"] == "claude-code" and c["model"] == "claude-opus-5-5" for c in options)
    saved = client.put("/api/v1/catalyst/settings", json={"roles": {"dialectician": sonnet}})
    assert saved.status_code == 200, saved.text
    assert saved.json()["roles"]["dialectician"] == sonnet
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=1)
    assert calls[0][:2] == ("claude-code", "claude-sonnet-5-5")


def test_a_stale_role_assignment_does_not_stop_a_deep_revision_or_a_running_step(compare, pg, monkeypatch):
    """A stored assignment that names no connection is left out of the revision's method and of the settings
    revision: raising the budget keeps the revision's method, and the stop switch does not fence running steps
    (round 5, item 3)."""
    from dataclasses import asdict

    from amemo.catalyst.revision import passes

    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    registry, owner = client.app.state.catalyst_registry, client.app.state.catalyst_owner
    stale = {"verifier": {"id": "gone", "client": "codex-api", "model": "gpt-4-old", "effort": None}}
    pg.execute("UPDATE catalyst_settings SET policy=policy || jsonb_build_object('roles', %s::jsonb)",
               (json.dumps(stale),))
    choices = [asdict(c) for c in tariffs.candidates(pg)]
    before = passes.method(pg, owner, registry, resources.settings(pg, owner), choices)
    client.put("/api/v1/catalyst/settings", json={"cost": 2000}).raise_for_status()
    assert passes.method(pg, owner, registry, resources.settings(pg, owner), choices) == before
    pg.execute("UPDATE catalyst_settings SET policy=policy || jsonb_build_object('roles', %s::jsonb)",
               (json.dumps(stale),))
    revision, = pg.execute("SELECT revision FROM catalyst_settings").fetchone()
    client.put("/api/v1/catalyst/settings", json={"enabled": False}).raise_for_status()
    assert pg.execute("SELECT revision FROM catalyst_settings").fetchone()[0] == revision


def test_after_continue_on_the_key_a_recovered_time_out_keeps_claude_code(compare, pg, monkeypatch):
    """The dialectician's Claude Code timed out once and then answered. The person later chose the key for this job:
    the reviewer still runs on Claude Code, since that client works again (round 5, item 4)."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    registry = client.app.state.catalyst_registry
    answer = registry.complete
    plan = ["timeout"]

    def flaky(choice, keys, instruction, inputs, parents, attempt):
        if not parents and choice.client == "claude-code" and plan:
            plan.pop()
            calls.append((choice.client, choice.model, keys))
            refused = Refused("provider_timeout")
            refused.runs = 1
            raise refused
        return answer(choice, keys, instruction, inputs, parents, attempt)

    registry.complete = flaky
    client.post(URL, json=body).raise_for_status()
    for _ in range(6):
        run(client, rounds=1)
        if pg.execute("SELECT 1 FROM catalyst_step WHERE step='dialectician' AND status='completed'").fetchone():
            break
        due(pg)
    pg.execute("UPDATE catalyst_job SET switch='paid'")
    run(client, rounds=2)
    assert [c for c, _, _ in calls] == ["claude-code", "claude-code", "claude-code"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")


def test_a_connected_key_with_no_budget_is_not_offered_while_waiting(compare, pg, monkeypatch):
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg, cost=0)
    limited(client, calls)
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_budget" and row["proposal"]["clients"] == []
    edited = body["context"]["scope"]["atoms"][1]
    records.commit(pg, [records.Item("atom", {"kind": "note", "label": {"en": "Evening"},
                   "body": {"en": "other text, edited"}, "basis": "assumed"}, record_id=edited)], agent="person:ann")
    _, renewed = the_job(client, pg)
    assert renewed["proposal"]["id"] != row["proposal"]["id"]
    assert renewed["proposal"]["clients"] == []


def test_a_wait_with_a_known_reset_still_offers_the_key_after_an_edit(compare, pg, monkeypatch):
    """«Подождать» with a reset days away: an edit of a note keeps the time of the next try and the count of
    waits, and the question names the key and its price at once, so «continue» finishes the job."""
    client, body, calls = compare
    signin(monkeypatch)
    keyed(client, pg)
    registry = client.app.state.catalyst_registry
    answer = registry.complete

    def transport(choice, keys, instruction, inputs, parents, attempt):
        if choice.client == "claude-code":
            calls.append((choice.client, choice.model, keys))
            refused = Refused("provider_limit")
            refused.runs, refused.reset = 0, adapters.reset_time("You've hit your usage limit. Try again in 2 hours.")
            raise refused
        return answer(choice, keys, instruction, inputs, parents, attempt)

    registry.complete = transport
    client.post(URL, json=body).raise_for_status()
    run(client, rounds=2)
    answer_offer(client, pg, "wait")
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_budget" and row["proposal"]["retry"]
    before = pg.execute("SELECT retry_at,waits FROM catalyst_job").fetchone()
    edited = body["context"]["scope"]["atoms"][1]
    records.commit(pg, [records.Item("atom", {"kind": "note", "label": {"en": "Evening"},
                   "body": {"en": "other text, edited"}, "basis": "assumed"}, record_id=edited)], agent="person:ann")
    _, row = the_job(client, pg)
    assert row["state"] == "waiting_budget" and row["proposal"]["clients"] == ["codex-api"]
    assert row["proposal"]["cost"] == max(c.cost for c in tariffs.candidates(pg) if c.client == "codex-api")
    assert pg.execute("SELECT retry_at,waits FROM catalyst_job").fetchone() == before
    answer_offer(client, pg, "confirm")
    run(client, rounds=4)
    # each step is paid once on the key, Claude Code is not tried again
    assert [c for c, _, _ in calls] == ["claude-code", "codex-api", "codex-api"]
    assert pg.execute("SELECT state FROM catalyst_job").fetchone()[0] in ("completed", "partial")
