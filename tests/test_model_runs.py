"""The journal of what Catalyst's work costs (0091): who writes a row, what is in it and what never is."""
import contextlib
import json
import time
import uuid
from datetime import timedelta

import pytest

from amemo import db
from amemo.agents import accounts, chat, usage
from amemo.catalyst import adapters, dispatch, jobs, limits, prices, resources, spending, tariffs
from amemo.maintenance import responses, runs
from amemo.maintenance.executors import Result, Usage
from test_agent_chat import PROFILE, client, start  # noqa: F401 — client is a fixture
from test_catalyst_jobs import BODY
from test_keeper_clients import MODEL, mock_openai, request
from test_maintenance_runner import SAME_CLI, FakeExecutors, FakeStore, Spawner, go, kb  # noqa: F401 — kb is a fixture

SAID = Usage(100, 20, 300, 40, 10, hour=20)
OWNER = "base/person:ann"


def rows(conn, columns):
    return conn.execute(f"SELECT {columns} FROM model_run ORDER BY started_at, id").fetchall()


# ---------- prices ----------

def test_a_run_is_weighed_by_its_own_list_price_or_not_at_all():
    # 100 fresh, 20 written for an hour, 300 read and 40 out on Opus 5.5: 400 + 160 + 60 + 800 millionths
    assert prices.weight(SAID, "claude-opus-5-5") == 1420
    assert prices.weight(Usage(100, 0, 0, 10), "openai/gpt-5.4-2026-03-05") == 400
    assert prices.weight(Usage(1, 0, 0, 1, listed=77), "unknown-model-1") == 77      # Claude Code named it itself
    assert prices.weight(SAID, "unknown-model-1") is None and prices.weight(None, "gpt-5.4") is None


def test_both_price_tables_agree():
    from amemo.maintenance import attest

    for model, (fresh, out, _) in tariffs.RATES.items():
        row = prices.LIST[attest.family(model)]
        assert (row[0] * 100, row[-1] * 100) == (fresh, out), model


# ---------- the chat ----------

def ask(pg, complete):
    return chat.respond(pg, login="test", owner="person:ann", slot="linker", profile=PROFILE, key=uuid.uuid4(),
                        question="Where is TOP-SECRET?", complete=complete)


def test_a_failed_exchange_keeps_its_costs_and_no_words(client, pg):  # noqa: F811
    start(client)

    def fails(name, model, prompt, env):
        spending.note(name, model, spending.now(), Result("failed", "client_error: TOP-SECRET", usage=SAID))
        raise chat.ChatError(503, "client_error", "failed")

    with pytest.raises(chat.ChatError):
        ask(pg, fails)
    assert pg.execute("SELECT answer, answered_at FROM agent_chat_turn").fetchall() == [("", None)]
    assert rows(pg, "purpose, state, reason, input, cache_write, cache_read, output, reasoning, cost_micros") == [
        ("answer", "failed", "client_error", 100, 20, 300, 40, 10, None)]
    assert "TOP-SECRET" not in pg.execute("SELECT model_run::text FROM model_run").fetchone()[0]


def test_a_journal_that_cannot_be_written_never_breaks_the_answer(client, pg):  # noqa: F811
    start(client)
    pg.execute("DROP TABLE model_run")

    def answers(name, model, prompt, env):
        spending.note(name, model, spending.now(), Result("done", None, usage=SAID))
        return "Nowhere."

    assert ask(pg, answers)["answer"] == "Nowhere."


# ---------- the pass ----------

class Counted(Spawner):
    """The scripted client of the pass, which also names its tokens."""

    def __call__(self, argv, **kwargs):
        res = super().__call__(argv, **kwargs)
        return Result(res.state, res.reason, res.stdout, usage=SAID)


def test_a_pass_writes_one_row_for_every_start_also_for_a_failed_one(kb):  # noqa: F811
    go(kb, SAME_CLI, spawn=Counted(kb, {"reviewer": ("failed", "timeout", "")}))
    ids = [r["id"] for r in reversed(runs.recent(kb))]
    assert rows(kb, "purpose, asked, client, model, state, reason, input, items, ref_kind, ref") == [
        ("links", True, "claude-code", "claude-opus-5-5", "done", None, 100, 0, "pass", ids[0]),
        ("links_review", True, "claude-code", "claude-sonnet-5-5", "failed", "timeout", 100, 0, "pass", ids[1])]
    go(kb, SAME_CLI, spawn=Counted(kb, {"linker": ("skipped", "executor_missing", "")}))
    assert len(rows(kb, "id")) == 2                                     # a program that did not start costs nothing


def test_a_pass_on_an_own_key_is_counted_by_the_relay(kb, monkeypatch):  # noqa: F811
    mock_openai(monkeypatch)

    class Relayed(FakeExecutors):
        def available(self, client, env=None):  # noqa: F811
            return None

        def codex_tool_limits(self, cwd, model, base, effort=None):
            return []

    def spawn(argv, *, env, timeout, cwd=None):
        url = next(json.loads(a.split("=", 1)[1]) for a in argv if a.startswith("model_providers.amemo.base_url="))
        request(url, env[responses.TOKEN_ENV])
        return Result("failed", "client_error")                         # Codex says no tokens of a failed turn

    go(kb, {"AMEMO_MAINTAIN_LINKER": f"codex-api:{MODEL}", "OPENAI_API_KEY": "fixture-key"}, spawn=spawn,
       executors=Relayed())
    assert rows(kb, "purpose, client, model, observed, own_key, input, output, cost_micros")[0] == (
        "links", "codex-api", MODEL, True, True, 10, 5, 100)            # 10 × 2.5 + 5 × 15 millionths of a dollar


# ---------- a step of a job ----------

def test_a_step_on_an_own_key_has_its_price_and_never_the_key(pg, dsn, monkeypatch):
    db.prepare(pg)
    account = accounts.add(pg, "claude", "fixture", "sk-ant-test-credential")
    spec = dispatch.Connection(account, "claude-api", "claude-sonnet-5-5", "low", 2, 1024, 1)
    reply = dict(id="response", model=spec.model, type="message", role="assistant", stop_reason="max_tokens",
                 content=[{"type": "text", "text": "cut"}], usage={"input_tokens": 100, "output_tokens": 10})

    class Upstream:
        status = 200

        def __init__(self, host, timeout):
            pass

        def request(self, *args):
            pass

        def getresponse(self):
            return self

        def read(self, size):
            return json.dumps(reply).encode()

        def close(self):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            pass

    monkeypatch.setattr(adapters.http.client, "HTTPSConnection", Upstream)
    reg = dispatch.default_registry()
    reg.register_step("analyze", dispatch.StepType(
        "analyst", "Analyze.", frozenset(), lambda envelope: dispatch.Outcome({"answer": envelope.generate()}), (spec,)))
    reg.register_intent("analyze", lambda s: [dispatch.Step("result", "analyze")])
    resources.configure(pg, OWNER, reg, {"cost": 2, "tokens": 1024, "calls": 1})
    job = jobs.create(pg, reg, OWNER, {**BODY, "intent": "analyze"})["id"]
    jobs.execute(lambda: db.connect(dsn), reg, jobs.claim(pg, reg, OWNER, job, lambda: True), lambda: True)
    # an answer that was cut off is refused, its tokens are paid all the same: 100 × 2 + 10 × 10
    assert rows(pg, "purpose, asked, client, own_key, input, output, cost_micros, state, reason, ref_kind, "
                    "ref::text") == [("other", False, "claude-api", True, 100, 10, 300, "failed", "incomplete_response",
                                      "job", str(job))]
    whole = pg.execute("SELECT model_run::text FROM model_run").fetchone()[0]
    assert "credential" not in whole and "tial" not in whole


# ---------- the runs of the day ----------

def test_a_start_outside_the_jobs_holds_back_only_background_work_on_a_subscription(kb):  # noqa: F811
    policy = resources.DEFAULTS | {"runs": 2, "cost": 2, "tokens": 1024, "calls": 1}
    key = dispatch.Connection("key", "claude-api", "claude-sonnet-5-5", "low", 2, 1024, 1)
    signin = dispatch.Connection("login", "claude-code", "claude-opus-5-5", None, 0, 0, 1)

    def states():
        """A key and a sign-in for a job the person waits for, and the sign-in for a background job."""
        return [resources.available(kb, OWNER, uuid.uuid4(), policy, {}, spec, background=background)
                for spec, background in ((key, False), (signin, False), (signin, True))]

    def start_two(result=Result("done", None, usage=SAID), **kw):
        with spending.journal(kb, asked=True, **kw):
            for _ in range(2):
                spending.note("claude-code", "claude-opus-5-5", spending.now(), result)

    start_two(ref_kind="job", ref=uuid.uuid4())                         # the ledger of the jobs counts these itself
    start_two(Result("failed", "usage_limit"))                          # nothing ran
    assert states() == ["ready", "ready", "ready"]
    start_two()                                                         # two cards, or a question of two runs
    assert states() == ["ready", "ready", "runs_limit"]
    assert kb.execute("SELECT count(*) FROM catalyst_usage").fetchone() == (0,)


def test_only_work_nobody_asked_for_stops_at_the_runs_of_the_day(kb, monkeypatch):  # noqa: F811
    from amemo.catalyst import recovery

    monkeypatch.setattr(recovery, "live", lambda: True)
    monkeypatch.setattr(recovery, "credential_live", lambda *_: True)
    monkeypatch.setitem(resources.DEFAULTS, "runs", 1)
    out, spawn, _ = go(kb, SAME_CLI, scheduled=True)
    assert [c["role"] for c in spawn.seen] == ["linker"]
    assert out["reviewer"] == {"state": "skipped", "reason": "runs_limit"} and out["reasons"] == ["runs_limit"]
    checkpoint = runs.state(kb)["checkpoint"]
    out, spawn, _ = go(kb, SAME_CLI, scheduled=True)
    assert spawn.seen == [] and (out["result"], out["reasons"]) == ("skipped", ["runs_limit"])
    assert runs.state(kb)["checkpoint"] == checkpoint                   # what was not read waits
    out, spawn, _ = go(kb, SAME_CLI)
    assert out["result"] == "done" and len(spawn.seen) == 2


# ---------- the readings of the limit ----------

HOUR_AGO = spending.now() - timedelta(hours=1)


def reading(minute, percent, *, slip=0, state="ok"):
    """What agents.usage says of one weekly window at this minute; slip — seconds the named reset is off."""
    window = {"kind": "week", "percent": percent, "scope": None, "minutes": 10080,
              "resets_at": (HOUR_AGO + timedelta(days=3, seconds=slip)).isoformat()}
    return [{"provider": "claude", "name": "Claude", "client": "claude-code", "state": state, "windows": [window],
             "read_at": (HOUR_AGO + timedelta(minutes=minute)).isoformat()}]


def kept(conn):
    """The percent and the minute of every stored reading."""
    return [(percent, (at - HOUR_AGO) // timedelta(minutes=1)) for percent, at in conn.execute(
        "SELECT percent, read_at FROM limit_reading ORDER BY read_at, id")]


def test_a_level_window_keeps_its_first_and_its_last_reading(kb):  # noqa: F811
    for minute in (0, 5, 10):
        limits.store(kb, reading(minute, 10, slip=minute))              # the same reset, named a little differently
    assert kept(kb) == [(10, 0), (10, 10)]
    limits.store(kb, reading(15, 11))
    limits.store(kb, reading(15, 12))                                   # the cached reading, again
    limits.store(kb, reading(20, 20, state="unavailable"))
    for minute in (25, 30, 35):
        limits.store(kb, reading(minute, 11, slip=3 * 86400))           # a new window
    assert kept(kb) == [(10, 0), (10, 10), (11, 15), (11, 25), (11, 35)]
    kb.execute("DROP TABLE limit_reading")
    limits.store(kb, reading(40, 50))                                   # logged, never raised


def test_a_pass_reads_the_limit_before_its_first_model_and_after_its_last(kb, monkeypatch):  # noqa: F811
    seen, spawn = [], Spawner(kb)

    def summary(env, **_kw):
        seen.append(len(spawn.seen))
        if len(seen) > 2:
            raise OSError("no client")
        return {"providers": reading(len(seen), 10)}

    monkeypatch.setattr(usage, "summary", summary)
    monkeypatch.setattr(usage, "_asked", None)
    go(kb, SAME_CLI)
    assert seen == []                                                   # the person does not follow the limit
    monkeypatch.setattr(usage, "_asked", time.monotonic())
    go(kb, SAME_CLI, spawn=spawn)
    assert seen == [0, 2] and kept(kb) == [(10, 1), (10, 2)]
    out, _, _ = go(kb, SAME_CLI)
    assert out["result"] == "done" and len(seen) == 4                   # a reading that failed stops nothing
    empty = FakeStore()
    empty.reviewable = lambda conn: False
    go(kb, SAME_CLI, store=empty, window=contextlib.nullcontext)
    assert len(seen) == 4                                               # no model, no reading


# ---------- keeping ----------

def test_the_first_write_of_a_day_drops_what_is_too_old(kb):  # noqa: F811
    for days in (89, 91):
        with spending.journal(kb, asked=True):
            spending.note("codex", "gpt-5.4", spending.now(), Result("done", None, usage=SAID))
        kb.execute("UPDATE model_run SET started_at = now() - %s, finished_at = now() - %s WHERE started_at > "
                   "now() - interval '1 day'", (timedelta(days=days),) * 2)
        kb.execute("INSERT INTO limit_reading (id, provider, kind, percent, read_at) VALUES "
                   "(%s, 'claude', 'week', 1, now() - %s)", (spending.uuid7(), timedelta(days=days)))
    for days in (364, 366):
        kb.execute("INSERT INTO catalyst_notice (id, kind, key, answered_at, answer) VALUES "
                   "(%s, 'offer', 'links', now() - %s, 'no')", (spending.uuid7(), timedelta(days=days)))
    with spending.journal(kb, asked=True):
        spending.note("codex", "gpt-5.4", spending.now(), Result("done", None, usage=SAID))
    assert [kb.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
            for table in ("model_run", "limit_reading", "catalyst_notice")] == [2, 1, 1]


def test_a_notice_holds_numbers_and_one_open_row_for_a_key(kb):  # noqa: F811
    import psycopg

    def add(data):
        kb.execute("INSERT INTO catalyst_notice (id, kind, key, data) VALUES (%s, 'offer', 'links', %s)",
                   (spending.uuid7(), json.dumps(data)))

    add({"runs": 40, "kept": 2})
    for data, error in (({"title": "TOP-SECRET"}, psycopg.errors.CheckViolation),
                        ({"runs": 41}, psycopg.errors.UniqueViolation)):
        with pytest.raises(error):
            add(data)
