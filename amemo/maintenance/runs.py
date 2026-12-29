"""Singleton lease, checkpoint, run rows and one-run credentials of the background pass (migration 0015).

The lease is two locks: a session advisory lock on the runner's connection (two processes on one server) and the
holder row of maintenance_state with an expiry (a runner that died without releasing). Taking over an expired lease
marks the dead runner's processes failed/interrupted and revokes their credentials, so their staged work is never
sealed. The checkpoint moves only when a linker run finishes done, in the same transaction as the run row, and never
backwards, with one exception: a stopped reading of the whole crystal (finish). «Пауза» is a wish in the same row
(stop_asked): the runner looks at it between two records (runner.Wish), and what was done until then stays. A run
credential is a random secret shown once to the child process; only its sha256 is stored. It is bound to one running
run and one role, expires within CREDENTIAL_MAX, and is revoked when the run finishes.
"""
from __future__ import annotations

import contextlib
import hashlib
import logging
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID

import psycopg
from psycopg import sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .. import rights, settings, visibility
from ..ids import uuid7
from . import access

log = logging.getLogger("amemo.maintenance")

LEASE = timedelta(minutes=30)
CREDENTIAL_TTL = timedelta(hours=1)
CREDENTIAL_MAX = timedelta(hours=6)          # the CHECK in 0015
LOCK_KEY = "amemo.maintain"
PREFIX = "amr_"
ROLES = ("linker", "reviewer", "verifier")   # verifier — стадия проверки очереди (maintenance.verify)
FINAL = ("done", "failed", "skipped")
RESULTS = ("done", "partial", "failed", "skipped", "refused", "paused", "lease_held")
STOPPED = "stopped"                          # the reason of a run or a pass that the person ended
AGREED = ("links_weekly", "linker_off", STOPPED)     # why a linker run is skipped by the word of the person: no fault
WHEN = ("now", "day", "week", "button")      # maintenance_state.run_when
WEEK_SHARES = (5, 10, 20, 50)                # percent of the weekly limit; None — no ceiling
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
        try:
            now = _now()
            with conn.transaction():
                row = conn.execute(
                    "UPDATE maintenance_state SET holder = %s, held_until = %s, stop_asked = false WHERE id = 1 "
                    "AND (holder IS NULL OR held_until < %s OR holder = %s) RETURNING 1",
                    (holder, now + LEASE, now, holder)).fetchone()
                if row is not None:
                    _interrupt_orphans(conn)
        except BaseException:
            conn.execute("SELECT pg_advisory_unlock(hashtext(%s))", (LOCK_KEY,))
            raise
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


def ask_stop(conn) -> None:
    """The person ends the pass that is running, whoever runs it; without one there is nothing to wish."""
    conn.execute("UPDATE maintenance_state SET stop_asked = true WHERE id = 1 AND held_until > now()")


def stop_asked(conn) -> bool:
    return conn.execute("SELECT stop_asked FROM maintenance_state WHERE id = 1").fetchone()[0]


def pace(conn) -> tuple | None:
    """What changes when the running client is done with one more thing: a page or a record, a proposal, a verdict.
    The first word is the role of the run."""
    return conn.execute(
        "SELECT r.role, r.id, r.scan_seen, (SELECT count(*) FROM link_proposal WHERE proposer_run_id = r.id), "
        "(SELECT count(*) FROM enrich_proposal WHERE proposer_run_id = r.id), "
        "(SELECT count(*) FROM link_review WHERE reviewer_run_id = r.id), "
        "(SELECT count(*) FROM enrich_review WHERE reviewer_run_id = r.id) "
        "FROM maintenance_run r WHERE r.state = 'running' ORDER BY r.started_at DESC LIMIT 1").fetchone()


def _interrupt_orphans(conn) -> None:
    """Under a fresh lease every still-running run belongs to a runner that is gone."""
    from .. import enrichment, link_review
    from ..catalyst import scope

    with scope.operation(conn, owner(), service=True), publication(conn):
        interrupted = [row[0] for row in conn.execute(
            "UPDATE maintenance_run r SET state='failed', reason='interrupted', finished_at=now() "
            "WHERE r.state='running' AND NOT EXISTS (SELECT 1 FROM catalyst_run_scope s "
            "WHERE s.run_id=r.id AND s.owner<>%s) RETURNING r.id", (owner(),))]
        if not interrupted:
            return
        conn.execute("UPDATE run_credential SET revoked_at=now() WHERE revoked_at IS NULL AND run_id=ANY(%s)",
                     (interrupted,))
        ends = "ARRAY[p.src_atom,p.dst_atom]"
        conn.execute("UPDATE link_proposal p SET claimed_by=NULL, claimed_until=NULL WHERE claimed_by=ANY(%s) "
                     f"AND {link_review.visible_proposal()} AND {delegated_sql('p.claimed_by', ends)}", (interrupted,))
        for table, proposals, atoms, visible in (
                ("link_review", "link_proposal", ends, link_review.visible_proposal()),
                ("enrich_review", "enrich_proposal", "p.atoms", enrichment.visible_proposal())):
            conn.execute(f"UPDATE {table} r SET outcome='void', void_reason='interrupted', finalized_at=now() "
                         f"FROM {proposals} p WHERE r.proposal_id=p.id AND {visible} "
                         f"AND {delegated_sql('r.reviewer_run_id', atoms)} AND r.outcome='staged' "
                         "AND r.reviewer_run_id=ANY(%s)", (interrupted,))


def force_holder(conn, holder: str, *, until: datetime) -> None:
    """Simulate another runner's lease (tests, diagnostics)."""
    conn.execute("UPDATE maintenance_state SET holder = %s, held_until = %s WHERE id = 1", (holder, until))


def state(conn) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute("SELECT * FROM maintenance_state WHERE id = 1").fetchone()


def checkpoint(conn, saved):
    """Reuse a scan position only for the same owner and policy, and when that run covered every crystal he may write
    now: one opened since has to be read from the start, one closed since has not."""
    from ..catalyst import scope
    if saved is None or scope.current_step() is None:
        return saved
    if visibility.current_atoms() is not None:
        return None
    valid = conn.execute(
        "SELECT 1 FROM maintenance_run r JOIN catalyst_run_scope s ON r.id=s.run_id "
        "WHERE r.role='linker' AND r.state='done' AND r.interval_end=%s AND s.owner=%s AND s.epoch=%s "
        "AND s.atoms IS NULL AND coalesce(s.writable, s.crystals) @> %s::uuid[]",
        (saved, owner(), scope.current_step().epoch, sorted(rights.writable() or ()))).fetchone()
    return saved if valid else None


def set_flags(conn, **values) -> dict:
    allowed = {"enabled", "paused", "allow_clarity", "independent_review", "keeper_writes", "auto_merge",
               "catalyst_verifies", "tidies", "offers"}
    bad = set(values) - allowed
    if bad:
        raise ValueError(f"unknown maintenance switch: {', '.join(sorted(bad))}")
    for key, value in values.items():
        conn.execute(f"UPDATE maintenance_state SET {key} = %s WHERE id = 1", (bool(value),))
    if "enabled" in values:                  # turned off by the person: no agent connected later turns it on
        conn.execute("UPDATE maintenance_state SET off_by_hand = NOT enabled WHERE id = 1")
    return state(conn)


def set_when(conn, when: str) -> dict:
    """When the passes of the app start by themselves («Когда»)."""
    if when not in WHEN:
        raise ValueError(f"when: one of {', '.join(WHEN)}")
    conn.execute("UPDATE maintenance_state SET run_when = %s WHERE id = 1", (when,))
    return state(conn)


def set_week_share(conn, share: int | None) -> dict:
    """How many percent of the weekly limit these passes may take («Не больше за неделю»); None — no ceiling."""
    if share is not None and share not in WEEK_SHARES:
        raise ValueError(f"week_share: one of {', '.join(map(str, WEEK_SHARES))}, or null")
    conn.execute("UPDATE maintenance_state SET week_share = %s WHERE id = 1", (share,))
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
    client's default). Validation is the caller's job. Проверка (verifier) идёт на агенте связывателя: своего нет.
    The first agent turns the background work on, unless the person turned it off."""
    if role not in ("linker", "reviewer"):
        raise ValueError(f"unknown run role: {role}")
    if role == "linker" and value:
        conn.execute("UPDATE maintenance_state SET enabled = true WHERE id = 1 AND linker IS NULL AND NOT off_by_hand")
    conn.execute(f"UPDATE maintenance_state SET {role} = %s, {role}_effort = %s WHERE id = 1",
                 (value, effort if value else None))
    return state(conn)


def set_result(conn, result: str, reasons=(), *, started_at: datetime | None = None) -> None:
    if result not in RESULTS:
        raise ValueError(f"unknown maintenance result: {result}")
    conn.execute("UPDATE maintenance_state SET last_result = %s, last_reasons = %s, last_run_at = now(), "
                 "last_started_at = coalesce(%s, now()) WHERE id = 1", (result, Jsonb(list(reasons)), started_at))


def owner() -> str:
    """Trusted service context, or the local runner configuration."""
    from ..catalyst import scope
    step = scope.current_step()
    return step.owner if step is not None else settings.load().agent


def delegated_sql(run_column: str, atoms: str) -> str:
    """A stored proposal belongs to this owner and every input is within its original grant."""
    from ..catalyst import scope
    step = scope.current_step()
    if step is None:
        return "TRUE"  # manual local history
    return (f"EXISTS (SELECT 1 FROM catalyst_run_scope grant_row WHERE grant_row.run_id={run_column} "
            f"AND grant_row.owner={sql.Literal(step.owner).as_string()} AND grant_row.epoch={int(step.epoch)} "
            f"AND (grant_row.atoms IS NULL OR {atoms} <@ grant_row.atoms) AND NOT EXISTS "
            f"(SELECT 1 FROM unnest({atoms}) AS wanted(id) LEFT JOIN atom ga ON ga.id=wanted.id "
            f"WHERE ga.crystal IS NULL OR NOT ga.crystal=ANY(grant_row.crystals)))")


@contextlib.contextmanager
def publication(conn):
    """Serialize a short maintenance batch against revocation. Never held while a client runs."""
    from ..catalyst import scope
    with conn.transaction():
        conn.execute("SELECT epoch FROM catalyst_policy_epoch WHERE owner=%s FOR SHARE", (owner(),))
        scope.recheck(conn)
        yield
        scope.recheck(conn)


def run_operation(conn, run):
    from ..catalyst import scope
    return scope.run_operation(conn, owner(), run)


def failed_before(conn, run, mark: str) -> bool:
    """Did applying this work of a finished run fail once already? The first failure is noted in the flags of the run
    (False: let it fall). What fails twice is put aside by the caller, so that no pass begins with it for ever.
    Call it outside a transaction: the note has to stay when the error falls."""
    noted = conn.execute("UPDATE maintenance_run SET flags = array_append(flags, %(mark)s::text) WHERE id = %(run)s "
                         "AND NOT %(mark)s::text = ANY(flags) RETURNING 1", {"mark": mark, "run": run}).fetchone()
    return noted is None


def apply_review(conn, row, apply, read_run, put_aside):
    """Both delegations must still authorize the decision, including defer and reject.

    One verdict never holds up the rest of the pass. What the database refuses (access.REFUSED) is put aside at once:
    put_aside closes the verdict and its proposal with the reason, and the answer is void:<reason>. Any other failure
    falls, and a verdict that fails a second time is put aside too (failed_before)."""
    from .. import api
    from ..catalyst import scope

    review, proposer, reviewer, atoms = row
    try:
        with run_operation(conn, proposer), run_operation(conn, reviewer):
            scope.recheck(conn)
            try:
                with conn.transaction():           # nothing of a refused verdict stays behind
                    return apply(conn, review, read_run)
            except access.REFUSED as e:
                log.warning("the database refused the verdict %s: %s", review, e)
                reason = access.refusal(conn, atoms)
                put_aside(conn, review, reason)
                return "void:" + reason
    except (api.Forbidden, api.Conflict):
        # Leave inaccessible staged work for explicit human withdrawal or recovery.
        return None
    except psycopg.OperationalError:               # a lost connection or a deadlock is no fault of the verdict
        raise
    except Exception:
        if not failed_before(conn, reviewer, f"failed:{review}"):
            raise
        log.exception("the verdict %s failed twice and is put aside", review)
    with conn.transaction():
        put_aside(conn, review, "not_written")
    return "void:not_written"


def start(conn, *, role: str, client: str, requested: str | None, interval_end, interval_start=None,
          flags=(), effort: str | None = None, writer_role: str | None = None) -> UUID:
    from ..catalyst import scope
    if role not in ROLES:
        raise ValueError(f"unknown run role: {role}")
    run = uuid7()
    with conn.transaction(), scope.operation(conn, owner(), service=True):
        conn.execute("INSERT INTO maintenance_run (id, role, client, requested_model, interval_start, interval_end, flags, "
                     "execution_effort, writer_role) "
                     "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                     (run, role, client, requested, interval_start, interval_end, list(flags), effort, writer_role))
        scope.bind_run(conn, run)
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
    failed/scan_incomplete: the interval was not consumed. A linker the person stopped (done/stopped) consumed what it
    was done with (scan_done), and the next pass begins there: also when it read from the beginning because the old
    checkpoint was no longer valid (checkpoint), so that one gives way. Returns the final (state, reason)."""
    if state not in FINAL:
        raise ValueError(f"unknown final run state: {state}")
    with conn.transaction(), (run_operation(conn, run) if state == "done" else contextlib.nullcontext()):
        row = conn.execute(
            "SELECT role, interval_end, scan_complete_at, greatest(interval_start, scan_done), interval_start IS NULL "
            "FROM maintenance_run WHERE id = %s AND state = 'running' FOR UPDATE", (run,)).fetchone()
        if row is None:
            raise RunClosed(f"run {run} is not running")
        role, end, scanned, behind, whole = row
        if state == "done" and role == "linker" and reason == STOPPED:
            end = behind
            conn.execute("UPDATE maintenance_run SET interval_end = %s WHERE id = %s", (end, run))
        elif state == "done" and role == "linker" and end is not None and scanned is None:
            state, reason = "failed", "scan_incomplete"
        conn.execute("UPDATE maintenance_run SET state = %s, reason = %s, finished_at = now() WHERE id = %s",
                     (state, reason, run))
        conn.execute("UPDATE run_credential SET revoked_at = now() WHERE run_id = %s AND revoked_at IS NULL", (run,))
        if state == "done" and role == "linker" and end is not None and visibility.current_atoms() is None:
            position = "%s" if whole and reason == STOPPED else "greatest(checkpoint, %s)"
            conn.execute(f"UPDATE maintenance_state SET checkpoint = {position}, last_success = now() WHERE id = 1",
                         (end,))
    return state, reason


def get(conn, run) -> dict | None:
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute(f"SELECT {RUN_COLUMNS} FROM maintenance_run WHERE id = %s", (run,)).fetchone()


def recent(conn, *, limit: int = 10) -> list[dict]:
    """The latest runs, newest first. Never selects credential columns."""
    with conn.cursor(row_factory=dict_row) as cur:
        binding = delegated_sql("r.id", "ARRAY[]::uuid[]")
        return cur.execute(f"SELECT {RUN_COLUMNS} FROM maintenance_run r WHERE {binding} "
                           "ORDER BY started_at DESC, id DESC LIMIT %s", (limit,)).fetchall()


def pass_mark(flags) -> str | None:
    """The mark of the pass a run belongs to (pass:<id> in its flags); runs of 0.1.0a19 have none."""
    return next((flag for flag in flags or () if flag.startswith("pass:")), None)


def pass_id(flags) -> UUID | None:
    """The id in that mark: by it the journal of costs knows the questions of a pass that are no runs."""
    mark = pass_mark(flags)
    return UUID(mark.removeprefix("pass:")) if mark else None


def pass_runs(conn, *, until: datetime | None = None) -> list[UUID]:
    """The runs of the latest pass (that ended by until), the oldest first. A pass without a mark is its linker run
    and what followed it. The comparison of one record (item:<id>) is no pass."""
    binding = delegated_sql("r.id", "ARRAY[]::uuid[]")
    args = {"until": until}
    ended = "(%(until)s::timestamptz IS NULL OR r.finished_at <= %(until)s)"
    row = conn.execute(f"SELECT r.started_at, r.flags FROM maintenance_run r WHERE {binding} AND {ended} AND "
                       "(r.role = 'linker' OR EXISTS (SELECT 1 FROM unnest(r.flags) f WHERE starts_with(f, 'pass:'))) "
                       "ORDER BY r.started_at DESC LIMIT 1", args).fetchone()
    if row is None:
        return []
    args.update(since=row[0], mark=pass_mark(row[1]))
    own = ("%(mark)s = ANY(r.flags)" if args["mark"] else "r.started_at >= %(since)s AND "
           "NOT EXISTS (SELECT 1 FROM unnest(r.flags) f WHERE starts_with(f, 'item:'))")
    return [r[0] for r in conn.execute(f"SELECT r.id FROM maintenance_run r WHERE {binding} AND {ended} AND {own} "
                                       "ORDER BY r.started_at, r.id", args).fetchall()]


def issue_credential(conn, run, *, ttl: timedelta = CREDENTIAL_TTL) -> str:
    """A new one-run secret. Returned once; give it to the child process only through its environment."""
    ttl = min(ttl, CREDENTIAL_MAX)
    secret = PREFIX + secrets.token_urlsafe(32)
    with run_operation(conn, run):
        row = conn.execute("SELECT role,flags FROM maintenance_run WHERE id = %s AND state = 'running'", (run,)).fetchone()
        if row is None:
            raise RunClosed(f"run {run} is not running")
        if "desktop_session" in row[1]:
            from ..catalyst import recovery
            if not recovery.credential_live(conn, row[1]):
                raise RunClosed("the desktop session ended")
        conn.execute("INSERT INTO run_credential (hash, run_id, role, expires_at) VALUES (%s, %s, %s, now() + %s)",
                     (_hash(secret), run, row[0], ttl))
    return secret


def principal(conn, secret: str | None) -> RunPrincipal | None:
    """The run principal of a live credential, else None (unknown, expired, revoked, or the run is over)."""
    if not secret or not secret.startswith(PREFIX):
        return None
    row = conn.execute(
        "SELECT r.id, c.role, r.client, r.observed_model, r.model_source, r.flags FROM run_credential c "
        "JOIN maintenance_run r ON r.id = c.run_id JOIN catalyst_run_scope s ON s.run_id=r.id "
        "JOIN catalyst_policy_epoch e ON e.owner=s.owner AND e.epoch=s.epoch WHERE c.hash = %s AND c.revoked_at IS NULL "
        "AND c.expires_at > now() AND r.state = 'running' AND c.role = r.role", (_hash(secret),)).fetchone()
    if row is None:
        return None
    if "desktop_session" in row[5]:
        from ..catalyst import recovery
        if not recovery.credential_live(conn, row[5]):
            return None
    return RunPrincipal(run_id=row[0], role=row[1], agent=f"model:{row[2]}", model=row[3], model_source=row[4])
