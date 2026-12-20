"""Desktop-owned session heartbeat and recovery for locally dispatched work."""
from __future__ import annotations

import logging
import os
import sys
import threading
import time

import anyio

from ..ids import uuid7

from . import jobs

log = logging.getLogger("amemo.service")
HEARTBEAT_TTL = 8


# Only the desktop-spawned service inherits the private pipe. A standalone
# service, another CLI process and a browser cannot renew its heartbeat.
_deadline = 0.0
SESSION = str(uuid7())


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
    return time.monotonic() < _deadline


def resume(state, session_live, still_valid, uncertain_effect):
    if state != "interrupted":
        return state
    if not session_live or not still_valid:
        return "paused"
    return "waiting_user" if uncertain_effect else "queued"


def expired(conn, registry, owner, live_check):
    with conn.transaction():
        rows = conn.execute(
            """SELECT j.id FROM catalyst_job j WHERE j.owner=%s AND j.state='running' AND EXISTS
               (SELECT FROM catalyst_step s WHERE s.job=j.id AND s.status='running' AND s.lease_until<=clock_timestamp())
               ORDER BY j.id LIMIT 8 FOR UPDATE SKIP LOCKED""", (owner,)).fetchall()
        for (job,) in rows:
            uncertain = conn.execute("UPDATE catalyst_step SET status='interrupted' WHERE job=%s AND status='running' "
                                     "RETURNING uncertain AND response IS NULL", (job,)).fetchall()
            row = jobs._row(conn, owner, job)
            try:
                jobs.verify(conn, registry, row)
                valid = True
            except jobs.Refused:
                valid = False
            jobs.change(conn, job, resume("interrupted", live_check(), valid, any(v for (v,) in uncertain)))


def tick(connect, registry, owner, live_check):
    if not live_check():
        return False
    with connect() as conn:
        expired(conn, registry, owner, live_check)
        queue = conn.execute("SELECT id FROM catalyst_job WHERE owner=%s AND (state IN ('queued','running') OR retry_at<=now()) "
                             "ORDER BY created_at", (owner,)).fetchall()
        for (job,) in queue:
            ticket = jobs.claim(conn, registry, owner, job, live_check)
            if ticket:
                break
        else:
            return False
    jobs.execute(connect, registry, ticket, live_check)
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
    # Revoke only our attempts. Recovery in the next live app reconciles them.
    with app.state.pool.connection() as conn:
        conn.execute("UPDATE catalyst_step SET lease_until=clock_timestamp() "
                     "WHERE app_session=%s AND status='running'", (SESSION,))
