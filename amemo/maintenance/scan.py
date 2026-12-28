"""The linker run's scan of the changed window, recorded server-side (migration 0015, maintenance_run.scan_*).

The window is (interval_start, interval_end] of a run: interval_start is the checkpoint the pass started from (NULL —
backfill, every active atom), interval_end is window_end() at the start of the pass. An atom is in the window when its
current revision was recorded, or reviewed, inside it. A record of a crystal Catalyst only reads is in no window
(access.work_sql): he does not change it; the search still finds it, and it may be the other end of a link. A record
of a cloud crystal he writes is in the window whoever wrote it; what another member wrote he only links (links_only).
When such a record changes, the link or proposal pinned to its old revision is closed (link_review.reconcile), and
the own record at the other end is in the window once more (reopened_sql): a link is looked for on the new revisions.
Revisions are stamped inside their write transaction, which may commit after a reader's snapshot; window_end()
therefore lies before the start of every transaction open in this database and SAFETY before now, so everything at or
before it is committed and visible.

changed() returns one page in a stable keyset order and moves the run's server-side cursor. A client cursor must be
the one the server gave last (else cursor_stale): pages cannot be skipped. The scan is complete only after the server
has returned the last page; runs.finish requires that before a linker moves the checkpoint. The next page asked for
also says that the pages before it are done (scan_done): a run the person stopped moves the checkpoint only that far.

Each row says who wrote the text (by: person, program, or me — Catalyst himself, in a cloud crystal under the name of
this member), whether the record is new to this pass, and for a changed one what changed since the last pass
(amemo/difference.py), so that nothing is read again only to find the change.
"""
from __future__ import annotations

import base64
import json
from datetime import datetime, timedelta

from .. import api, authorship, difference, private, visibility
from . import access

SAFETY = timedelta(minutes=2)
LIMIT_MAX = 200
INACTIVE = ("rejected", "deprecated", "superseded")


def window_end(conn, *, lag: timedelta | None = None) -> datetime:
    """The latest instant whose revisions are all committed: before every open transaction and lag before now."""
    return conn.execute(
        "SELECT least(clock_timestamp() - %s, "
        "  (SELECT min(xact_start) FROM pg_stat_activity WHERE datname = current_database() "
        "     AND pid <> pg_backend_pid() AND xact_start IS NOT NULL AND backend_type = 'client backend'))",
        (SAFETY if lag is None else lag,)).fetchone()[0]


def _encode(changed_at: datetime, atom_id) -> str:
    return base64.urlsafe_b64encode(json.dumps([changed_at.isoformat(), str(atom_id)]).encode()).decode().rstrip("=")


def _decode(cursor: str):
    raw = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    return datetime.fromisoformat(raw[0]), raw[1]


# The time of a record in a pass window is the time of its text revision (h, joined by TEXT_JOIN to atom_current c):
# after a tag rename or a tidied layout (authorship.relabelled_sql) a pass neither reads nor counts the record again.
# The service revision of 0029 keeps its own time: with it a former object is among the atoms a pass reads.
# One expression for the scan, its progress (progress.py) and the recall words of a batch (runner._batch_query).
TEXT_JOIN = ("JOIN atom_revision h ON h.id = "
             f"coalesce({authorship.text_revision_sql('c.atom_id', 'c.n', service=False)}, c.id)")
TEXT_TIME = "greatest(h.recorded_at, coalesce(h.reviewed_at, h.recorded_at))"
# A document card is not in a pass window (literature 5.7): no link proposals, no recall words, not counted
NOT_CARD = "NOT (a.kind = 'document' AND c.payload ? 'bib')"


def reopened_sql() -> str:
    """The other ends of the proposals that a new revision of a record e outside the windows closed inside this one.
    The time of the decision is the start of its transaction, which may be the end of a window itself (window_end):
    since belongs to this window and until to the next one, so that no decision falls between them."""
    return ("SELECT CASE WHEN p.src_atom = e.id THEN p.dst_atom ELSE p.src_atom END "
            "FROM link_proposal p JOIN atom e ON e.id IN (p.src_atom, p.dst_atom) "
            "WHERE p.state = 'stale' AND p.pending_reason = 'stale_revision' AND p.decided_at >= %s "
            f"AND p.decided_at < %s AND e.status <> ALL(%s) AND NOT {access.work_sql('e')}")


def window_sql() -> str:
    """FROM and WHERE of a pass window, for the parameters window_args()."""
    return (f"FROM atom_current c JOIN atom a ON a.id = c.atom_id {TEXT_JOIN} "
            f"WHERE {visibility.sql('a')} AND {access.work_sql('a')} AND a.status <> ALL(%s) AND {NOT_CARD} "
            f"  AND {TEXT_TIME} <= %s "
            f"  AND (%s::timestamptz IS NULL OR {TEXT_TIME} > %s OR a.id IN ({reopened_sql()})) ")


def window_args(since: datetime | None, until: datetime) -> tuple:
    return list(INACTIVE), until, since, since, since, until, list(INACTIVE)


def waiting(conn, since: datetime | None, until: datetime) -> bool:
    """Is there anything to read in the window? An empty one costs no model start (runner._pass)."""
    return conn.execute(f"SELECT EXISTS (SELECT 1 {window_sql()})", window_args(since, until)).fetchone()[0]


def _difference(conn, rows: list, since: datetime | None) -> dict:
    """atom → {by, new, changed, was, now} for the rows of a page. The version before is the newest one that already
    stood at the start of the window; none — the record is new. In a cloud crystal Catalyst of this member is himself,
    from another computer too (link_review.catalysts_sql); that of another member is a program."""
    from .. import enrichment, link_review

    ids = [r[0] for r in rows]
    if not ids:
        return {}
    himself = (authorship.KEEPER_AGENT, link_review.PUBLISHER, enrichment.PUBLISHER)
    found = conn.execute(
        f"SELECT c.atom_id, c.payload, w.agent, starts_with(w.agent, '{authorship.KEEPER_THERE}') AND EXISTS "
        "  (SELECT 1 FROM atom a JOIN remote m ON m.crystal = a.crystal "
        "   WHERE a.id = c.atom_id AND m.member = w.person), "
        "  (SELECT o.payload FROM atom_revision o WHERE o.atom_id = c.atom_id AND %s::timestamptz IS NOT NULL "
        "   AND o.n < c.n AND o.review_state IN ('none', 'accepted') "
        "   AND greatest(o.recorded_at, coalesce(o.reviewed_at, o.recorded_at)) <= %s ORDER BY o.n DESC LIMIT 1) "
        "FROM atom_current c JOIN changeset w ON w.id = "
        f"  coalesce({authorship.text_changeset_sql('c.atom_id', 'c.n')}, c.changeset_id) WHERE c.atom_id = ANY(%s)",
        (since, since, ids)).fetchall()
    out = {}
    for atom, payload, agent, there, before in found:
        by = "person" if agent.startswith("person:") else "me" if there or agent in himself else "program"
        item = {"by": by, "new": before is None}
        # a private piece never leaves the service, and neither does a change around it
        if before is not None and not (private.marked_fields(before) or private.marked_fields(payload)):
            item |= difference.of(before, payload)
        out[atom] = item
    return out


def changed(conn, principal, *, cursor: str | None = None, limit: int = 50) -> dict:
    if getattr(principal, "role", None) != "linker":
        raise api.Forbidden("only a linker run reads the changed window")
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= LIMIT_MAX:
        raise api.BadRequest(f"limit: from 1 to {LIMIT_MAX}")
    with conn.transaction():
        run = conn.execute("SELECT interval_start, interval_end, scan_cursor FROM maintenance_run "
                           "WHERE id = %s AND state = 'running' AND role = 'linker' FOR UPDATE",
                           (principal.run_id,)).fetchone()
        if run is None:
            raise api.Forbidden("the run is no longer running")
        since, until, stored = run
        if until is None:
            raise api.Conflict("this linker run has no scan window", code="scan_window_missing")
        if cursor is None:
            position = None                                   # (re)start from the beginning of the window
            conn.execute("UPDATE maintenance_run SET scan_seen = 0, scan_complete_at = NULL WHERE id = %s",
                         (principal.run_id,))
        elif cursor != stored:
            raise api.Conflict("the cursor is not the last one this run received; continue from that one or "
                               "start again without a cursor", code="cursor_stale")
        else:
            position = _decode(cursor)
        t = TEXT_TIME
        rows = conn.execute(
            f"SELECT c.atom_id, c.n, a.kind, {t} AS t, {access.text_sql('a')} {window_sql()}"
            "  AND (%s::timestamptz IS NULL "
            f"       OR ({t}, c.atom_id) > (%s, %s::uuid)) "
            "ORDER BY t, c.atom_id LIMIT %s",
            (*window_args(since, until), position and position[0], position and position[0],
             position and position[1], limit + 1)).fetchall()
        more = len(rows) > limit
        rows = rows[:limit]
        behind = None                                         # the pages before this one: a stopped run ends there
        if position is not None:                              # records of one moment stay together
            behind = position[0] if not rows or rows[0][3] > position[0] else position[0] - timedelta(microseconds=1)
        nxt = _encode(rows[-1][3], rows[-1][0]) if more else None
        conn.execute("UPDATE maintenance_run SET scan_cursor = %s, scan_seen = scan_seen + %s, "
                     "scan_complete_at = CASE WHEN %s THEN NULL ELSE now() END, "
                     "scan_done = greatest(scan_done, %s::timestamptz) WHERE id = %s",
                     (nxt, len(rows), more, behind, principal.run_id))
        more_of = _difference(conn, rows, since)
    return {"items": [{"ref": f"atm:{r[0]}", "revision": r[1], "kind": r[2], "changed_at": r[3].isoformat(),
                       **more_of.get(r[0], {}), **({} if r[4] else {"links_only": True})} for r in rows],
            "next": nxt, "complete": not more,
            "window": {"since": since.isoformat() if since else None, "until": until.isoformat()}}
