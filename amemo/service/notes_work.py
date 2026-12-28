"""Read the notes that ask Catalyst for something soon after they are saved (amemo/catalyst/requests.py). «Когда» of the
settings holds the pass, not this: the person asked in the text. A thread of its own, so that a long pass does not keep
the note waiting; the reading itself is one at a time (requests.alone)."""
from __future__ import annotations

import logging
import os
from threading import Event, Thread
from time import monotonic

from ..agents import accounts
from ..catalyst import recovery, requests, resources
from ..maintenance import runner, runs

log = logging.getLogger("amemo.service")
LOOK = 10                          # seconds between two looks for a saved note
QUIET, LATEST = 30, 180            # after the last save, but not later than so long after the first
BETWEEN = 300                      # between two turns
REST = 1800                        # the runs of the day are used, or there is nobody to ask
TROUBLES = 6                       # after a failure the wait doubles, up to five hours


def saved(conn, since, turn) -> tuple | None:
    """Of the notes typed here after since: seconds since the first save that came after turn and since the last one,
    and when it was. turn — the last save before the last turn: what is left of it does not hurry a new note."""
    row = conn.execute(
        "SELECT extract(epoch FROM now() - coalesce(min(r.recorded_at) FILTER (WHERE r.recorded_at > "
        "coalesce(%(turn)s::timestamptz, '-infinity')), max(r.recorded_at)))::float8, "
        "extract(epoch FROM now() - max(r.recorded_at))::float8, max(r.recorded_at) "
        "FROM atom_revision r JOIN written_here w ON w.changeset = r.changeset_id AND w.how = 'author' "
        "WHERE r.recorded_at > coalesce(%(since)s::timestamptz, "
        "(SELECT requests_since FROM maintenance_state WHERE id = 1))", {"since": since, "turn": turn}).fetchone()
    return row if row[2] is not None else None


class NotesWork:
    def __init__(self, app):
        self.app = app
        self.seen = None           # the last save after which nothing is left to do
        self.turn = None           # the last save before the last turn
        self.after = 0.0           # no turn before
        self.troubles = 0          # failures one after another
        self.stopping = Event()
        self.thread = Thread(target=self._loop, name="amemo-notes", daemon=True)

    def start(self):
        self.thread.start()

    def close(self):
        self.stopping.set()
        self.thread.join()

    def is_set(self):
        return self.stopping.is_set() or not recovery.live()

    def _step(self) -> float:
        """One look; how long to wait for the next."""
        if self.is_set():
            return LOOK
        if (rest := self.after - monotonic()) > 0:
            return min(rest, BETWEEN)
        with self.app.state.pool.connection() as conn:
            st = runs.state(conn)
            new = saved(conn, self.seen, self.turn) if st["enabled"] and not st["paused"] else None
            if new is None:
                return LOOK
            first, last, at = new
            if last < QUIET and first < LATEST:
                return min(max(QUIET - last, 1), LOOK)
            owner = self.app.state.settings.agent
            if not requests.asked(conn, owner):
                self.seen = at
                return LOOK
            self.turn = at
            generate = self._model(conn, st)
            if generate is None:
                self.after = monotonic() + REST
                return LOOK
            try:
                read = requests.work(conn, owner, generate, provider=self._provider(), asked_only=True,
                                     stop=self.is_set)
            except Exception as e:                 # noqa: BLE001 — the notes wait, the thread goes on
                log.warning("the notes were not read: %s", getattr(e, "code", None) or type(e).__name__)
                read = 0
            # what is left waits for the next turn; an answer without a single note is a failure too
            self.troubles = 0 if read else min(self.troubles + 1, TROUBLES)
            self.after = monotonic() + BETWEEN * 2 ** self.troubles
            return LOOK

    def _model(self, conn, st):
        """Who reads: the model of the pass. None — nobody is connected or the runs of the day are used."""
        given = getattr(self.app.state, "notes_model", None)
        if given is not None:
            return given
        env = accounts.effective(conn, os.environ)
        linker = runner.configured(conn, env, st=st)["linker"]
        if linker.problem is not None or (linker.client in resources.SIGNIN and resources.background_left(
                conn, self.app.state.settings.agent) <= 0):
            return None
        return requests.asker(conn, linker.client, linker.model, env, cancel=self)

    def _provider(self):
        from .app import choose_provider
        return choose_provider(self.app.state)

    def _loop(self):
        delay = LOOK
        while not self.stopping.wait(delay):
            try:
                delay = self._step()
            except Exception as e:                 # noqa: BLE001 — by its type: a refusal may quote the text of a note
                log.error("looking for requests in notes failed: %s", type(e).__name__)
                delay = REST
