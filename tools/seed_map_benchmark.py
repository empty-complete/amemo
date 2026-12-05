"""Populate a disposable CI database for the map and search UI benchmark."""
import argparse
from datetime import datetime, timezone
from uuid import UUID

from psycopg.types.json import Jsonb

from amemo import canon, db, search, settings
from amemo.records import SCHEMA_VERSION


def key(group, index):
    return UUID(f"01990000-0000-7000-800{group}-{index:012x}")


def load(conn, size):
    now = datetime.now(timezone.utc)
    agent = "person:benchmark"
    cs = key(0, 0)
    # Twenty isolates, clusters of fifty, a cycle through the clusters and a few cross-cluster chords.
    connected = size - 20
    edges = [(i, (i + 1) % connected, "refines") for i in range(connected)]
    edges += [(i, i // 50 * 50, "depends_on") for i in range(connected) if i % 50]
    edges += [(i, (i + 13) % connected, "example_of") for i in range(2488 - len(edges) if size == 1138 else size // 4)]
    conn.execute("INSERT INTO agent(id) VALUES (%s) ON CONFLICT DO NOTHING", (agent,))
    conn.execute("INSERT INTO changeset(id,agent,state,created_at) VALUES (%s,%s,'approved',%s)", (cs, agent, now))
    with conn.cursor().copy("COPY atom(id,key,kind,status,created_at,status_changed_at) FROM STDIN") as rows:
        for i in range(size):
            rows.write_row((key(1, i), f"note{i:05d}", "note", "verified", now, now))
    with conn.cursor().copy("COPY atom_revision(id,atom_id,n,schema_version,payload,content_hash,changeset_id,"
                            "recorded_at,review_state) FROM STDIN") as rows:
        for i in range(size):
            title = f"Memo{i:05d}"
            body = {"kind": "note", "label": {"en": title}, "body": {"en": f"Field observation {title}"},
                    "summary_plain": {"en": title}, "basis": "author"}
            rows.write_row((key(2, i), key(1, i), 1, SCHEMA_VERSION["atom"], Jsonb(body), canon.content_hash(body),
                            cs, now, "none"))
    with conn.cursor().copy("COPY link(id,src_atom,dst_atom,rel,changeset_id,agent,created_at) FROM STDIN") as rows:
        for i, (src, dst, rel) in enumerate(edges):
            rows.write_row((key(3, i), key(1, src), key(1, dst), rel, cs, agent, now))
    search.rebuild_search(conn)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("size", type=int, choices=[1138, 10000])
    n = parser.parse_args().size
    with db.connect(settings.load().dsn) as conn:
        if conn.info.dbname != f"amemo_bench_{n}" or conn.execute("SELECT to_regclass('atom')").fetchone()[0]:
            raise SystemExit("A fresh amemo_bench_<size> database is required")
        db.prepare(conn)
        with conn.transaction():
            load(conn, n)
        conn.execute("ANALYZE")
