"""Probe only (point c): time and profile of the first read of N server records, into an empty base and into a base
that holds the same N records as own ones. Prints statements per record, time per statement kind and the profile."""
import collections
import cProfile
import io
import os
import pstats
import re
import time

import psycopg
import pytest

from amemo import records
from sync_support import doc

pytest_plugins = ["test_team_service", "sync_support"]

N = int(os.environ.get("PROBE_N", "20000"))
CHUNK = 500


def _kind(query) -> str:
    text = query.as_string(None) if hasattr(query, "as_string") else str(query)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:110]


@pytest.mark.parametrize("own", [False, True], ids=["empty", "own"])
def test_probe_first_read(two, own, monkeypatch):
    server, b = two["server"], two["b"]
    admin = two["world"]["admin"]["agent"]
    bodies = [doc(f"Запись {i}", summary_plain={"ru": f"Текст {i} участка {i % 97}"}, tags=[f"t{i % 50}"])
              for i in range(N)]
    ids = []
    if own:
        for start in range(0, N, CHUNK):
            done = records.commit(b.conn, [records.Item("atom", x) for x in bodies[start:start + CHUNK]],
                                  agent=b.agent)
            ids += [r.record_id for r in done.revisions]
    for start in range(0, N, CHUNK):
        part = bodies[start:start + CHUNK]
        items = [records.Item("atom", x, ids[start + i]) for i, x in enumerate(part)] if own else \
            [records.Item("atom", x) for x in part]
        records.commit(server, items, agent=admin, keep_ids=own)
    stats: dict[str, list] = collections.defaultdict(lambda: [0, 0.0])
    plain = psycopg.Connection.execute
    if os.environ.get("PROBE_PLAIN") == "1":       # the time alone: no statement counting, no profiler
        served = [0.0]
        request = b.transport.request

        def timed(method, path, **kw):            # the server answers in this process: its time apart
            at = time.perf_counter()
            try:
                return request(method, path, **kw)
            finally:
                served[0] += time.perf_counter() - at
        b.transport.request = timed
        started = time.perf_counter()
        b.exchange()
        took = time.perf_counter() - started
        print(f"\n== plain first read of {N} records, {'own copies here' if own else 'empty base'}: {took:.1f} s, "
              f"{took / N * 1000:.2f} ms a record; the server's answers {served[0]:.1f} s, applying here "
              f"{took - served[0]:.1f} s")
        assert b.conn.execute("SELECT count(*) FROM atom WHERE crystal = %s", (b.crystal,)).fetchone()[0] == N
        return

    def counted(self, query, params=None, **kw):
        if self is not b.conn:
            return plain(self, query, params, **kw)
        started = time.perf_counter()
        try:
            return plain(self, query, params, **kw)
        finally:
            s = stats[_kind(query)]
            s[0] += 1
            s[1] += time.perf_counter() - started
    monkeypatch.setattr(psycopg.Connection, "execute", counted)
    b.transport.calls.clear()
    profile = cProfile.Profile()
    started = time.perf_counter()
    profile.enable()
    b.exchange()
    profile.disable()
    took = time.perf_counter() - started
    monkeypatch.setattr(psycopg.Connection, "execute", plain)
    pages = sum(1 for m, p in b.transport.calls if p.endswith("/sync/changes"))
    total = sum(n for n, _ in stats.values())
    sql = sum(t for _, t in stats.values())
    print(f"\n== first read of {N} records, {'own copies here' if own else 'empty base'}: {took:.1f} s, "
          f"{took / N * 1000:.2f} ms a record, {pages} pages, {total} client statements "
          f"({total / N:.1f} a record), {sql:.1f} s in client SQL")
    for kind, (n, t) in sorted(stats.items(), key=lambda kv: -kv[1][1])[:30]:
        print(f"  {t:8.2f} s {n:8d}  {kind}")
    out = io.StringIO()
    pstats.Stats(profile, stream=out).sort_stats("tottime").print_stats(60)
    print(out.getvalue()[:30000])
    out = io.StringIO()
    pstats.Stats(profile, stream=out).sort_stats("cumulative").print_stats(70)
    print(out.getvalue()[:30000])
    assert b.conn.execute("SELECT count(*) FROM atom WHERE crystal = %s", (b.crystal,)).fetchone()[0] == N

