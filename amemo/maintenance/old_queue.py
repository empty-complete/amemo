"""Once after the update to a20, without a model: what the rules of 0.1.0a19 left in the queue. A doubt asks nobody now
(review.lane_sql), so the old ones are closed. So is «the file changed» about quotes that stand in its newest text. A
record that waits for an answer to no question is a draft again.

Python and not SQL: a status has its line in the log. Only what Catalyst may change is touched, and a status the person
set by hand stays."""
from __future__ import annotations

import uuid

import psycopg
from psycopg.types.json import Jsonb

from .. import records, review, team, visibility
from ..authorship import KEEPER_AGENT
from . import access, runs

DONE = "compare_tidied"                      # the key in meta: the step is over in this base
PORTION = 200
REASON = "tidy: no open question"            # in status_log


def once(conn: psycopg.Connection) -> dict | None:
    """The whole step, a transaction per portion; None — it was done before, or this is a server, where nobody
    compares. Interrupted, it starts again at the next pass and finds only what is left."""
    if team.initialised(conn) or conn.execute("SELECT 1 FROM meta WHERE key = %s", (DONE,)).fetchone():
        return None
    out = {}
    for name, step in (("doubts", _doubts), ("changed", _changed), ("drafts", _drafts)):
        out[name], after = 0, uuid.UUID(int=0)
        while after is not None:
            with runs.publication(conn):
                done, after = step(conn, after)
            out[name] += done
    conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO NOTHING", (DONE, Jsonb(out)))
    return out


def _next(ids: list) -> uuid.UUID | None:
    """Where the next portion begins; None — this one was the last."""
    return ids[-1] if len(ids) == PORTION else None


def _open(conn, reason: str, after, more: str = "true") -> list[tuple]:
    return conn.execute(
        "SELECT ri.id, ri.atom_revision_id FROM review_item ri JOIN atom a ON a.id = ri.record_id "
        f"WHERE ri.reason = %s AND ri.state = ANY(%s) AND ri.id > %s AND {more} "
        f"AND {visibility.sql('a')} AND {access.writable_sql('a')} ORDER BY ri.id LIMIT %s",
        (reason, list(review.OPEN), after, PORTION)).fetchall()


def _close(conn, ids: list) -> int:
    return conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = now() WHERE id = ANY(%s) "
                        "AND state = ANY(%s)", (ids, list(review.OPEN))).rowcount


def _doubts(conn, after) -> tuple[int, uuid.UUID | None]:
    ids = [i for i, _ in _open(conn, "semantic_doubt", after, "ri.details->>'outcome' IS DISTINCT FROM 'refuted'")]
    return _close(conn, ids), _next(ids)


def _changed(conn, after) -> tuple[int, uuid.UUID | None]:
    found, texts = _open(conn, "source_changed", after), {}
    stands = [i for i, revision in found if not review._stale_sources(conn, "atom", revision, texts)]
    return _close(conn, stands), _next([i for i, _ in found])


def _unasked(conn, after, *, only=None) -> list[uuid.UUID]:
    """Records that wait for the person though nothing is asked. The last word of a person about the status holds."""
    return [i for i, in conn.execute(
        "SELECT a.id FROM atom a WHERE a.status = 'needs_review' AND a.id > %(after)s "
        "AND (%(only)s::uuid IS NULL OR a.id = %(only)s) "
        f"AND {visibility.sql('a')} AND {access.writable_sql('a')} "
        "AND NOT EXISTS (SELECT 1 FROM review_item ri WHERE ri.record_id = a.id AND ri.state = ANY(%(open)s) "
        f"AND {review.lane_sql()} = 'person') "
        "AND NOT starts_with(coalesce((SELECT s.agent FROM status_log s WHERE s.record_id = a.id "
        "ORDER BY s.changed_at DESC, s.id DESC LIMIT 1), ''), 'person:') ORDER BY a.id LIMIT %(portion)s",
        {"after": after, "only": only, "open": list(review.OPEN), "portion": PORTION}).fetchall()]


def _drafts(conn, after) -> tuple[int, uuid.UUID | None]:
    ids, done = _unasked(conn, after), 0
    if ids:
        records._ensure_agent(conn, KEEPER_AGENT)
    for record in ids:
        last = records._lock(conn, "atom", record)
        if _unasked(conn, after, only=record):          # the person may have answered while it was being locked
            records.set_status_locked(conn, "atom", record, "draft", agent=KEEPER_AGENT, reason=REASON,
                                      at=max(records._now(), last))
            done += 1
    return done, _next(ids)
