"""Wake the existing linker after a person's note commits. Its checkpoint survives service restarts."""
from __future__ import annotations

import logging
import os
from time import monotonic
from datetime import timedelta
from functools import partial
from threading import Event, Thread

from .. import authorship, portable, visibility
from ..catalyst import recovery, scope
from ..maintenance import access, executors, runner, runs, scan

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
        # a tag rename or a tidied layout is not a new text: it wakes no model work (spec
        # 2026-12-21-amemo-tag-management-design)
        f"AND NOT {authorship.relabelled_sql('c')} "
        # nor does a colleague's text that the exchange brought: a pass does not read cloud records (maintenance.scan)
        f"AND {access.writable_record_sql('r.atom_id')} "
        f"AND {visibility.record_sql('r.atom_id')} AND {visibility.revision_sql('r')} "
        "ORDER BY r.recorded_at LIMIT 1", (runs.checkpoint(conn, state[0]),),
    ).fetchone()
    return row[0] if row else None


def child_env(settings, environ, url: str) -> dict:
    """Environment of the maintenance pass: the service's own settings, paths as a person would type them. Without a
    documents folder AMEMO_DOCS is left out, an inherited one too: the child would otherwise take it as the folder."""
    env = {**environ, "AMEMO_MAINTAIN_WINDOW_LAG": "0", "AMEMO_DSN": settings.dsn, "AMEMO_URL": url,
           "AMEMO_DATA": portable.shown(settings.data), "AMEMO_STATE": str(settings.state)}
    env.pop("AMEMO_DOCS", None)
    if settings.docs is not None:
        env["AMEMO_DOCS"] = portable.shown(settings.docs)
    if settings.config:
        env["AMEMO_CONFIG"] = str(settings.config)
    return env


class CaptureWork:
    def __init__(self, app):
        self.app = app
        self.next_daily = 0.0
        self.cleaned = False
        self.wake = Event()
        self.stopping = Event()
        self.thread = Thread(target=self._loop, name="amemo-new-thoughts", daemon=True)

    def start(self):
        self.thread.start()

    def close(self):
        self.stopping.set()
        self.wake.set()
        self.thread.join()

    def is_set(self):
        return self.stopping.is_set() or not recovery.live()

    def _pass(self, conn):
        from ..agents.install import amemo_command
        from ..mcp_bridge import service_url
        from .app import choose_provider

        # The target write already committed. window_end still fences off every older open transaction.
        settings = self.app.state.settings
        env = child_env(settings, os.environ, service_url(settings))
        return runner.run_once(conn, env, amemo=amemo_command(env)[0], scheduled=True, owner=settings.agent,
                               semantic_ok=choose_provider(self.app.state) is not None,
                               spawn=partial(executors.spawn, cancel=self))

    def _step(self):
        if self.is_set():
            return 2
        with self.app.state.pool.connection() as conn:
            if not self.cleaned:
                from ..agents.install import amemo_command
                from ..maintenance import activation
                config = self.app.state.settings.config
                activation.retire(conn, os.environ, amemo=amemo_command(os.environ)[0], windows=os.name == "nt",
                                  config=str(config) if config else None)
                self.cleaned = True
            with scope.operation(conn, self.app.state.settings.agent, service=True):
                target = next_capture(conn)
            if target is None:
                if monotonic() < self.next_daily or not conn.execute(
                    "SELECT 1 FROM maintenance_state WHERE id=1 AND enabled AND NOT paused "
                    "AND (last_run_at IS NULL OR last_run_at < now()-interval '1 day')").fetchone():
                    return IDLE_SECONDS
            elif scan.window_end(conn, lag=timedelta()) < target:
                return 1
            if self.is_set():
                return IDLE_SECONDS
            run = getattr(self.app.state, "capture_pass", None) or self._pass
            result = run(conn)
            self.next_daily = monotonic() + (86400 if result["result"] == "done" else RETRY_SECONDS)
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
