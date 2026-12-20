"""Wake the existing linker after a person's note commits. Its checkpoint survives service restarts."""
from __future__ import annotations

import logging
import os
from datetime import timedelta
from functools import partial
from threading import Event, Thread

from .. import visibility
from ..catalyst import scope
from ..maintenance import executors, runner, runs, scan

log = logging.getLogger("amemo.service")
IDLE_SECONDS = 30
RETRY_SECONDS = 300


def next_capture(conn):
    """Oldest unscanned human revision. The index on atom_revision.recorded_at also covers old vaults."""
    state = conn.execute("SELECT checkpoint FROM maintenance_state WHERE id = 1 AND enabled AND NOT paused").fetchone()
    if state is None:
        return None
    row = conn.execute(
        "SELECT r.recorded_at FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
        "WHERE r.recorded_at > coalesce(%s::timestamptz, '-infinity') AND c.agent LIKE 'person:%%' "
        f"AND {visibility.record_sql('r.atom_id')} AND {visibility.revision_sql('r')} "
        "ORDER BY r.recorded_at LIMIT 1", (runs.checkpoint(conn, state[0]),),
    ).fetchone()
    return row[0] if row else None


class CaptureWork:
    def __init__(self, app):
        self.app = app
        self.wake = Event()
        self.stopping = Event()
        self.thread = Thread(target=self._loop, name="amemo-new-thoughts", daemon=True)

    def start(self):
        self.thread.start()

    def close(self):
        self.stopping.set()
        self.wake.set()
        self.thread.join()

    def _pass(self, conn):
        from ..agents.install import amemo_command
        from ..mcp_bridge import service_url
        from .app import choose_provider

        # The target write already committed. window_end still fences off every older open transaction.
        settings = self.app.state.settings
        env = {**os.environ, "AMEMO_MAINTAIN_WINDOW_LAG": "0", "AMEMO_DSN": settings.dsn,
               "AMEMO_URL": service_url(settings), "AMEMO_DATA": str(settings.data),
               "AMEMO_DOCS": str(settings.docs), "AMEMO_STATE": str(settings.state)}
        if settings.config:
            env["AMEMO_CONFIG"] = str(settings.config)
        return runner.run_once(conn, env, amemo=amemo_command(env)[0], scheduled=True, owner=settings.agent,
                               semantic_ok=choose_provider(self.app.state) is not None,
                               spawn=partial(executors.spawn, cancel=self.stopping))

    def _step(self):
        with self.app.state.pool.connection() as conn:
            with scope.operation(conn, self.app.state.settings.agent, service=True):
                target = next_capture(conn)
            if target is None:
                return IDLE_SECONDS
            if scan.window_end(conn, lag=timedelta()) < target:
                return 1
            if self.stopping.is_set():
                return IDLE_SECONDS
            run = getattr(self.app.state, "capture_pass", None) or self._pass
            result = run(conn)
            if result["result"] == "lease_held":
                return 5
            return IDLE_SECONDS if result["result"] == "done" else RETRY_SECONDS

    def _loop(self):
        while not self.stopping.is_set():
            self.wake.clear()
            try:
                delay = self._step()
            except Exception:
                log.exception("Checking new thoughts for background processing failed")
                delay = RETRY_SECONDS
            if not self.stopping.is_set():
                self.wake.wait(delay)
