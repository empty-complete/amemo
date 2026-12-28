"""What Catalyst did by himself: the closed line «Каталист разобрал» of the page «Новое» (design of 27 December, 2.6).

A view of the last 30 days over the tables his work already leaves: verdicts, links, merges, corrected words and texts
laid out in parts. Six kinds, each thing with why it was done and with a way back. Rows are data, the words are in the web. Only what he did
in the own crystals: a record of a cloud crystal is decided about on its server.

A thing that is taken back leaves the list by itself: its question is asked again (undo_of), its link is retired, its
merge is undone, the words stand as they stood before."""
from __future__ import annotations

import re
import uuid
from collections import Counter
from datetime import date, datetime, time, timedelta, timezone

import psycopg

from .. import (lang, legacy_entities, link_review, merges, needs, records, review, review_batch, tags, verbatim,
                vocab)
from ..authorship import KEEPER_AGENT

DAYS = 30
OPEN_DAY = 5                                # a day with so many things or fewer shows them at once
MARK = "catalyst:done"                      # need_mark: when the line was last opened
SMALL = 160                                 # characters of a corrected passage

_OWN = "NOT EXISTS (SELECT 1 FROM remote r WHERE r.crystal = a.crystal)"
# a verdict that left the record compared; a doubt, and a confirmation he is not sure of, is no proof. What he refuted
# is a question to the person (needs.py), not a thing done
_VERDICTS = (
    "SELECT CASE WHEN v.outcome = 'confirmed' AND v.confidence >= %(sure)s THEN 'compared' ELSE 'no_proof' END AS grp, "
    "v.id, v.created_at AS at, a.id AS record FROM verification v JOIN review_item ri ON ri.id = v.review_item_id "
    "JOIN atom a ON a.id = ri.record_id WHERE v.agent = %(keeper)s "
    f"AND v.outcome IN ('confirmed', 'uncertain') AND v.created_at >= %(since)s AND {_OWN} "
    "AND NOT EXISTS (SELECT 1 FROM review_item u WHERE u.record_id = a.id AND u.details->>'undo_of' = v.id::text)")
_LINKS = (
    "SELECT 'linked', p.id, p.decided_at, a.id FROM link_proposal p JOIN link l ON l.id = p.link_id "
    "JOIN atom a ON a.id = l.src_atom WHERE p.state = 'published' AND p.link_created AND l.retired_at IS NULL "
    f"AND {link_review.shown_sql()} AND p.decided_at >= %(since)s AND {_OWN}")
_MERGES = (
    "SELECT 'merged', m.id, m.created_at, a.id FROM record_merge m JOIN atom a ON a.id = m.survivor "
    f"WHERE m.agent = %(catalyst)s AND m.undone_at IS NULL AND m.created_at >= %(since)s AND {_OWN}")
# a title is chosen by the person, never by him
_TYPOS = (
    "SELECT 'typos', p.id, p.decided_at, a.id FROM enrich_proposal p JOIN atom a ON a.id = p.atoms[1] "
    "WHERE p.op = 'clarify' AND p.state = 'applied' AND p.body->>'field' IS DISTINCT FROM 'label' "
    # taken back: the words from before it stood again after it, whatever was written since
    f"AND p.decided_at >= %(since)s AND {_OWN} AND NOT EXISTS (SELECT 1 FROM atom_revision c JOIN atom_revision was "
    "ON was.atom_id = c.atom_id AND was.n = (p.inputs->0->>'revision')::int WHERE c.atom_id = a.id "
    "AND c.n > (p.result->>'revision')::int AND c.review_state IN ('none', 'accepted') "
    "AND c.payload->'body' = was.payload->'body')")
# taken back by hand on the page of the record: the text from before it stands again
_TIDIED = (
    "SELECT 'tidied', r.id, r.recorded_at, a.id FROM catalyst_tidy t JOIN atom_revision r ON r.id = t.revision "
    f"JOIN atom a ON a.id = r.atom_id WHERE r.recorded_at >= %(since)s AND {_OWN} "
    "AND NOT EXISTS (SELECT 1 FROM atom_revision c WHERE c.atom_id = a.id AND c.n > r.n "
    "AND c.review_state IN ('none', 'accepted') AND c.content_hash = (SELECT b.content_hash FROM atom_revision b "
    "WHERE b.atom_id = a.id AND b.n < r.n AND b.review_state IN ('none', 'accepted') ORDER BY b.n DESC LIMIT 1))")
_ALL = (f"SELECT grp, id, at, record FROM ({_VERDICTS} UNION ALL {_LINKS} UNION ALL {_MERGES} UNION ALL {_TYPOS} "
        f"UNION ALL {_TIDIED}) t "
        "WHERE (%(until)s::timestamptz IS NULL OR at < %(until)s) AND (%(group)s::text IS NULL OR grp = %(group)s) "
        "AND (%(id)s::uuid IS NULL OR id = %(id)s) ORDER BY at DESC, id DESC")
GROUPS = ("compared", "no_proof", "linked", "merged", "typos", "tidied")
KEY = re.compile(rf"({'|'.join(GROUPS)}):([0-9a-f-]{{36}})")


def _start(day: date) -> datetime:
    """The first moment of a day where the service runs."""
    return datetime.combine(day, time.min).astimezone()


def _since() -> datetime:
    return _start(datetime.now().date() - timedelta(days=DAYS - 1))


def _things(conn, *, since: datetime, until: datetime | None = None, group: str | None = None,
            id: uuid.UUID | None = None) -> list[tuple]:
    """(group, id, when, record), the latest first."""
    return conn.execute(_ALL, {"since": since, "until": until, "group": group, "id": id, "keeper": KEEPER_AGENT,
                               "catalyst": merges.CATALYST, "sure": review.SEMANTIC_MIN_CONFIDENCE}).fetchall()


def summary(conn: psycopg.Connection, person: uuid.UUID) -> dict:
    """{fresh, any}: how many things since the line was last opened, and whether there is anything in 30 days."""
    seen = conn.execute("SELECT seen_at FROM need_mark WHERE person = %s AND key = %s", (person, MARK)).fetchone()
    times = [at for _, _, at, _ in _things(conn, since=_since())]
    return {"fresh": sum(at > seen[0] for at in times) if seen and seen[0] else len(times), "any": bool(times)}


def seen(conn: psycopg.Connection, person: uuid.UUID) -> None:
    conn.execute("INSERT INTO need_mark (person, key, seen_at) VALUES (%s, %s, now()) "
                 "ON CONFLICT (person, key) DO UPDATE SET seen_at = now()", (person, MARK))


def _chosen(day, group) -> tuple[datetime, datetime, str]:
    try:
        when = date.fromisoformat(day) if isinstance(day, str) else None
    except ValueError:
        when = None
    if when is None or group not in GROUPS:
        raise needs.NeedError("day (YYYY-MM-DD) and group of the list are expected together", code="bad_request",
                              status=400)
    return max(_start(when), _since()), _start(when + timedelta(days=1)), group


def view(conn: psycopg.Connection, day: str | None = None, group: str | None = None) -> dict:
    """{days: [{day, groups: [{group, n, rows}]}]}, the largest group first. rows — null in a day with more than five
    things: they are asked for by day and group, and then it is the one group of the answer."""
    if day is None and group is None:
        things = _things(conn, since=_since())
    else:
        since, until, group = _chosen(day, group)
        things = _things(conn, since=since, until=until, group=group)
    days: dict[date, list[tuple]] = {}
    for thing in things:
        days.setdefault(thing[2].astimezone().date(), []).append(thing)
    shown = [t for found in days.values() if group is not None or len(found) <= OPEN_DAY for t in found]
    rows = _rows(conn, shown)
    out = []
    for when, found in days.items():
        groups = []
        for name, n in sorted(Counter(t[0] for t in found).items(), key=lambda g: (-g[1], GROUPS.index(g[0]))):
            groups.append({"group": name, "n": n,
                           "rows": [rows[t[1]] for t in found if t[0] == name] if found[0][1] in rows else None})
        out.append({"day": when.isoformat(), "groups": groups})
    return {"days": out}


def _rows(conn, things: list[tuple]) -> dict[uuid.UUID, dict]:
    """The things with their names and why: the quote, the relation and the other record, or the words before and
    after."""
    if not things:
        return {}
    ids: dict[str, list[uuid.UUID]] = {}
    for group, id_, _, _ in things:
        ids.setdefault(group, []).append(id_)
    quotes = dict(conn.execute("SELECT id, place->>'quote' FROM verification WHERE id = ANY(%s::uuid[])",
                               (ids.get("compared", []) + ids.get("no_proof", []),)).fetchall())
    links = {r[0]: r[1:] for r in conn.execute(
        "SELECT p.id, l.rel, l.dst_atom FROM link_proposal p JOIN link l ON l.id = p.link_id "
        "WHERE p.id = ANY(%s::uuid[])",
        (ids.get("linked", []),)).fetchall()}
    merged = dict(conn.execute("SELECT id, retired FROM record_merge WHERE id = ANY(%s::uuid[])",
                               (ids.get("merged", []),)).fetchall())
    words = {r[0]: r[1:] for r in conn.execute(
        "SELECT id, body->>'before', body->>'after' FROM enrich_proposal WHERE id = ANY(%s::uuid[])",
        (ids.get("typos", []),)).fetchall()}
    others = {**{i: dst for i, (_, dst) in links.items()}, **merged}
    names = dict(conn.execute("SELECT atom_id, payload FROM atom_current WHERE atom_id = ANY(%s::uuid[])",
                              (list({*(t[3] for t in things), *others.values()}),)).fetchall())
    rels = {code: data for code, data, _ in vocab.rows(conn, "rel")} if links else {}
    out = {}
    for group, id_, at, record in things:
        rel = links[id_][0] if id_ in links else None
        before, after = words.get(id_, (None, None))
        out[id_] = {"key": f"{group}:{id_}", "at": needs._iso(at),
                    "refs": [needs._ref(r, names.get(r)) for r in (record, others.get(id_)) if r is not None],
                    "quote": needs._cut(quotes.get(id_), needs.QUOTE),
                    "rel": {"code": rel, "label": lang.pick((rels.get(rel) or {}).get("label"), lang.current())}
                    if rel else None,
                    "before": needs._cut(before, SMALL), "after": needs._cut(after, SMALL)}
    return out


# --- «Вернуть» ---

def undo(conn: psycopg.Connection, *, agent: str, key=None, day=None, group=None) -> dict:
    """Take back one thing (key) or a group of a day → {undone, skipped: [{key, ref, code: changed_since}]}: what was
    changed since stays as it is now and is named."""
    if key is not None:
        found = KEY.fullmatch(key) if isinstance(key, str) else None
        if found is None or day is not None or group is not None:
            raise needs.NeedError("key, or day and group", code="bad_request", status=400)
        try:
            id_ = uuid.UUID(found[2])
        except ValueError:
            raise needs.NeedError("no such thing", code="not_found", status=404) from None
        things = _things(conn, since=_since(), group=found[1], id=id_)
    else:
        since, until, group = _chosen(day, group)
        things = _things(conn, since=since, until=until, group=group)
    if not things:
        raise needs.NeedError("it is taken back already", code="already_undone")
    done, skipped = 0, []
    for name, id_, _, record in things:
        try:
            with conn.transaction():
                back = _BACK[name](conn, id_, record, agent)
        except (records.RecordError, merges.MergeError, link_review.LinkReviewError):
            back = False                    # each of them says so when the thing is not what it was
        if back:
            done += 1
        else:
            skipped.append({"key": f"{name}:{id_}", "ref": f"atm:{record}", "code": "changed_since"})
    return {"undone": done, "skipped": skipped}


def _verdict_back(conn, id_: uuid.UUID, record: uuid.UUID, agent: str) -> bool:
    """The record is not compared again: its status before the verdict, the question asked anew, and what the verdict
    asked by itself closed. A portion remembers the statuses and what it closed (review_batch_item); without one they
    are read from the log of statuses."""
    records._ensure_agent(conn, agent)
    last = records._lock(conn, "atom", record)
    at, item, revision, why, details, changeset = conn.execute(
        "SELECT v.created_at, ri.id, ri.atom_revision_id, ri.reason, ri.details, ri.changeset_id FROM verification v "
        "JOIN review_item ri ON ri.id = v.review_item_id WHERE v.id = %s", (id_,)).fetchone()
    kept = conn.execute("SELECT status_before, status_after, closed_items FROM review_batch_item "
                        "WHERE verification_id = %s", (id_,)).fetchone()
    if kept is None:
        log = conn.execute("SELECT status, changed_at = %s AND agent = %s FROM status_log WHERE record_id = %s "
                           "AND changed_at <= %s ORDER BY changed_at DESC, id DESC LIMIT 2",
                           (at, KEEPER_AGENT, record, at)).fetchall()
        if not log:
            return False
        kept = (log[1][0] if log[0][1] and len(log) > 1 else log[0][0], log[0][0], [])
    before, after, closed = kept
    if review_batch.changed_since(conn, record, after, revision, at):
        return False
    now = max(datetime.now(timezone.utc), last)
    conn.execute("UPDATE review_item SET state = 'obsolete', closed_at = %s WHERE record_id = %s AND state = ANY(%s) "
                 "AND details->>'verification' = %s", (now, record, list(review.OPEN), str(id_)))
    records.set_status_locked(conn, "atom", record, before, agent=agent, reason="review:undo", at=now)
    text = conn.execute("SELECT id FROM atom_current WHERE atom_id = %s", (record,)).fetchone()[0]
    asked = [(why, details, changeset)] + conn.execute(
        "SELECT reason, details, changeset_id FROM review_item WHERE id = ANY(%s::uuid[]) AND id <> %s "
        "ORDER BY created_at, id", ([str(i) for i in closed or []], item)).fetchall()
    for reason, was, package in asked:
        review.insert_item(conn, "atom", record, text, reason, changeset_id=package,
                           details={**(was or {}), "undo_of": str(id_)}, agent=agent, at=now)
    return True


def _link_back(conn, id_: uuid.UUID, record: uuid.UUID, agent: str) -> bool:
    """The link goes and is not proposed again (the veto of link_review.withdraw)."""
    rel, src, dst = conn.execute("SELECT l.rel, l.src_atom, l.dst_atom FROM link_proposal p "
                                 "JOIN link l ON l.id = p.link_id WHERE p.id = %s", (id_,)).fetchone()
    link_review.withdraw(conn, owner=agent, rel=rel, src=f"atm:{src}", dst=f"atm:{dst}",
                         reason="what Catalyst did is taken back")
    return True


def _merge_back(conn, id_: uuid.UUID, record: uuid.UUID, agent: str) -> bool:
    merges.undo(conn, id_, agent=agent)
    return True


def _words_back(conn, id_: uuid.UUID, record: uuid.UUID, agent: str) -> bool:
    """The proposal stays applied: by that the same words are not corrected again (enrichment._clarify_body)."""
    package = conn.execute("SELECT result->>'changeset_id' FROM enrich_proposal WHERE id = %s", (id_,)).fetchone()[0]
    return bool(records.revert(conn, package, agent=agent)["restored"])


def _layout_back(conn, id_: uuid.UUID, record: uuid.UUID, agent: str) -> bool:
    """The text as it stood before; the words are the same, so what rests on them stays (tags.lay_out). It is not laid
    out again (maintenance.tidy: one try per text)."""
    was = conn.execute("SELECT b.id, b.payload FROM atom_revision r JOIN atom_revision b ON b.atom_id = r.atom_id "
                       "AND b.n < r.n AND b.review_state IN ('none', 'accepted') WHERE r.id = %s "
                       "ORDER BY b.n DESC LIMIT 1", (id_,)).fetchone()
    if was is None:
        return False
    body = legacy_entities.as_atom_payload(verbatim.overlay(conn, "atom", *was))
    if tags.lay_out(conn, record, lambda now, _: (body, False) if now == id_ else None, agent=agent,
                    reason="what Catalyst did is taken back") is None:
        return False
    conn.execute("UPDATE catalyst_tidy SET revision = NULL WHERE atom_id = %s", (record,))
    return True


_BACK = {"compared": _verdict_back, "no_proof": _verdict_back, "linked": _link_back, "merged": _merge_back,
         "typos": _words_back, "tidied": _layout_back}
