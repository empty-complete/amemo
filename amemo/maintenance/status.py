"""MaintenanceStatus: what Settings, `amemo maintain status --json` and GET /api/v1/maintenance show.

Fields: enabled, paused, state (off | paused | idle | running), checkpoint, last_success, last_run
({started_at, finished_at, result, label, reasons, reason_labels} or null), publication ({enabled, reason, label}),
executors ({linker, reviewer}: {client, model, source, available, reason}), pending ({pending_reason: count}),
schedule ({installed, name, platform}), runs (last ten, newest first, no secrets), independent_review,
when (runs.WHEN), week_share (percent of the weekly limit or null: no ceiling), offers, held ({reason, until} while the
work of the background waits for the reset of the week, or null).
synthetic(kind) returns the same shape without a database, for UI tests.
"""
from __future__ import annotations

import os
from datetime import datetime, timezone

from ..catalyst import ceiling
from . import runner, runs, schedule, verify

RUN_LABELS = {
    ("linker", "done"): "Linker run finished.",
    ("linker", "failed"): "Linker run failed.",
    ("linker", "skipped"): "Linker run skipped.",
    ("linker", "running"): "Linker run in progress.",
    ("reviewer", "done"): "Reviewer run finished.",
    ("reviewer", "failed"): "Reviewer run failed.",
    ("reviewer", "skipped"): "Reviewer run skipped.",
    ("reviewer", "running"): "Reviewer run in progress.",
    ("verifier", "done"): "Review queue run finished.",
    ("verifier", "failed"): "Review queue run failed.",
    ("verifier", "skipped"): "Review queue run skipped.",
    ("verifier", "running"): "Review queue run in progress.",
}
SYNTHETIC = ("off", "idle", "running", "paused", "waiting", "failed")


def _iso(value) -> str | None:
    return value.isoformat() if isinstance(value, datetime) else value


def _run_view(row: dict) -> dict:
    return {"id": str(row["id"]), "role": row["role"], "client": row["client"],
            "requested_model": row["requested_model"], "observed_model": row["observed_model"],
            "model_source": row["model_source"], "evidence_sha256": row["evidence_sha256"],
            "flags": list(row["flags"] or []), "state": row["state"], "reason": row["reason"],
            "label": RUN_LABELS.get((row["role"], row["state"]), row["state"]),
            "started_at": _iso(row["started_at"]), "finished_at": _iso(row["finished_at"]),
            "seen": row.get("scan_seen") or 0}


def _pending(conn) -> dict:
    if conn.execute("SELECT to_regclass('link_proposal')").fetchone()[0] is None:
        return {}
    from .. import link_review
    rows = conn.execute("SELECT coalesce(pending_reason, 'none'), count(*) FROM link_proposal p "
                        f"WHERE state='pending' AND {link_review.in_use_sql('p')} "
                        f"AND {link_review.visible_proposal()} GROUP BY 1").fetchall()
    return {reason: n for reason, n in rows}


def _publication(pub: dict) -> dict:
    return {**pub, "label": runner.reason_label(pub["reason"]) if pub["reason"] else None}


def _last_run(st: dict) -> dict | None:
    if st["last_result"] is None:
        return None
    reasons = list(st["last_reasons"] or [])
    return {"started_at": _iso(st["last_started_at"]), "finished_at": _iso(st["last_run_at"]), "result": st["last_result"],
            "label": runner.label({"result": st["last_result"]}), "reasons": reasons,
            "reason_labels": [runner.reason_label(r) for r in reasons]}


def _vault(conn) -> str | None:
    row = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
    return row[0] if row else None


def _state(st: dict) -> str:
    now = datetime.now(timezone.utc)
    if st["holder"] and st["held_until"] and st["held_until"] > now:
        return "running"
    if st["paused"]:
        return "paused"
    return "idle" if st["enabled"] else "off"


def _held(conn, st: dict, linker) -> dict | None:
    """Why the passes nobody asks for wait now, and until when."""
    if not st["enabled"] or st["run_when"] == "button" or linker.problem is not None:
        return None
    held = ceiling.held(conn, linker.client, linker.model)
    return held and {**held, "until": _iso(held["until"])}


def status(conn, env, *, executors=None, windows: bool | None = None, config: str | None = None,
           present=None) -> dict:
    windows = os.name == "nt" if windows is None else windows
    st = runs.state(conn)
    from ..agents import accounts

    roles = runner.configured(conn, accounts.effective(conn, env), executors=executors, st=st)
    recent = runs.recent(conn, limit=10)
    return {
        "enabled": st["enabled"], "paused": st["paused"], "allow_clarity": st["allow_clarity"],
        "keeper_writes": st.get("keeper_writes", True),
        "auto_merge": st.get("auto_merge", False),
        "catalyst_verifies": st.get("catalyst_verifies", False),
        "tidies": st.get("tidies", False),
        "verification": verify.progress(conn),
        "when": st["run_when"], "week_share": st["week_share"], "offers": st["offers"],
        "held": _held(conn, st, roles["linker"]),
        "independent_review": st["independent_review"], "state": _state(st),
        "checkpoint": _iso(st["checkpoint"]), "last_success": _iso(st["last_success"]),
        "last_run": _last_run(st),
        "publication": _publication(runner.publication(roles, executors=executors,
                                                       independent=bool(st["independent_review"]))),
        "executors": {k: v.to_json() for k, v in roles.items()},
        "pending": _pending(conn),
        "schedule": {**schedule.status(env, windows=windows, vault=_vault(conn), config=config,
                                                present=present), "error": st.get("schedule_error")},
        "runs": [_run_view(r) for r in recent],
    }


# --- synthetic provider for UI tests ---

def _synthetic_run(role, state, model, source, reason=None, minute=0):
    t = f"2026-12-04T03:{30 + minute:02d}:00+00:00"
    return {"id": f"0193a000-0000-7000-8000-00000000000{minute}", "role": role,
            "client": "claude-code" if role == "linker" or source == "observed" else "codex",
            "requested_model": model, "observed_model": model if source == "observed" else None,
            "model_source": source, "evidence_sha256": "0" * 64, "flags": [], "state": state, "reason": reason,
            "label": RUN_LABELS[(role, state)], "started_at": t, "finished_at": None if state == "running" else t,
            "seen": 0}


def synthetic(kind: str) -> dict:
    if kind not in SYNTHETIC:
        raise ValueError(f"unknown synthetic maintenance status: {kind}")
    executors = {"linker": {"client": "claude-code", "model": "claude-opus-5-5", "source": "default",
                            "available": True, "reason": None},
                 "reviewer": {"client": "claude-code", "model": "claude-opus-5-5", "source": "keeper",
                              "available": True, "reason": None}}
    pub = {"enabled": True, "reason": None}
    out = {"allow_clarity": False, "keeper_writes": True, "auto_merge": False, "catalyst_verifies": False,
           "tidies": False, "when": "day", "week_share": 10, "offers": True, "held": None,
           "verification": {"enabled": False, "budget": 100, "open_semantic": 586 if kind != "off" else 0,
                            "open_other": 0, "last_handled": 0, "last_runs": 0},
           "independent_review": kind == "waiting", "enabled": kind != "off",
           "paused": kind == "paused", "state": kind if kind in ("off", "running", "paused") else "idle",
           "checkpoint": None, "last_success": None, "last_run": None, "executors": executors, "pending": {},
           "schedule": {"installed": kind != "off", "name": schedule.NAME, "platform": "systemd", "error": None},
           "runs": []}
    done = [_synthetic_run("reviewer", "done", "claude-sonnet-5-5", "observed", minute=5),
            _synthetic_run("linker", "done", "claude-opus-5-5", "observed", minute=0)]
    if kind in ("idle", "paused"):
        out.update(checkpoint="2026-12-04T03:30:00+00:00", last_success="2026-12-04T03:35:00+00:00", runs=done)
        out["last_run"] = _synthetic_last("done", [])
    if kind == "running":
        out["runs"] = [_synthetic_run("linker", "running", "claude-opus-5-5", "unknown", minute=0)]
    if kind == "waiting":
        executors["reviewer"] = {"client": "codex", "model": "gpt-5.5-codex", "source": "default",
                                 "available": True, "reason": None}
        pub = {"enabled": False, "reason": "model_unattested"}
        out.update(checkpoint="2026-12-04T03:30:00+00:00", last_success="2026-12-04T03:35:00+00:00",
                   pending={"reviewer_unavailable": 3}, runs=done[1:])
        out["last_run"] = _synthetic_last("done", ["model_unattested"])
    if kind == "failed":
        out["runs"] = [_synthetic_run("linker", "failed", "claude-opus-5-5", "unknown", "model_unavailable")]
        out["last_run"] = _synthetic_last("failed", ["model_unavailable"])
    out["publication"] = _publication(pub)
    return out


def _synthetic_last(result: str, reasons: list[str]) -> dict:
    return {"started_at": "2026-12-04T03:30:00+00:00", "finished_at": "2026-12-04T03:35:00+00:00", "result": result,
            "label": runner.label({"result": result}), "reasons": reasons,
            "reason_labels": [runner.reason_label(r) for r in reasons]}
