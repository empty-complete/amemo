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

# --- other readers under a scope: the row-wise predicate (tests/test_visibility_sets.py) against the set-based one
sys.path.insert(0, "tests")
import contextlib  # noqa: E402

from amemo import api, crystals, visibility  # noqa: E402
import test_visibility_sets as old  # noqa: E402


@contextlib.contextmanager
def row_wise():
    saved = visibility.sql, visibility.revision_sql, visibility.record_sql
    visibility.sql, visibility.revision_sql, visibility.record_sql = old.old_sql, old.old_revision_sql, old.old_record_sql
    try:
        yield
    finally:
        visibility.sql, visibility.revision_sql, visibility.record_sql = saved


with db.connect(s.dsn) as raw:
    main = crystals.main_id(raw)
    readers = {
        "maintenance status": lambda: status.status(raw, os.environ),
        "record_list 50": lambda: api.record_list(raw, limit=50),
        "folder_tree": lambda: api.folder_tree(raw, owner=s.agent),
        "search": lambda: api.search(raw, "датчик", agent=s.agent),
        "graph": lambda: api.graph(raw),
        "changes": lambda: api.changes(raw),
        "review_queue_page": lambda: api.review_queue_page(raw),
        "review_stats": lambda: api.review_stats(raw),
        "tag_counts": lambda: api.tag_counts(raw),
        "crystal_news": lambda: api.crystal_news(raw, str(main), owner=s.agent, agent=s.agent),
        "duplicates_candidates": lambda: api.duplicates_candidates(raw, kind="person", label="Пальчиковский В.В."),
    }
    print("\n--- scoped readers: row-wise ms / set-based ms")
    for name, fn in readers.items():
        times = {}
        for label, mode in (("row-wise", row_wise), ("set", contextlib.nullcontext)):
            try:
                with mode(), scope.operation(raw, s.agent, service=True):
                    fn()
                    start = time.perf_counter()
                    fn()
                    times[label] = f"{(time.perf_counter() - start) * 1000:.1f}"
            except Exception as e:  # noqa: BLE001
                times[label] = f"error {type(e).__name__}: {str(e)[:80]}"
        print(f"{name:24s} {times['row-wise']:>12s} {times['set']:>12s}", flush=True)
