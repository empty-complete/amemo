"""Start the passes nobody asked for while the app is open: the pass of the day or of the week in a calm minute
(maintenance.when), and in the mode «now» also right after a person's note commits. The checkpoint of the linker
survives service restarts."""
from __future__ import annotations

import logging
import os
from datetime import datetime, timedelta, timezone
from threading import Event, Thread
from time import monotonic

from .. import authorship, portable, visibility
from ..agents import accounts
from ..catalyst import ceiling, offers, recovery, scope
from ..maintenance import access, runner, runs, scan, when

log = logging.getLogger("amemo.service")
IDLE_SECONDS = 30
RETRY_SECONDS = 300
CALM_SECONDS = 60          # nobody writes and nobody asks for so long: a calm minute


def next_capture(conn):
    """Oldest unscanned human revision. The index on atom_revision.recorded_at also covers old vaults. What a pass
    that the person stopped left unread wakes nothing: it waits for the next pass."""
    state = conn.execute("SELECT checkpoint, CASE WHEN last_result = 'partial' THEN last_run_at END "
                         "FROM maintenance_state WHERE id = 1 AND enabled AND NOT paused").fetchone()
    if state is None:
        return None
    row = conn.execute(
        "SELECT r.recorded_at FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
        "WHERE r.recorded_at > coalesce(greatest(%s::timestamptz, %s::timestamptz), '-infinity') "
        "AND c.agent LIKE 'person:%%' "
        # a tag rename or a tidied layout is not a new text: it wakes no model work (spec
        # 2026-12-21-amemo-tag-management-design)
        f"AND NOT {authorship.relabelled_sql('c')} "
        # nor is what a person took back: the words are the earlier ones
        "AND NOT EXISTS (SELECT 1 FROM catalyst_credit b WHERE b.revision = r.id AND b.restored_from IS NOT NULL) "
        # nor does a text in a crystal he only reads: no pass reads it (maintenance.scan)
        f"AND {access.work_record_sql('r.atom_id')} "
        f"AND {visibility.record_sql('r.atom_id')} AND {visibility.revision_sql('r')} "
        "ORDER BY r.recorded_at LIMIT 1", (runs.checkpoint(conn, state[0]), state[1]),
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
        self.next_look = 0.0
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
        env, provider = child_env(settings, os.environ, service_url(settings)), choose_provider(self.app.state)
        return runner.run_once(conn, env, amemo=amemo_command(env)[0], scheduled=True, owner=settings.agent,
                               semantic_ok=provider is not None, provider=provider, cancel=self)

    def _held(self, conn, st):
        """The week has no room for this work: nothing is started until the reset."""
        linker = runner.configured(conn, accounts.effective(conn, os.environ), st=st)["linker"]
        return linker.problem is None and ceiling.held(conn, linker.client, linker.model) is not None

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
            if monotonic() >= self.next_look:              # once a day and after a pass
                self.next_look = monotonic() + 86400
                offers.look(conn)
            st, target = runs.state(conn), None
            if st["run_when"] == "now" and not st["links_weekly"]:
                with scope.operation(conn, self.app.state.settings.agent, service=True):
                    # with «Связующий» switched off a pass leaves the new text unread, so it would wake the next
                    # one, and so on: only the pass of the day is left
                    if runner._helper(conn, "linker")[0]:
                        target = next_capture(conn)
            if target is None:
                if not (when.due(st, datetime.now(timezone.utc))
                        and self.app.state.activity.calm_for(CALM_SECONDS)):
                    return IDLE_SECONDS
            elif scan.window_end(conn, lag=timedelta()) < target:
                return 1
            if self.is_set() or self._held(conn, st):
                return IDLE_SECONDS
            run = getattr(self.app.state, "capture_pass", None) or self._pass
            result = run(conn)
            self.next_look = 0.0
            if result["result"] == "lease_held":
                return 5
            return IDLE_SECONDS if result["result"] in ("done", "partial") else RETRY_SECONDS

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
