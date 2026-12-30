"""«Убрать» and «Вернуть» for a list of records (POST /records/away and /records/back).

Nothing is deleted: a record that is put away is deprecated, with a line in status_log. Its text, versions, links and
tags stay, the lists leave it out. «Вернуть» gives back the status the record had before it went out of use, however it
went: put away here, by the undo of a packet or of an import, refuted in a review. What waited for the person waits
again: a closed question is never opened anew (review_item_check), so it is asked once more, with the advice Catalyst
gave on it.

Each record on its own: the answer names what was done, and what was not and why. The records go in portions and in the
order of their ids, as every writer locks them; one that somebody holds is tried once more alone, then it is busy."""
from __future__ import annotations

import time
import uuid
from collections.abc import Iterable, Sequence
from datetime import datetime
from typing import NamedTuple

import psycopg

from . import authorship, link_review, merges, records, review, visibility
from .ids import uuid7
from .ocfl_store import ObjectStore

PUT_AWAY, BACK = "put away", "brought back"     # the reasons in status_log
PORTION = 100                                   # records in one transaction: a writer waits for these, not for all
SHORT = 0.2                                     # seconds a record of a portion may wait for a lock
WAIT = 2.0                                      # seconds all the records that somebody holds are waited for
HELD = (psycopg.errors.LockNotAvailable, psycopg.errors.DeadlockDetected)
CHECKED = ("auto_verified", "verified")
CARDS = ("document", "edition")
ABOUT_EDIT = ("edit", "imported", "divergence")  # such a question ends with the decision about its revision

_FACTS = (
    "SELECT a.id, a.status, a.status_changed_at, a.kind, EXISTS (SELECT 1 FROM remote r WHERE r.crystal = a.crystal), "
    "a.status = 'superseded' AND EXISTS (SELECT 1 FROM link l WHERE l.rel = 'merged_into' AND l.src_atom = a.id "
    "AND l.retired_at IS NULL), EXISTS (SELECT 1 FROM catalyst_memory_item m WHERE m.atom = a.id AND m.forgotten) "
    "FROM atom a WHERE a.id = ANY(%s::uuid[])")


class Facts(NamedTuple):
    status: str
    since: datetime                             # the last change of the status
    kind: str
    cloud: bool                                 # a record of a connected cloud crystal: its server decides
    joined: bool                                # joined with another record (amemo/merges.py)
    forgotten: bool                             # Catalyst was told to forget it


def put_away(conn: psycopg.Connection, refs: Sequence[str], *, agent: str) -> dict:
    """«Убрать» → {done: [atm:…], skipped: [{ref, why}]}, why — missing, already, cloud, joined, busy."""
    return _each(conn, refs, _put_away, _pairs_away, agent=agent)


def bring_back(conn: psycopg.Connection, refs: Sequence[str], *, agent: str, store: ObjectStore | None = None) -> dict:
    """«Вернуть» → the same answer; a joined record is separated by the undo of its merge. store — where the files
    that changed meanwhile are read (_compare)."""
    out = _each(conn, refs, _bring_back, _pairs_back, agent=agent)
    if store is not None:
        _compare(conn, store, out["done"])
    return out


# --- the list ---

def _each(conn, refs, act, after, *, agent: str) -> dict:
    records._require_autocommit(conn)
    named = _named(conn, refs)
    facts = _facts(conn, set(named.values()) - {None})
    why = {i: _left(f, back=act is _bring_back) for i, f in facts.items()}
    free = sorted(i for i in facts if why[i] is None)
    # a merge locks both its records itself, in their order: it is undone alone
    alone = [i for i in free if facts[i].joined]
    todo = [i for i in free if not facts[i].joined]
    for start in range(0, len(todo), PORTION):
        alone += _portion(conn, todo[start:start + PORTION], act, after, why, agent=agent)
    left = WAIT
    for record in alone:
        began = time.monotonic()
        try:
            with conn.transaction():
                records._ensure_agent(conn, agent)
                _patience(conn, left)
                why[record] = act(conn, record, agent=agent)
                if why[record] is None:
                    after(conn, [record])
        except HELD:
            why[record] = "busy"
        left -= time.monotonic() - began
    done, skipped, seen = [], [], set()
    for ref, record in named.items():
        if record in seen:                                  # the same record by its key and by its id
            continue
        seen.add(record or ref)
        reason = "missing" if record is None else why[record]
        if reason is None:
            done.append(f"atm:{record}")
        else:
            skipped.append({"ref": ref, "why": reason})
    return {"done": done, "skipped": skipped}


def _portion(conn, part: list[uuid.UUID], act, after, why: dict, *, agent: str) -> list[uuid.UUID]:
    """One transaction, each record in its own savepoint → the records somebody holds. A lock that the questions of the
    whole portion wait for (after) takes the portion back: then every record of it is tried alone."""
    held = []
    try:
        with conn.transaction():
            records._ensure_agent(conn, agent)
            _patience(conn, SHORT)
            mine = {r[0] for r in conn.execute("SELECT id FROM atom WHERE id = ANY(%s::uuid[]) ORDER BY id "
                                               "FOR NO KEY UPDATE SKIP LOCKED", (part,)).fetchall()}
            for record in part:
                if record not in mine:
                    held.append(record)
                    continue
                try:
                    with conn.transaction():
                        why[record] = act(conn, record, agent=agent)
                except HELD:
                    held.append(record)
            after(conn, [i for i in part if i not in held and why[i] is None])
    except HELD:
        return part
    return held


def _patience(conn, seconds: float) -> None:
    conn.execute("SELECT set_config('lock_timeout', %s, true)", (f"{max(1, int(seconds * 1000))}ms",))


def _named(conn, refs) -> dict[str, uuid.UUID | None]:
    """ref → its own record, None — there is none. A joined record is not followed: it is the one that was named."""
    ids, out = {}, {}
    for ref in dict.fromkeys(refs):
        try:
            ids[ref], key = records.parse_ref(ref)[1:]
            out[ref] = records.resolve(conn, ref)[1] if key is not None else None
        except records.RecordError:
            ids[ref] = out[ref] = None
    there = {r[0] for r in conn.execute(f"SELECT id FROM atom WHERE id = ANY(%s::uuid[]) AND {visibility.sql('atom')}",
                                        ([i for i in ids.values() if i is not None],)).fetchall()}
    return {ref: ids[ref] if ids[ref] in there else found for ref, found in out.items()}


def _facts(conn, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, Facts]:
    return {r[0]: Facts(*r[1:]) for r in conn.execute(_FACTS, (list(ids),)).fetchall()}


def _left(now: Facts, *, back: bool) -> str | None:
    """Why the record stays as it is; None — there is something to do."""
    if now.cloud:
        return "cloud"
    if now.joined:
        return None if back else "joined"
    if back and now.forgotten:
        return "missing"
    return "already" if (now.status in review.CLOSING_STATUSES) != back else None


# --- one record ---

def _put_away(conn, record: uuid.UUID, *, agent: str) -> str | None:
    last = records._lock(conn, "atom", record)
    now = _facts(conn, [record])[record]
    why = _left(now, back=False)
    if why is not None:
        return why
    if now.kind not in CARDS or not _card_away(conn, record, agent=agent):
        records.set_status_locked(conn, "atom", record, "deprecated", agent=agent, reason=PUT_AWAY,
                                  at=max(records._now(), last))
    review.close_stale(conn, "atom", record, at=_facts(conn, [record])[record].since)
    return None


def _card_away(conn, record: uuid.UUID, *, agent: str) -> bool:
    """A card leaves as «Убрать» of «Документы» does it, with the place of its file: otherwise the file would stay
    there as a row without a card. False — records cite the file, and it stays in use."""
    from . import document_list

    try:
        document_list.remove(conn, [str(record)], agent=agent)
    except document_list.Cited:
        return False
    return True


def _bring_back(conn, record: uuid.UUID, *, agent: str) -> str | None:
    if _facts(conn, [record])[record].joined:
        try:
            merges.undo(conn, merges.live_merge_of(conn, record), agent=agent)
        except (merges.MergeError, records.RecordError):
            return "joined"
        return None
    last = records._lock(conn, "atom", record)
    now = _facts(conn, [record])[record]
    why = "busy" if now.joined else _left(now, back=True)
    if why is not None:
        return why
    before, since = _before(conn, record, now.since)
    fell = False
    if now.kind in CARDS and _taken(conn, record):
        from . import document_list
        document_list.restore(conn, [str(record)], agent=agent)
    else:
        status = before or "needs_review"
        if status in CHECKED and not _still_true(conn, record, since):
            status = "needs_review"
        fell = status != before
        records.set_status_locked(conn, "atom", record, status, agent=agent, reason=BACK,
                                  at=max(records._now(), last), pending_body=True)
    link_review.revive(conn, record)
    _ask_again(conn, record, since, fell=fell, agent=agent, at=_facts(conn, [record])[record].since)
    return None


def _taken(conn, record: uuid.UUID) -> bool:
    from . import document_list

    return conn.execute("SELECT 1 FROM atom a WHERE a.id = %s AND " + document_list.TAKEN.format("a"),
                        (record,)).fetchone() is not None


def _before(conn, record: uuid.UUID, since: datetime) -> tuple[str | None, datetime]:
    """The last status in use, None — the log knows none, and the moment the record went out of use."""
    for status, at in conn.execute("SELECT status, changed_at FROM status_log WHERE target = 'atom' AND record_id = %s "
                                   "ORDER BY changed_at DESC, id DESC", (record,)).fetchall():
        if status not in review.CLOSING_STATUSES:
            return status, since
        since = at
    return None, since


def _still_true(conn, record: uuid.UUID, since: datetime) -> bool:
    """Is a checked record still the one that was checked: the links its kind requires, and the text of that time."""
    from .check.level1 import require_completion_links

    try:
        require_completion_links(conn, record)
    except records.RecordError:
        return False
    head = authorship.text_head(conn, record)
    return head is not None and conn.execute("SELECT greatest(recorded_at, reviewed_at) <= %s FROM atom_revision "
                                             "WHERE id = %s", (since, head[0])).fetchone()[0]


# --- the questions about it ---

def _ask(conn, closed: uuid.UUID, record: uuid.UUID, revision: uuid.UUID, why: str, **rest) -> None:
    """The closed question once more, as a new one. What Catalyst advised on it goes along while the text is the same
    (as review_batch.undo does): nobody would give that advice a second time."""
    made = review.insert_item(conn, "atom", record, revision, why, **rest)
    if made:
        conn.execute(
            "INSERT INTO catalyst_verdict (id, run_id, review_item_id, revision_id, kind, recommend, sure, reason, "
            "place, state, decided_at) SELECT %s, run_id, %s, revision_id, kind, recommend, sure, reason, place, "
            "state, decided_at FROM catalyst_verdict WHERE review_item_id = %s AND revision_id = %s "
            "AND kind = 'recommendation' AND state = 'published' ORDER BY created_at DESC, id DESC LIMIT 1",
            (uuid7(), made["id"], closed, revision))


def _ask_again(conn, record: uuid.UUID, since: datetime, *, fell: bool, agent: str, at: datetime) -> None:
    """Ask again what the record waited with when it went out of use: about the edit that still waits, otherwise about
    the text that stands now. An open question is not doubled (insert_item)."""
    current = conn.execute("SELECT id, n FROM atom_current WHERE atom_id = %s", (record,)).fetchone()
    if current is None:
        return
    text, number = current
    for item, why, details, package, asker, about, n, state, verdict in conn.execute(
            "SELECT i.id, i.reason, i.details, i.changeset_id, i.created_by, r.id, r.n, r.review_state, (SELECT v.id "
            "FROM verification v WHERE v.review_item_id = i.id) FROM review_item i JOIN atom_revision r "
            "ON r.id = i.atom_revision_id WHERE i.record_id = %(id)s AND i.reason <> 'duplicate' "
            # done at that very moment — the answer that refuted the record
            "AND (i.closed_at = %(since)s OR (i.state = 'obsolete' AND i.closed_at > %(since)s)) "
            "ORDER BY i.created_at, i.id", {"id": record, "since": since}).fetchall():
        waits = state == "pending" and (why == "divergence" or n >= number)
        decided = state == "declined" or (state == "accepted" and why in ABOUT_EDIT)
        if decided or (state == "pending" and not waits):
            continue
        _ask(conn, item, record, about if waits else text, why, changeset_id=package,
             details={**(details or {}), **({"undo_of": str(verdict)} if verdict else {})}, agent=asker, at=at)
    # a file that got a new version meanwhile: nobody was asked about a record out of use (review.on_new_version)
    newer = [old for old in review._stale_sources(conn, "atom", text) if conn.execute(
        "SELECT recorded_at > %s FROM object_version WHERE object_id = %s AND n = %s",
        (since, old[0], old[2])).fetchone()[0]]
    if newer:
        review.insert_item(conn, "atom", record, text, "source_changed", changeset_id=None,
                           details=review.source_changed_details(newer), agent=agent, at=at)
    if fell and conn.execute("SELECT 1 FROM review_item WHERE record_id = %s AND state = ANY(%s)",
                             (record, list(review.OPEN))).fetchone() is None:
        # it says why the record is not checked; the person pressed «Вернуть» and asked nothing, so it waits quietly
        review.insert_item(conn, "atom", record, text, "audit", changeset_id=None, details={review.MADE: "back"},
                           agent=agent, at=at)


def _compare(conn, store: ObjectStore, done: list[str]) -> None:
    """The new version of a file is read only while a question about it is open (moved.arrived), and the questions of
    these records were closed when it came. It is read now, after the records are written and with no lock held: a
    question whose quotes stand in the new text is over, any other one goes to Catalyst."""
    from . import moved

    for (digest,) in conn.execute(
            "SELECT DISTINCT v.digest FROM review_item i JOIN source s ON s.atom_revision_id = i.atom_revision_id "
            "JOIN object_version v ON v.object_id = s.object_id AND v.n > s.object_version "
            "WHERE i.record_id = ANY(%s::uuid[]) AND i.reason = 'source_changed' AND i.state = ANY(%s) "
            "AND v.n = (SELECT max(l.n) FROM object_version l WHERE l.object_id = v.object_id)",
            ([ref[4:] for ref in done], list(review.OPEN))).fetchall():
        moved.arrived(conn, store, digest)


def _pairs_away(conn, ids: list[uuid.UUID]) -> None:
    """«One thing or two?» asked on another record about one that is put away: nothing to compare with, it is over. A
    question somebody answers at this moment is left to them."""
    if ids:
        conn.execute(
            "UPDATE review_item i SET state = 'obsolete', closed_at = a.status_changed_at FROM atom a "
            "WHERE a.id = ANY(%(ids)s::uuid[]) AND i.details->>'pair' = 'atm:' || a.id::text AND i.id IN ("
            "SELECT q.id FROM review_item q WHERE q.reason = 'duplicate' AND q.state = ANY(%(open)s) "
            "AND q.details->>'pair' = ANY(%(refs)s) ORDER BY q.id FOR UPDATE SKIP LOCKED)",
            {"ids": ids, "refs": [f"atm:{i}" for i in ids], "open": list(review.OPEN)})


def _pairs_back(conn, ids: list[uuid.UUID]) -> None:
    """The last question about a pair, closed because one of the two went out of use, is asked again when both are in
    use, whichever of them comes back last. Both are locked: neither goes out of use while they are asked about."""
    if not ids:
        return
    pair = "CASE WHEN i.details->>'pair' ~ '^atm:[0-9a-f-]{36}$' THEN substr(i.details->>'pair', 5)::uuid END"
    for item, record, text, details, package, asker in conn.execute(
            "SELECT i.id, a.id, c.id, i.details, i.changeset_id, i.created_by FROM review_item i "
            f"JOIN atom a ON a.id = i.record_id JOIN atom b ON b.id = {pair} "
            f"JOIN {records.present_sql('a.id')} c ON true "
            "WHERE i.reason = 'duplicate' AND i.state = 'obsolete' AND (a.id = ANY(%(ids)s::uuid[]) "
            "OR b.id = ANY(%(ids)s::uuid[])) AND a.status <> ALL(%(out)s) AND b.status <> ALL(%(out)s) "
            "AND EXISTS (SELECT 1 FROM status_log s WHERE s.record_id IN (a.id, b.id) AND s.changed_at = i.closed_at "
            "AND s.status = ANY(%(out)s)) "
            "AND NOT EXISTS (SELECT 1 FROM review_item l WHERE l.record_id = i.record_id AND l.reason = 'duplicate' "
            "AND l.details->>'pair' = i.details->>'pair' AND (l.created_at, l.id) > (i.created_at, i.id)) "
            "ORDER BY a.id, i.created_at, i.id FOR NO KEY UPDATE OF a, b",
            {"ids": ids, "out": list(review.CLOSING_STATUSES)}).fetchall():
        _ask(conn, item, record, text, "duplicate", changeset_id=package, details=details, agent=asker,
             at=records._now())
