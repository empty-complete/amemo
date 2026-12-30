"""The Settings-facing MaintenanceStatus contract and its synthetic provider."""
from datetime import datetime, timedelta, timezone

import pytest

from amemo import db
from amemo.maintenance import runs, schedule, status
from test_maintenance_runner import SAME_CLI, FakeExecutors, go

FIELDS = {"enabled", "paused", "allow_clarity", "keeper_writes", "auto_merge", "catalyst_verifies", "verification",
          "tidies", "independent_review", "state", "checkpoint", "last_success",
          "last_run", "publication", "executors", "pending", "schedule", "runs", "when", "week_share", "offers", "held"}


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def st(kb, env=None, tmp=None, **kw):
    env = {"PATH": "/usr/bin", "HOME": str(tmp or "/nonexistent"), "XDG_CONFIG_HOME": str(tmp or "/nonexistent"),
           **(env or {})}
    return status.status(kb, env, executors=kw.pop("executors", FakeExecutors()), windows=False)


def test_fresh_vault_is_off_with_all_fields(kb, tmp_path):
    s = st(kb, tmp=tmp_path)
    assert set(s) == FIELDS
    assert s["state"] == "off" and s["enabled"] is False and s["last_run"] is None and s["runs"] == []
    base = kb.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()[0]
    assert s["schedule"] == {"installed": False, "name": schedule.name_for(base), "platform": "systemd", "error": None}
    assert s["executors"]["linker"] == {"client": "claude-code", "model": "claude-opus-5-5", "effort": None,
                                        "source": "default",
                                        "available": True, "reason": None}
    assert s["independent_review"] is False
    assert s["executors"]["reviewer"]["source"] == "keeper"
    assert s["publication"] == {"enabled": True, "reason": None, "label": None}
    assert (s["when"], s["week_share"], s["offers"], s["held"]) == ("day", 10, True, None)


def test_states_follow_switches_and_lease(kb):
    runs.set_flags(kb, enabled=True)
    assert st(kb)["state"] == "idle"
    runs.force_holder(kb, "h", until=datetime.now(timezone.utc) + timedelta(minutes=5))
    assert st(kb)["state"] == "running"
    runs.force_holder(kb, None, until=None)
    runs.set_flags(kb, paused=True)
    assert st(kb)["state"] == "paused"


def test_last_run_and_runs_after_a_pass(kb):
    runs.set_flags(kb, enabled=True)
    go(kb, SAME_CLI)
    s = st(kb, SAME_CLI)
    assert s["last_run"]["result"] == "done" and s["last_run"]["label"] == "The pass finished."
    assert s["last_success"] and s["checkpoint"]
    reviewer, linker = s["runs"][:2]
    assert linker["role"] == "linker" and linker["model_source"] == "observed"
    assert linker["observed_model"] == "claude-opus-5-5" and linker["label"]
    assert reviewer["role"] == "reviewer" and len(reviewer["evidence_sha256"]) == 64
    assert s["publication"] == {"enabled": True, "reason": None, "label": None}


def test_failed_pass_is_explained(kb):
    from test_maintenance_runner import Spawner
    go(kb, SAME_CLI, spawn=Spawner(kb, {"linker": ("failed", "model_unavailable", "")}))
    s = st(kb, SAME_CLI)
    assert s["last_run"]["result"] == "failed" and "model_unavailable" in s["last_run"]["reasons"]
    assert any("unavailable" in r for r in s["last_run"]["reason_labels"])


def test_status_never_leaks_credentials(kb):
    run = runs.start(kb, role="linker", client="claude-code", requested="claude-opus-5-5", interval_end=None)
    secret = runs.issue_credential(kb, run)
    assert secret not in repr(st(kb)) and "sha256:" not in repr(st(kb))


def test_missing_executor_is_reported(kb):
    s = st(kb, SAME_CLI, executors=FakeExecutors(missing={"claude-code"}))
    assert s["executors"]["linker"]["available"] is False and s["publication"]["reason"] == "executor_missing"


@pytest.mark.parametrize("kind", status.SYNTHETIC)
def test_synthetic_provider_matches_contract(kind):
    s = status.synthetic(kind)
    assert set(s) == FIELDS
    assert s["state"] in ("off", "idle", "running", "paused")
    assert all(isinstance(r["label"], str) and r["label"].isascii() for r in s["runs"])


def test_synthetic_kinds():
    assert set(status.SYNTHETIC) == {"off", "idle", "running", "paused", "waiting", "failed"}
    assert status.synthetic("waiting")["publication"]["reason"] == "model_unattested"
    assert status.synthetic("failed")["last_run"]["result"] == "failed"
    with pytest.raises(ValueError):
        status.synthetic("nope")
