"""Once after the update to a20, without a model: what the rules of 0.1.0a19 left in the queue. A doubt asks nobody now
(review.lane_sql), so the old ones are closed. So is «the file changed» about quotes that stand in its newest text, and
«refuted» about the text of a program: its record is marked (review.refutation_sql) or, where the answer was not sure or
its place proves nothing any more, compared anew. A record that waits for an answer to no question is a draft again. The
check asked about a namesake instead of the comparing: its rows are closed too, and the draft is compared.

Python and not SQL: a status has its line in the log. Only what Catalyst may change is touched, and a status the person
set by hand stays."""
from __future__ import annotations

import uuid

import psycopg
from psycopg.types.json import Jsonb

from .. import authorship, records, review, review_batch, team, visibility
from ..authorship import KEEPER_AGENT
from . import access, runs, verify

DONE = "compare_tidied"                      # the key in meta: the step is over in this base
PORTION = 200
REASON = "tidy: no open question"            # in status_log
_MARK = review.refutation_sql("a.id", "(SELECT c.n FROM atom_current c WHERE c.atom_id = a.id)")


def once(conn: psycopg.Connection) -> dict | None:
    """The whole step, a transaction per portion; None — it was done before, or this is a server, where nobody
    compares. Interrupted, it starts again at the next pass and finds only what is left."""
    if team.initialised(conn) or conn.execute("SELECT 1 FROM meta WHERE key = %s", (DONE,)).fetchone():
        return None
    out = {}
    # «changed» first: a refutation stands only beside a file that did not change (verify.unverifiable)
    for name, step in (("doubts", _doubts), ("changed", _changed), ("refuted", _refuted), ("drafts", _drafts),
                       ("doubles", _doubles)):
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
    """The open questions of a portion: (item, revision, record)."""
    return conn.execute(
        "SELECT ri.id, ri.atom_revision_id, ri.record_id FROM review_item ri JOIN atom a ON a.id = ri.record_id "
        f"WHERE ri.reason = %s AND ri.state = ANY(%s) AND ri.id > %s AND {more} "
        f"AND {visibility.sql('a')} AND {access.writable_sql('a')} ORDER BY ri.id LIMIT %s",
        (reason, list(review.OPEN), after, PORTION)).fetchall()


def _hold(conn, found: list[tuple]) -> None:
    """Lock the records of the portion in the order of a commit (records._lock_many): the questions stand in the order
    they were asked, and a save of several records would meet this step half way."""
    records._ensure_agent(conn, KEEPER_AGENT)
    records._lock_many(conn, [("atom", r) for r in sorted({record for _, _, record in found})])


def _close(conn, ids: list) -> int:
    return conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = now() WHERE id = ANY(%s) "
                        "AND state = ANY(%s)", (ids, list(review.OPEN))).rowcount


def _doubts(conn, after) -> tuple[int, uuid.UUID | None]:
    ids = [i for i, *_ in _open(conn, "semantic_doubt", after, "ri.details->>'outcome' IS DISTINCT FROM 'refuted'")]
    return _close(conn, ids), _next(ids)


def _changed(conn, after) -> tuple[int, uuid.UUID | None]:
    found, texts = _open(conn, "source_changed", after), {}
    stands = [i for i, revision, _ in found if not review._stale_sources(conn, "atom", revision, texts)]
    return _close(conn, stands), _next([i for i, *_ in found])


def _refuted(conn, after) -> tuple[int, uuid.UUID | None]:
    """The person answers only for their own words and for a status they set by hand. The record of a program stays
    marked while the quote is found in the document. Else the answer is lifted (anew_of) and Catalyst compares it again;
    where he has nothing to compare it with, the question stays."""
    found, done = _open(conn, "semantic_doubt", after, "ri.details->>'outcome' = 'refuted'"), 0
    if found:
        _hold(conn, found)
    for item, revision, record in found:
        at = max(records._now(), records._lock(conn, "atom", record))
        state, changeset, status = conn.execute(
            "SELECT ri.state, ri.changeset_id, a.status FROM review_item ri JOIN atom a ON a.id = ri.record_id "
            "WHERE ri.id = %s", (item,)).fetchone()
        if state not in review.OPEN or authorship.is_persons(conn, record, status) or review._persons_status(
                conn, {"record_id": record, "reason": "semantic_doubt"}, status):
            continue
        answers = conn.execute(
            "SELECT v.id, v.review_item_id, v.place FROM verification v JOIN review_item ri "
            "ON ri.id = v.review_item_id WHERE ri.atom_revision_id = %s AND v.outcome = 'refuted' "
            f"AND {review.sure_sql('v')}", (revision,)).fetchall()
        marked = review.refutations(conn, [revision]) and not any(
            verify.unverifiable(conn, judged, place, claim=False) for _, judged, place in answers)
        with conn.transaction():
            if not marked:
                text = conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (record,)).fetchone()[0]
                review_batch._make_room(conn, text, "semantic", at)
                review.insert_item(conn, "atom", record, text, "semantic", changeset_id=changeset,
                                   details={"anew_of": [str(answer) for answer, _, _ in answers]}, agent=KEEPER_AGENT,
                                   at=at)
                if not _compares(conn, record):
                    raise psycopg.Rollback
            review._close(conn, item, "obsolete", at)
            done += 1
    return done, _next([i for i, *_ in found])


def _compares(conn, record) -> bool:
    """Will Catalyst compare the record with its source: an open item of it is on his lane."""
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM review_item ri WHERE ri.record_id = %s AND ri.state = ANY(%s) "
        f"AND ri.reason <> %s AND {review.lane_sql()} = 'catalyst')",
        (record, list(review.OPEN), review.DOUBLE)).fetchone()[0]


def _unasked(conn, after, *, only=None) -> list[uuid.UUID]:
    """Records that wait for the person though nothing is asked and no document disputes them. The last word of a person
    about the status holds."""
    return [i for i, in conn.execute(
        "SELECT a.id FROM atom a WHERE a.status = 'needs_review' AND a.id > %(after)s "
        "AND (%(only)s::uuid IS NULL OR a.id = %(only)s) "
        f"AND {visibility.sql('a')} AND {access.writable_sql('a')} "
        "AND NOT EXISTS (SELECT 1 FROM review_item ri WHERE ri.record_id = a.id AND ri.state = ANY(%(open)s) "
        f"AND {review.lane_sql()} = 'person') AND {_MARK} IS NULL "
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


def _doubles(conn, after) -> tuple[int, uuid.UUID | None]:
    """The pair is found again by the search (duplicates.scan), when it may be joined."""
    found, done = _open(conn, review.DOUBLE, after, "ri.changeset_id IS NOT NULL"), 0
    if found:
        _hold(conn, found)
    for item, _, record in found:
        at = max(records._now(), records._lock(conn, "atom", record))
        if not _close(conn, [item]):
            continue
        done += 1
        text = conn.execute(
            "SELECT v.id, v.changeset_id FROM atom a JOIN atom_current c ON c.atom_id = a.id "
            "JOIN atom_revision v ON v.id = c.id WHERE a.id = %s AND a.status = 'draft' AND NOT EXISTS "
            "(SELECT 1 FROM review_item ri WHERE ri.record_id = a.id AND ri.state = ANY(%s))",
            (record, list(review.OPEN))).fetchone()
        if text:
            review.insert_item(conn, "atom", record, text[0], "semantic", changeset_id=text[1], details={},
                               agent=KEEPER_AGENT, at=at)
    return done, _next([i for i, *_ in found])
