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


# the projection of each record alone, verbatim from e7e2718d (before the page projection), run in the namespaces
# of today's modules: the rows it writes are compared with the page projection of today
OLD_SEARCH = 'def refresh_record(conn: psycopg.Connection, target: Target, record_id) -> None:\n    """Проекция одной записи из её текущей ревизии; вызывается в транзакции записи и при перестройке."""\n    if target not in ("atom", "entity"):\n        raise ValueError(f"unknown record target {target!r}")\n    target = "atom"\n    with conn.transaction():\n        row = conn.execute(\n            "SELECT id, payload, content_hash, recorded_at FROM atom_current WHERE atom_id = %s",\n            (record_id,)).fetchone()\n        # Personal memory has its own partition-aware retrieval. Rebuilding the generic search index must\n        # never resurrect entries removed on consent withdrawal. Older schema versions have no registry.\n        if (row and conn.execute("SELECT to_regclass(\'catalyst_memory_item\')").fetchone()[0]\n                and conn.execute("SELECT 1 FROM catalyst_memory_item WHERE atom=%s", (record_id,)).fetchone()):\n            row = None\n        names_ = _has_record_name(conn)\n        if names_:\n            conn.execute("DELETE FROM record_name WHERE record_id = %s", (record_id,))\n        if row is None:\n            conn.execute("DELETE FROM search_code WHERE target = %s AND record_id = %s", (target, record_id))\n            conn.execute("DELETE FROM search_document WHERE target = %s AND record_id = %s", (target, record_id))\n            return\n        revision_id, payload, content_hash, recorded_at = row\n        text = search_text(payload, target)\n        # конфигурация FTS → части по весам; ключ параметра — «конфигурация_вес», имена только из кода\n        configs = {lang_.FTS["ru"]: text.weighted, lang_.FTS["en"]: text.english}\n        parts = {}\n        vectors = []\n        for config, weighted in configs.items():\n            for weight in "ABCD":\n                name = f"{config}_{weight.lower()}"\n                parts[name] = " ".join(weighted[weight])\n                part = lang_.tsvector(config, f"%({name})s")\n                vectors.append(f"setweight({part}, \'{weight}\')")\n        vector = " || ".join(vectors)\n        params = {"target": target, "record_id": record_id, "revision_id": revision_id,\n                  "content_hash": content_hash, "document": text.document, "codes": list(text.codes),\n                  "updated_at": recorded_at, **parts}\n        conn.execute(\n            f"INSERT INTO search_document (target, record_id, revision_id, content_hash, document, search_vector, "\n            f"codes, updated_at) VALUES (%(target)s, %(record_id)s, %(revision_id)s, %(content_hash)s, %(document)s, "\n            f"{vector}, %(codes)s, %(updated_at)s) ON CONFLICT (target, record_id) DO UPDATE SET "\n            "revision_id = EXCLUDED.revision_id, content_hash = EXCLUDED.content_hash, "\n            "document = EXCLUDED.document, search_vector = EXCLUDED.search_vector, codes = EXCLUDED.codes, "\n            "updated_at = EXCLUDED.updated_at", params)\n        conn.execute("DELETE FROM search_code WHERE target = %s AND record_id = %s", (target, record_id))\n        with conn.cursor() as cur:\n            cur.executemany("INSERT INTO search_code (target, record_id, code) VALUES (%s, %s, %s)",\n                            [(target, record_id, code) for code in text.codes])\n            if names_:\n                cur.executemany("INSERT INTO record_name (record_id, key) VALUES (%s, %s) ON CONFLICT DO NOTHING",\n                                [(record_id, key) for key in sorted(_name_keys(conn, payload, conn.execute(\n                                    "SELECT crystal FROM atom WHERE id=%s", (record_id,)).fetchone()[0]))])\n\n\n'
OLD_RECORDS = 'def _refresh(conn, target: Target, record_id: uuid.UUID) -> None:\n    """Проекция текущей ревизии в записи: key, вид; редакция и её срок действия — у любого атома с edition_of (по\n    свойствам тела, а не по коду вида; без valid_from срок пуст, как прежде у редакции без даты). Текущей ревизии нет\n    (новая запись отклонена) — ключ и срок редакции освобождаются."""\n    row = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record_id,)).fetchone()\n    conn.execute("DELETE FROM edition WHERE atom_id = %s", (record_id,))\n    if row is None:\n        conn.execute("UPDATE atom SET key = NULL WHERE id = %s", (record_id,))\n        return\n    body = row[0]\n    kind = body.get("kind") or body.get("entity_class")          # текущая ревизия до служебной — amem.entity/1\n    try:\n        conn.execute("UPDATE atom SET key = %s, kind = %s WHERE id = %s", (body.get("key"), kind, record_id))\n        if body.get("edition_of"):\n            edition_of = body["edition_of"].split(":", 1)[1]\n            if edition_of == str(record_id):\n                raise RecordError("an edition cannot be an edition of itself")\n            start, end = body.get("valid_from"), body.get("valid_to")\n            valid = Range(date.fromisoformat(start), date.fromisoformat(end) if end else None, "[]") if start else None\n            conn.execute("INSERT INTO edition (atom_id, edition_of, valid) VALUES (%s, %s, %s)",\n                         (record_id, edition_of, valid))\n    except psycopg.errors.UniqueViolation as e:\n        raise RecordError(f"the key {body.get(\'key\')!r} is already taken by another record in this crystal") from e\n    except psycopg.errors.ExclusionViolation as e:\n        raise RecordError("the validity period overlaps another edition of the same document") from e\n\n\n'


@pytest.mark.parametrize("control", [False, True], ids=["before", "control"])
def test_probe_page_projection_writes_the_rows_of_before(two, monkeypatch, control):
    from amemo import search
    from amemo import sync as sync_
    from test_sync_page_projection import _bodies, projected
    server, a, b = two["server"], two["a"], two["b"]
    admin = two["world"]["admin"]["agent"]
    bodies = _bodies(N)
    for start in range(0, N, CHUNK):
        records.commit(server, [records.Item("atom", x) for x in bodies[start:start + CHUNK]], agent=admin)
    asked = {"a": [], "b": []}
    for name, who in (("a", a), ("b", b)):
        def asking(method, path, _request=who.transport.request, _name=name, **kw):
            if "/sync/changes" in path:
                asked[_name].append(kw.get("params"))
            return _request(method, path, **kw)
        who.transport.request = asking
    started = time.perf_counter()
    b.exchange()
    new = time.perf_counter() - started
    old_search, old_records = dict(vars(search)), dict(vars(records))
    exec(OLD_SEARCH, old_search)
    exec(OLD_RECORDS, old_records)

    def before(self, ids):
        for record_id in ids:
            old_records["_refresh"](self.conn, "atom", record_id)
            old_search["refresh_record"](self.conn, "atom", record_id)
    if not control:                                       # control: both members read the same way
        monkeypatch.setattr(sync_._Apply, "project_all", before)
        from test_sync_page_projection import _Asks
        monkeypatch.setattr(sync_, "_Page", _Asks)       # and every document asks the base, as before the page
    started = time.perf_counter()
    a.exchange()
    old = time.perf_counter() - started
    mine, theirs = projected(b), projected(a)
    for name, who in (("b", b), ("a", a)):
        print(f"  {name} pages:", asked[name][:20], who.conn.execute(
            "SELECT cursor, cursor_mark FROM remote WHERE name = 'team'").fetchone())
    print(f"\n== {'control' if control else 'before'}: page projection against the code of before, {N} records: now {new:.1f} s, before {old:.1f} s; "
          + ", ".join(f"{t} {len(mine[t])} rows" for t in mine))
    assert len(mine["atom"]) == N
    for table in mine:
        assert mine[table] == theirs[table], table
