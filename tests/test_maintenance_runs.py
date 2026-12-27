"""Singleton lease, checkpoint, run rows and one-run credentials of the background pass (migration 0015)."""
from datetime import datetime, timedelta, timezone

import pytest

from amemo import db
from amemo.maintenance import runs, scan
from conftest import app_connect


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


@pytest.fixture
def other(kb, dsn):
    conn = app_connect(dsn, autocommit=True)
    yield conn
    conn.close()


def linker(conn, end=None, **kw):
    return runs.start(conn, role="linker", client="claude-code", requested="claude-opus-5-5", interval_end=end, **kw)


def scanned(conn, run):
    """Page through the (empty) window as the linker's tool calls would."""
    assert scan.changed(conn, runs.principal(conn, runs.issue_credential(conn, run)), limit=200)["complete"]
    return run


def test_state_defaults_off_unpaused_with_backfill_checkpoint(kb):
    st = runs.state(kb)
    assert st["enabled"] is False and st["paused"] is False and st["checkpoint"] is None
    assert st["last_result"] is None and st["last_reasons"] == []


def test_lease_is_singleton_across_connections(kb, other):
    with runs.lease(kb, holder="host-a") as got_a:
        assert got_a
        with runs.lease(other, holder="host-b") as got_b:
            assert not got_b
    with runs.lease(other, holder="host-b") as got_b:
        assert got_b


def test_live_row_lease_blocks_even_without_advisory_lock(kb):
    runs.force_holder(kb, "other-machine", until=datetime.now(timezone.utc) + timedelta(minutes=5))
    with runs.lease(kb, holder="host-a") as got:
        assert not got


def test_expired_lease_is_taken_over_and_interrupted_runs_fail(kb):
    stuck = linker(kb, end=datetime(2026, 12, 4, tzinfo=timezone.utc))
    secret = runs.issue_credential(kb, stuck)
    runs.force_holder(kb, "dead-host", until=datetime.now(timezone.utc) - timedelta(seconds=1))
    with runs.lease(kb, holder="host-a") as got:
        assert got
    row = runs.get(kb, stuck)
    assert row["state"] == "failed" and row["reason"] == "interrupted"
    assert runs.principal(kb, secret) is None
    assert runs.state(kb)["checkpoint"] is None


def test_checkpoint_moves_only_on_completed_linker_and_is_atomic(kb):
    end = datetime(2026, 12, 4, 3, 30, tzinfo=timezone.utc)
    run = linker(kb, end=end)
    runs.finish(kb, run, state="failed", reason="timeout")
    assert runs.state(kb)["checkpoint"] is None
    run = runs.start(kb, role="reviewer", client="codex", requested="gpt-5.5-codex", interval_end=end)
    runs.finish(kb, run, state="done")
    assert runs.state(kb)["checkpoint"] is None             # a reviewer never moves the checkpoint
    run = scanned(kb, linker(kb, end=end))
    runs.finish(kb, run, state="done")
    st = runs.state(kb)
    assert st["checkpoint"] == end and st["last_success"] is not None


def test_checkpoint_never_moves_backwards(kb):
    late, early = (datetime(2026, 12, d, tzinfo=timezone.utc) for d in (4, 3))
    runs.finish(kb, scanned(kb, linker(kb, end=late)), state="done")
    runs.finish(kb, scanned(kb, linker(kb, end=early)), state="done")
    assert runs.state(kb)["checkpoint"] == late


def test_finish_is_once(kb):
    run = linker(kb)
    runs.finish(kb, run, state="done")
    with pytest.raises(runs.RunClosed):
        runs.finish(kb, run, state="failed", reason="timeout")


def test_credential_is_hashed_role_bound_and_revoked(kb):
    run = runs.start(kb, role="linker", client="codex", requested="gpt-5.5-codex", interval_end=None)
    secret = runs.issue_credential(kb, run)
    assert secret.startswith("amr_")
    stored = kb.execute("SELECT hash FROM run_credential WHERE run_id = %s", (run,)).fetchone()[0]
    assert secret not in stored and stored.startswith("sha256:")
    p = runs.principal(kb, secret)
    assert p.role == "linker" and p.run_id == run and p.agent == "model:codex"
    assert p.model is None and p.model_source == "unknown"   # observed only after the process completes
    runs.finish(kb, run, state="done")
    assert runs.principal(kb, secret) is None


def test_expired_credential_grants_nothing(kb):
    run = linker(kb)
    secret = runs.issue_credential(kb, run, ttl=timedelta(seconds=-1))
    assert runs.principal(kb, secret) is None


def test_credential_lifetime_is_bounded(kb):
    run = linker(kb)
    runs.issue_credential(kb, run, ttl=timedelta(days=30))
    left = kb.execute("SELECT expires_at - now() FROM run_credential WHERE run_id = %s", (run,)).fetchone()[0]
    assert left <= runs.CREDENTIAL_MAX


def test_garbage_and_static_tokens_are_not_run_principals(kb):
    assert runs.principal(kb, "") is None
    assert runs.principal(kb, "amr_nonexistent") is None
    assert runs.principal(kb, "amt_static_service_token") is None


def test_evidence_is_recorded_on_the_running_run(kb):
    from types import SimpleNamespace
    run = linker(kb)
    ev = SimpleNamespace(model="claude-opus-5-5", source="observed", evidence_sha256="a" * 64)
    runs.record_evidence(kb, run, ev)
    row = runs.get(kb, run)
    assert row["observed_model"] == "claude-opus-5-5" and row["model_source"] == "observed"


def test_skipped_run_records_reason(kb):
    run = runs.start(kb, role="reviewer", client="codex", requested="gpt-5.5-codex", interval_end=None)
    runs.finish(kb, run, state="skipped", reason="executor_missing")
    row = runs.get(kb, run)
    assert row["state"] == "skipped" and row["reason"] == "executor_missing" and row["finished_at"]


def test_the_first_agent_turns_the_work_on_unless_the_person_turned_it_off(kb):
    opus, sonnet = "claude-code:claude-opus-5-5", "claude-code:claude-sonnet-5-5"
    assert not runs.set_executor(kb, "reviewer", sonnet)["enabled"]
    assert runs.set_executor(kb, "linker", opus)["enabled"]
    runs.set_flags(kb, enabled=False)
    assert not runs.set_executor(kb, "linker", sonnet)["enabled"]        # another one is not the first
    runs.set_executor(kb, "linker", None)
    assert not runs.set_executor(kb, "linker", opus)["enabled"]          # off by hand stays off


def test_a_wish_to_stop_lives_as_long_as_the_pass(kb, other):
    runs.ask_stop(kb)
    assert not runs.stop_asked(kb)                                       # nothing runs
    with runs.lease(kb, holder="host-a"):
        runs.ask_stop(other)
        assert runs.stop_asked(kb)
    with runs.lease(kb, holder="host-a"):
        assert not runs.stop_asked(kb)


def test_flags_and_result(kb):
    runs.set_flags(kb, enabled=True)
    runs.set_flags(kb, paused=True)
    runs.set_result(kb, "paused", ["paused_by_owner"])
    st = runs.state(kb)
    assert st["enabled"] and st["paused"] and st["last_result"] == "paused"
    assert st["last_reasons"] == ["paused_by_owner"] and st["last_run_at"] is not None
    with pytest.raises(ValueError):
        runs.set_flags(kb, checkpoint=None)


def test_recent_runs_never_expose_credentials(kb):
    run = linker(kb)
    runs.issue_credential(kb, run)
    rows = runs.recent(kb, limit=10)
    assert rows[0]["id"] == run
    assert not any("hash" in r or "secret" in r for r in rows)


@pytest.mark.parametrize("first", ["from amemo.check import Proposal", "from amemo.catalyst import scope"])
def test_check_and_scope_import_independently_on_cold_start(first):
    import subprocess
    import sys

    subprocess.run([sys.executable, "-c", first + "\nfrom amemo.check import Proposal\n"
                    "from amemo.maintenance.runs import start\nfrom amemo.catalyst.scope import run_operation"],
                   check=True)
