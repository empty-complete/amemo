"""Singleton lease, checkpoint, run rows and one-run credentials of the background pass (migration 0015).

The lease is two locks: a session advisory lock on the runner's connection (two processes on one server) and the
holder row of maintenance_state with an expiry (a runner that died without releasing). Taking over an expired lease
marks the dead runner's processes failed/interrupted and revokes their credentials, so their staged work is never
sealed. The checkpoint moves only when a linker run finishes done, in the same transaction as the run row, and
never backwards. A run credential is a random secret shown once to the child process; only its sha256 is stored.
It is bound to one running run and one role, expires within CREDENTIAL_MAX, and is revoked when the run finishes.
"""
from __future__ import annotations

import contextlib
import hashlib
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID

from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from ..ids import uuid7

LEASE = timedelta(minutes=30)
CREDENTIAL_TTL = timedelta(hours=1)
CREDENTIAL_MAX = timedelta(hours=6)          # the CHECK in 0015
LOCK_KEY = "amemo.maintain"
PREFIX = "amr_"
ROLES = ("linker", "reviewer", "verifier")   # verifier — стадия проверки очереди (maintenance.verify)
FINAL = ("done", "failed", "skipped")
RESULTS = ("done", "failed", "skipped", "refused", "paused", "lease_held")
RUN_COLUMNS = ("id, role, client, requested_model, observed_model, model_source, evidence_sha256, interval_start, "
               "interval_end, scan_seen, scan_complete_at, flags, state, reason, started_at, finished_at")


class RunClosed(RuntimeError):
    """The run already finished; its outcome is final."""


@dataclass(frozen=True)
class RunPrincipal:
    """Who calls amemo through a run credential. model/model_source are what the runner recorded for the run;
    while it is running that is nothing (unknown) — the model is observed only after the process completes."""
    run_id: UUID
    role: str
    agent: str
    model: str | None
    model_source: str


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _hash(secret: str) -> str:
    return "sha256:" + hashlib.sha256(secret.encode()).hexdigest()


@contextlib.contextmanager
def lease(conn, *, holder: str):
    """Yield True when this runner holds the vault's single pass, False at once when another one does."""
    got = conn.execute("SELECT pg_try_advisory_lock(hashtext(%s))", (LOCK_KEY,)).fetchone()[0]
    if got:
        now = _now()
        with conn.transaction():
            row = conn.execute(
                "UPDATE maintenance_state SET holder = %s, held_until = %s WHERE id = 1 "
                "AND (holder IS NULL OR held_until < %s OR holder = %s) RETURNING 1",
                (holder, now + LEASE, now, holder)).fetchone()
            if row is not None:
                _interrupt_orphans(conn)
        got = row is not None
        if not got:
            conn.execute("SELECT pg_advisory_unlock(hashtext(%s))", (LOCK_KEY,))
    try:
        yield got
    finally:
        if got:
            conn.execute("UPDATE maintenance_state SET holder = NULL, held_until = NULL WHERE id = 1 AND holder = %s",
                         (holder,))
            conn.execute("SELECT pg_advisory_unlock(hashtext(%s))", (LOCK_KEY,))


def renew(conn, *, holder: str) -> bool:
    """Extend the lease during a long pass; False when it was lost (taken over after expiry)."""
    return conn.execute("UPDATE maintenance_state SET held_until = %s WHERE id = 1 AND holder = %s RETURNING 1",
                        (_now() + LEASE, holder)).fetchone() is not None


def _interrupt_orphans(conn) -> None:
    """Under a fresh lease every still-running run belongs to a runner that is gone."""
    interrupted = [row[0] for row in conn.execute(
        "UPDATE maintenance_run SET state = 'failed', reason = 'interrupted', finished_at = now() "
        "WHERE state = 'running' RETURNING id")]
    if not interrupted:
        return
    conn.execute("UPDATE run_credential SET revoked_at = now() WHERE revoked_at IS NULL AND run_id = ANY(%s)",
                 (interrupted,))
    conn.execute("UPDATE link_proposal SET claimed_by = NULL, claimed_until = NULL WHERE claimed_by = ANY(%s)",
                 (interrupted,))
    # Both queues exclude a proposal while it has a staged verdict, even after the claim expires.
    for table in ("link_review", "enrich_review"):
        if conn.execute("SELECT to_regclass(%s)", (table,)).fetchone()[0]:
            conn.execute(f"UPDATE {table} SET outcome = 'void', void_reason = 'interrupted', finalized_at = now() "
                         "WHERE outcome = 'staged' AND reviewer_run_id = ANY(%s)", (interrupted,))


def force_holder(conn, holder: str, *, until: datetime) -> None:
    """Simulate another runner's lease (tests, diagnostics)."""
    conn.execute("UPDATE maintenance_state SET holder = %s, held_until = %s WHERE id = 1", (holder, until))


def state(conn) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute("SELECT * FROM maintenance_state WHERE id = 1").fetchone()


def set_flags(conn, **values) -> dict:
    allowed = {"enabled", "paused", "allow_clarity", "independent_review", "keeper_writes", "auto_merge",
               "catalyst_verifies"}
    bad = set(values) - allowed
    if bad:
        raise ValueError(f"unknown maintenance switch: {', '.join(sorted(bad))}")
    for key, value in values.items():
        conn.execute(f"UPDATE maintenance_state SET {key} = %s WHERE id = 1", (bool(value),))
    return state(conn)


def set_verify_budget(conn, budget: int) -> dict:
    """Сколько пунктов очереди Каталист разбирает за обход (1–500)."""
    if isinstance(budget, bool) or not isinstance(budget, int) or not 1 <= budget <= 500:
        raise ValueError("verify_budget: an integer from 1 to 500")
    conn.execute("UPDATE maintenance_state SET verify_budget = %s WHERE id = 1", (budget,))
    return state(conn)


def set_schedule_error(conn, error: str | None) -> None:
    conn.execute("UPDATE maintenance_state SET schedule_error = %s WHERE id = 1", (error,))


def set_executor(conn, role: str, value: str | None, effort: str | None = None) -> dict:
    """Store `client:exact-model` and its effort level for a role (None — back to the default; effort None — the
    client's default). Validation is the caller's job. Проверка (verifier) идёт на агенте связывателя: своего нет."""
    if role not in ("linker", "reviewer"):
        raise ValueError(f"unknown run role: {role}")
    conn.execute(f"UPDATE maintenance_state SET {role} = %s, {role}_effort = %s WHERE id = 1",
                 (value, effort if value else None))
    return state(conn)


def set_result(conn, result: str, reasons=(), *, started_at: datetime | None = None) -> None:
    if result not in RESULTS:
        raise ValueError(f"unknown maintenance result: {result}")
    conn.execute("UPDATE maintenance_state SET last_result = %s, last_reasons = %s, last_run_at = now(), "
                 "last_started_at = coalesce(%s, now()) WHERE id = 1", (result, Jsonb(list(reasons)), started_at))


def start(conn, *, role: str, client: str, requested: str | None, interval_end, interval_start=None,
          flags=(), effort: str | None = None, writer_role: str | None = None) -> UUID:
    if role not in ROLES:
        raise ValueError(f"unknown run role: {role}")
    run = uuid7()
    conn.execute("INSERT INTO maintenance_run (id, role, client, requested_model, interval_start, interval_end, flags, "
                 "execution_effort, writer_role) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                 (run, role, client, requested, interval_start, interval_end, list(flags), effort, writer_role))
    return run


def record_evidence(conn, run, evidence) -> None:
    """The model the runner observed in the completed process's output (attest.ModelEvidence)."""
    with conn.transaction():
        row = conn.execute("UPDATE maintenance_run SET observed_model = %s, model_source = %s, evidence_sha256 = %s "
                           "WHERE id = %s AND state = 'running' RETURNING 1",
                           (evidence.model, evidence.source, evidence.evidence_sha256, run)).fetchone()
        if row is None:
            raise RunClosed(f"run {run} is not running")
        conn.execute("UPDATE catalyst_credit SET observed_model = %s WHERE run_id = %s",
                     (evidence.model.rsplit("/", 1)[-1] if evidence.model and evidence.source == "observed" else None, run))


def finish(conn, run, *, state: str, reason: str | None = None) -> tuple[str, str | None]:
    """Close the run, revoke its credentials and, for a completed linker, advance the checkpoint — atomically.
    A linker that exits done without the server having seen it page through the whole window is closed as
    failed/scan_incomplete: the interval was not consumed. Returns the final (state, reason)."""
    if state not in FINAL:
        raise ValueError(f"unknown final run state: {state}")
    with conn.transaction():
        row = conn.execute(
            "SELECT role, interval_end, scan_complete_at FROM maintenance_run WHERE id = %s AND state = 'running' "
            "FOR UPDATE", (run,)).fetchone()
        if row is None:
            raise RunClosed(f"run {run} is not running")
        role, end, scanned = row
        if state == "done" and role == "linker" and end is not None and scanned is None:
            state, reason = "failed", "scan_incomplete"
        conn.execute("UPDATE maintenance_run SET state = %s, reason = %s, finished_at = now() WHERE id = %s",
                     (state, reason, run))
        conn.execute("UPDATE run_credential SET revoked_at = now() WHERE run_id = %s AND revoked_at IS NULL", (run,))
        if state == "done" and role == "linker" and end is not None:
            conn.execute("UPDATE maintenance_state SET checkpoint = greatest(checkpoint, %s), last_success = now() "
                         "WHERE id = 1", (end,))
    return state, reason


def get(conn, run) -> dict | None:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(f"SELECT {RUN_COLUMNS} FROM maintenance_run WHERE id = %s", (run,)).fetchone()


def recent(conn, *, limit: int = 10) -> list[dict]:
    """The latest runs, newest first. Never selects credential columns."""
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(f"SELECT {RUN_COLUMNS} FROM maintenance_run ORDER BY started_at DESC, id DESC LIMIT %s",
                           (limit,)).fetchall()


def issue_credential(conn, run, *, ttl: timedelta = CREDENTIAL_TTL) -> str:
    """A new one-run secret. Returned once; give it to the child process only through its environment."""
    ttl = min(ttl, CREDENTIAL_MAX)
    secret = PREFIX + secrets.token_urlsafe(32)
    row = conn.execute("SELECT role FROM maintenance_run WHERE id = %s AND state = 'running'", (run,)).fetchone()
    if row is None:
        raise RunClosed(f"run {run} is not running")
    conn.execute("INSERT INTO run_credential (hash, run_id, role, expires_at) VALUES (%s, %s, %s, now() + %s)",
                 (_hash(secret), run, row[0], ttl))
    return secret


def principal(conn, secret: str | None) -> RunPrincipal | None:
    """The run principal of a live credential, else None (unknown, expired, revoked, or the run is over)."""
    if not secret or not secret.startswith(PREFIX):
        return None
    row = conn.execute(
        "SELECT r.id, c.role, r.client, r.observed_model, r.model_source FROM run_credential c "
        "JOIN maintenance_run r ON r.id = c.run_id WHERE c.hash = %s AND c.revoked_at IS NULL "
        "AND c.expires_at > now() AND r.state = 'running' AND c.role = r.role", (_hash(secret),)).fetchone()
    if row is None:
        return None
    return RunPrincipal(run_id=row[0], role=row[1], agent=f"model:{row[2]}", model=row[3], model_source=row[4])
