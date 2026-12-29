"""Desktop-owned session heartbeat and recovery for locally dispatched work."""
from __future__ import annotations

import logging
import os
import sys
import threading
import time

import anyio
import psycopg

from ..ids import uuid7

from . import jobs

log = logging.getLogger("amemo.service")
HEARTBEAT_TTL = 8


# Only the desktop-spawned service inherits the private pipe. A standalone
# service, another CLI process and a browser cannot renew its heartbeat.
_deadline = 0.0
SESSION = str(uuid7())
_external = (SESSION, 0.0)


def start_session():
    if os.environ.get("AMEMO_DESKTOP_PIPE") != "1":
        return

    def read():
        global _deadline
        try:
            while sys.stdin.buffer.read(1) == b".":
                _deadline = time.monotonic() + HEARTBEAT_TTL
        finally:
            _deadline = 0.0
            # Reap an orphaned desktop-owned service on parent exit. Uvicorn
            # handles SIGINT and joins the lifespan background tasks.
            import _thread
            _thread.interrupt_main()

    threading.Thread(target=read, name="amemo-desktop-heartbeat", daemon=True).start()


def live():
    now = time.monotonic()
    return now < _external[1] and (_external[0] != SESSION or now < _deadline)


def holder():
    return _external[0] if live() else SESSION


def valid(conn, session_id):
    # A cached positive lets a worker wake. Cross-process authority always goes
    # back to the row so deleting the lease takes effect before another call.
    if session_id == SESSION:
        return True
    return conn.execute("SELECT 1 FROM catalyst_app_lease WHERE holder=%s AND expires_at>clock_timestamp()",
                        (session_id,)).fetchone() is not None


def credential_live(conn, flags):
    if SESSION in flags and time.monotonic() >= _deadline:
        return False
    return conn.execute("SELECT 1 FROM catalyst_app_lease WHERE holder::text=ANY(%s) AND expires_at>clock_timestamp()",
                        (list(flags),)).fetchone() is not None


def renew(conn, owner, session_id, *, ttl=HEARTBEAT_TTL):
    return conn.execute(
        """INSERT INTO catalyst_app_lease(owner,holder,expires_at)
           VALUES (%s,%s,clock_timestamp()+%s * interval '1 second')
           ON CONFLICT (owner) DO UPDATE SET holder=excluded.holder, expires_at=excluded.expires_at
           WHERE catalyst_app_lease.holder=excluded.holder OR catalyst_app_lease.expires_at<=clock_timestamp()
           RETURNING holder""", (owner, session_id, ttl)).fetchone() is not None


def release(conn, owner, session_id):
    with conn.transaction():
        conn.execute("DELETE FROM catalyst_app_lease WHERE owner=%s AND holder=%s", (owner, session_id))
        conn.execute("UPDATE catalyst_step SET lease_until=clock_timestamp() WHERE status='running' AND app_session=%s",
                     (session_id,))


def observe(app):
    global _external
    with app.state.pool.connection() as conn:
        stamp = time.monotonic()
        # A standalone stdio MCP worker cannot see this process's pipe.
        # Publish the same lease as the desktop-session helper, never longer
        # than the remaining lifetime of the last real heartbeat.
        remaining = _deadline - stamp
        if remaining > 0:
            renew(conn, app.state.catalyst_owner, SESSION, ttl=min(remaining, HEARTBEAT_TTL))
        row = conn.execute("SELECT holder,extract(epoch FROM expires_at-clock_timestamp()) FROM catalyst_app_lease "
                           "WHERE owner=%s AND expires_at>clock_timestamp()", (app.state.catalyst_owner,)).fetchone()
    _external = (str(row[0]), stamp + min(float(row[1]), HEARTBEAT_TTL)) if row else (SESSION, 0.0)


async def watch_external(app):
    while True:
        try:
            await anyio.to_thread.run_sync(observe, app)
        except Exception:
            log.exception("Checking the desktop session lease failed")
        await anyio.sleep(2)


def resume(state, still_valid, uncertain_effect):
    if state != "interrupted":
        return state
    if not still_valid:
        return "paused"
    return "waiting_user" if uncertain_effect else "queued"


def expired(conn, registry, owner):
    with conn.transaction():
        rows = conn.execute(
            """SELECT j.id FROM catalyst_job j WHERE j.owner=%s AND j.state='running' AND EXISTS
               (SELECT FROM catalyst_step s WHERE s.job=j.id AND s.status='running' AND s.lease_until<=clock_timestamp())
               ORDER BY j.id LIMIT 8 FOR UPDATE SKIP LOCKED""", (owner,)).fetchall()
        for (job,) in rows:
            try:
                with conn.transaction():
                    _recover(conn, registry, owner, job)
            except Exception:
                log.exception("Recovering Catalyst job %s failed", job)


def _recover(conn, registry, owner, job):
    cut = conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running' "
                       "RETURNING attempt_id, uncertain AND response IS NULL", (job,)).fetchall()
    # a cut-off sign-in turn is free and known: settled, so the step is repeated instead of waiting
    uncertain = [(v and not jobs.settle_signin(conn, a),) for a, v in cut]
    row = jobs._row(conn, owner, job)
    try:
        # a changed input plans again instead of pausing (a running or uncertain step never repeats)
        row = jobs.replan(conn, registry, row, jobs.resources.settings(conn, owner))
        jobs.verify(conn, registry, row)
        valid, code = True, None
    except jobs.Refused as exc:
        if exc.code == "browser_policy_changed":
            jobs.end(conn, job, exc.code)       # as at a claim: no try brings the agreed rules back
            return
        valid, code = False, exc.code
    state = resume("interrupted", valid, any(v for (v,) in uncertain))
    if state == "paused":
        jobs.hold(conn, registry, row, code)      # paused by the service: it tries again by itself
    else:
        jobs.change(conn, job, state)


def _claim(conn, registry, owner, job, live_check):
    # claim owns a transaction. A bad job rolls back without stranding the rest of the queue.
    try:
        return jobs.claim(conn, registry, owner, job, live_check)
    except Exception:
        log.exception("Claiming Catalyst job %s failed", job)
        return None


def tick(connect, registry, owner, live_check):
    if not live_check():
        return False
    with connect() as conn:
        expired(conn, registry, owner)
        queue = conn.execute(
            "SELECT id FROM catalyst_job WHERE owner=%s AND (state IN ('queued','running') OR retry_at<=now() "
            "OR (state='waiting_user' AND proposal->>'switch'=ANY(%s) "
            "AND proposal->>'manual' IS DISTINCT FROM 'true')) ORDER BY created_at",
            (owner, list(jobs.LIMITS))).fetchall()
        for (job,) in queue:
            ticket = _claim(conn, registry, owner, job, live_check)
            if ticket:
                break
        else:
            return False
        # Only the research fan-out has independent literature and critique lanes.
        # claim applies the same owner/job reservations and parallelism limits to both.
        sibling = None
        if ticket["row"]["intent"] == "research" and ticket["spec"]["key"] in ("literature", "critique"):
            sibling = _claim(conn, registry, owner, job, live_check)
    if sibling is None:
        jobs.execute(connect, registry, ticket, live_check)
    else:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=1, thread_name_prefix="research-lane") as lane:
            parallel = lane.submit(jobs.execute, connect, registry, sibling, live_check)
            jobs.execute(connect, registry, ticket, live_check)
            parallel.result()
    return True


async def work(app):
    was_live = False
    while True:
        try:
            if was_live and not live():
                await anyio.to_thread.run_sync(close_session, app)
            was_live = live()
            busy = await anyio.to_thread.run_sync(tick, app.state.pool.connection, app.state.catalyst_registry,
                                                  app.state.catalyst_owner, live)
        except Exception:
            log.exception("Checking the Catalyst queue failed")
            busy = False
        await anyio.sleep(0 if busy else 1)


def close_session(app):
    # Expire only this process's attempts. A closed pool or a vault that
    # disappeared during shutdown must not prevent the other services exiting.
    global _external
    if _external[0] == SESSION:
        _external = (SESSION, 0.0)
    pool = app.state.pool
    if pool.closed:
        return
    try:
        with pool.connection() as conn:
            release(conn, app.state.catalyst_owner, SESSION)
    except (psycopg.OperationalError, psycopg.errors.UndefinedTable):
        log.warning("Vault unavailable at shutdown. Catalyst attempts will expire by lease.", exc_info=True)
