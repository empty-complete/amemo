"""TEMPORARY (perf probe, removed before review): time every query of maintenance status() and EXPLAIN the slow ones."""
import os
import sys
import time

from amemo import db, settings
from amemo.catalyst import scope
from amemo.maintenance import runner, runs, schedule, status, verify

LOG = []


class Conn:
    def __init__(self, conn):
        self._c = conn

    def __getattr__(self, name):
        return getattr(self._c, name)

    def execute(self, query, params=None, **kw):
        start = time.perf_counter()
        cur = self._c.execute(query, params, **kw)
        LOG.append(((time.perf_counter() - start) * 1000, query, params))
        return cur


def timed(label, fn):
    start = time.perf_counter()
    try:
        return fn()
    finally:
        print(f"{(time.perf_counter() - start) * 1000:9.1f} ms  {label}", flush=True)


s = settings.load()
with db.connect(s.dsn) as raw:
    conn = Conn(raw)
    for scoped in (False, True):
        print(f"--- scoped={scoped}")
        LOG.clear()
        ctx = scope.operation(raw, s.agent, service=True) if scoped else None
        if ctx:
            ctx.__enter__()
        try:
            timed("status()", lambda: status.status(conn, os.environ))
            timed("verify.open_counts", lambda: verify.open_counts(conn))
            timed("verify.progress", lambda: verify.progress(conn))
            timed("status._pending", lambda: status._pending(conn))
            timed("runs.state", lambda: runs.state(conn))
            timed("runs.recent", lambda: runs.recent(conn, limit=10))
            timed("schedule.status", lambda: schedule.status(os.environ, windows=False, vault=None, config=None))
            slow = sorted(LOG, key=lambda x: -x[0])[:6]
            for ms, q, p in slow:
                print(f"\n=== {ms:.1f} ms\n{q if isinstance(q, str) else q.as_string(raw)}\n{p}")
                if ms > 100:
                    text = q if isinstance(q, str) else q.as_string(raw)
                    for (line,) in raw.execute("EXPLAIN (ANALYZE, BUFFERS) " + text, p).fetchall():
                        print(line)
        finally:
            if ctx:
                ctx.__exit__(None, None, None)
sys.stdout.flush()
