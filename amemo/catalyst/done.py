"""What Catalyst did by himself: the closed line «Каталист разобрал» of the page «Новое» (design of 27 December, 2.6).

A view of the last 30 days over the tables his work already leaves: verdicts, links, merges, corrected words and texts
laid out in parts. Six kinds, each thing with why it was done and with a way back. Rows are data, the words are in the
web. Verdicts, merges and layouts are of the own crystals. Links and corrected words are also of the cloud ones he
writes: their server has them, so the way back goes there and needs a connection. A correction a person of that
crystal has still to decide about is not a thing done.

A thing that is taken back leaves the list by itself: its question is asked again (undo_of), its link is retired, its
merge is undone, the words stand as they stood before.

«Отменить» after it puts the thing back under the same key: what that needs is kept as the way back of an answer is
(needs.keep, take_back), and needs.undo comes here (again). A verdict has none: its question is on the page anew."""
from __future__ import annotations

import re
import uuid
from collections import Counter
from datetime import date, datetime, time, timedelta

import psycopg

from .. import (api, lang, legacy_entities, link_review, merges, needs, records, review, review_batch, sync, tags,
                verbatim, vocab, way_back)
from ..authorship import KEEPER_AGENT

DAYS = 30
OPEN_DAY = 5                                # a day with so many things or fewer shows them at once
MARK = "catalyst:done"                      # need_mark: when the line was last opened
SMALL = 160                                 # characters of a corrected passage

_OWN = "NOT EXISTS (SELECT 1 FROM remote r WHERE r.crystal = a.crystal)"
# a verdict that left the record compared; a doubt, and a confirmation he is not sure of, is no proof. What he refuted
# is marked on the page of the record, or a question to the person (needs.py), not a thing done
_VERDICTS = (
    "SELECT CASE WHEN v.outcome = 'confirmed' AND v.confidence >= %(sure)s THEN 'compared' ELSE 'no_proof' END AS grp, "
    "v.id, v.created_at AS at, a.id AS record FROM verification v JOIN review_item ri ON ri.id = v.review_item_id "
    "JOIN atom a ON a.id = ri.record_id WHERE v.agent = %(keeper)s "
    f"AND v.outcome IN ('confirmed', 'uncertain') AND v.created_at >= %(since)s AND {_OWN} "
    "AND NOT EXISTS (SELECT 1 FROM review_item u WHERE u.record_id = a.id AND u.details->>'undo_of' = v.id::text)")
_LINKS = (
    "SELECT 'linked', p.id, p.decided_at, a.id FROM link_proposal p JOIN link l ON l.id = p.link_id "
    "JOIN atom a ON a.id = l.src_atom WHERE p.state = 'published' AND p.link_created AND l.retired_at IS NULL "
    f"AND {link_review.shown_sql()} AND p.decided_at >= %(since)s")
# a merge made again (merges.again) goes under the id of the first one
_MERGES = (
    "SELECT 'merged', (SELECT f.id FROM record_merge f WHERE f.survivor = m.survivor AND f.retired = m.retired "
    "AND f.created_at = m.created_at ORDER BY f.id LIMIT 1), m.created_at, a.id "
    "FROM record_merge m JOIN atom a ON a.id = m.survivor "
    f"WHERE m.agent = %(catalyst)s AND m.undone_at IS NULL AND m.created_at >= %(since)s AND {_OWN}")
# a title is chosen by the person, never by him
_TYPOS = (
    "SELECT 'typos', p.id, p.decided_at, a.id FROM enrich_proposal p JOIN atom a ON a.id = p.atoms[1] "
    "WHERE p.op = 'clarify' AND p.state = 'applied' AND p.body->>'field' IS DISTINCT FROM 'label' "
    "AND NOT coalesce(p.result ? 'waits', false) "
    # taken back: the words from before it stood again after it, whatever was written since, and his were not put back
    "AND p.decided_at >= %(since)s AND NOT EXISTS (SELECT 1 FROM atom_revision c JOIN atom_revision was "
    "ON was.atom_id = c.atom_id AND was.n = (p.inputs->0->>'revision')::int LEFT JOIN atom_revision his "
    "ON his.atom_id = c.atom_id AND his.n = (p.result->>'revision')::int WHERE c.atom_id = a.id "
    "AND c.n > (p.result->>'revision')::int AND c.review_state IN ('none', 'accepted') "
    "AND c.payload->'body' = was.payload->'body' AND NOT EXISTS (SELECT 1 FROM atom_revision d "
    "WHERE d.atom_id = c.atom_id AND d.n > c.n AND d.review_state IN ('none', 'accepted') "
    "AND d.payload->'body' = his.payload->'body'))")
# taken back by hand on the page of the record: the text from before it stands again
_TIDIED = (
    "SELECT 'tidied', r.id, r.recorded_at, a.id FROM catalyst_tidy t JOIN atom_revision r ON r.id = t.revision "
    f"JOIN atom a ON a.id = r.atom_id WHERE r.recorded_at >= %(since)s AND {_OWN} "
    "AND NOT EXISTS (SELECT 1 FROM atom_revision c WHERE c.atom_id = a.id AND c.n > r.n "
    "AND c.review_state IN ('none', 'accepted') AND c.content_hash = (SELECT b.content_hash FROM atom_revision b "
    "WHERE b.atom_id = a.id AND b.n < r.n AND b.review_state IN ('none', 'accepted') ORDER BY b.n DESC LIMIT 1) "
    "AND NOT EXISTS (SELECT 1 FROM atom_revision d WHERE d.atom_id = a.id AND d.n > c.n "
    "AND d.review_state IN ('none', 'accepted') AND d.content_hash = r.content_hash))")
_ALL = (f"SELECT grp, id, at, record FROM ({_VERDICTS} UNION ALL {_LINKS} UNION ALL {_MERGES} UNION ALL {_TYPOS} "
        f"UNION ALL {_TIDIED}) t "
        "WHERE (%(until)s::timestamptz IS NULL OR at < %(until)s) AND (%(group)s::text IS NULL OR grp = %(group)s) "
        "AND (%(id)s::uuid IS NULL OR id = %(id)s) ORDER BY at DESC, id DESC")
GROUPS = ("compared", "no_proof", "linked", "merged", "typos", "tidied")
QUIET = GROUPS[:2]                          # nothing changed in a record: not in the number of the line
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


def _fresh(conn, person: uuid.UUID) -> tuple[list[tuple], list[tuple]]:
    """The things since the line was last opened, and all of them."""
    seen = conn.execute("SELECT seen_at FROM need_mark WHERE person = %s AND key = %s", (person, MARK)).fetchone()
    things = _things(conn, since=_since())
    return [t for t in things if t[2] > seen[0]] if seen and seen[0] else things, things


def summary(conn: psycopg.Connection, person: uuid.UUID) -> dict:
    """{fresh, any}: how many things he changed since the line was last opened, and whether there is any in 30 days."""
    fresh, things = ([t for t in some if t[0] not in QUIET] for some in _fresh(conn, person))
    return {"fresh": len(fresh), "any": bool(things)}


def counts(conn: psycopg.Connection, person: uuid.UUID) -> dict[str, int]:
    """{group: how many} since the line was last opened: what he tells of himself in the talk. The mark stays."""
    return dict(Counter(t[0] for t in _fresh(conn, person)[0]))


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

# each of them says so when a thing is not what it was; the last one is the guard of the exchange (0036): what was done
# at home stays once its record is in a cloud crystal
_NOT_AS_IT_WAS = (records.RecordError, merges.MergeError, link_review.LinkReviewError, api.Conflict,
                  psycopg.errors.RaiseException)


def take_back(call: needs.Call, *, key=None, day=None, group=None, keys=None, expected=None) -> dict:
    """undo() for the page: also undo, the id by which needs.undo puts it all, or one thing by its key, back; null —
    there is no way back."""
    kept: list[dict] = []
    out = undo(call.conn, agent=call.agent, key=key, day=day, group=group, kept=kept, keys=keys, expected=expected)
    # the last thing went first: a record that took in two repeats is put back in the order they came
    return {**out, "undo": needs.keep(call.conn, call.person, key or f"done:{day}:{group}", "done", "undo",
                                      kept[::-1])}


def undo(conn: psycopg.Connection, *, agent: str, key=None, day=None, group=None, kept: list | None = None,
         keys: list[str] | None = None, expected: int | None = None) -> dict:
    """Take back one thing (key) or a group of a day → {undone, skipped: [{key, ref, code}]}. What stays as it is now
    is named: changed_since; needs_connection — a thing of a cloud crystal whose server does not answer; refused — its
    server did not take it back. The other things of the group go back all the same. One thing alone — SyncError.
    kept — gets what again() needs of each thing that went back."""
    if key is not None:
        found = KEY.fullmatch(key) if isinstance(key, str) else None
        if found is None or any(x is not None for x in (day, group, keys, expected)):
            raise needs.NeedError("key, or day and group", code="bad_request", status=400)
        try:
            id_ = uuid.UUID(found[2])
        except ValueError:
            raise needs.NeedError("no such thing", code="not_found", status=404) from None
        things = _things(conn, since=_since(), group=found[1], id=id_)
    else:
        since, until, group = _chosen(day, group)
        things = _things(conn, since=since, until=until, group=group)
        # Compare the very list we are about to use, before touching even the first link.
        if (keys is not None and sorted(keys) != sorted(f"{name}:{id_}" for name, id_, _, _ in things)) or (
                expected is not None and expected != len(things)):
            raise needs.NeedError("the group has changed", code="group_changed")
    if not things:
        raise needs.NeedError("it is taken back already", code="already_undone")
    done, skipped, silent = 0, [], set()
    for name, id_, at, record in things:
        code = "changed_since"
        crystal, = conn.execute("SELECT crystal FROM atom WHERE id = %s", (record,)).fetchone()
        try:
            if crystal in silent:           # each request to a silent server waits: one of them is enough
                back, code = False, "needs_connection"
            else:
                with conn.transaction():
                    back = _BACK[name](conn, id_, record, agent)
        except _NOT_AS_IT_WAS:
            back = False
        except sync.SyncError as e:
            if key is not None:
                raise
            back, code = False, "needs_connection" if e.state == "offline" else "refused"
            if e.state == "offline":
                silent.add(crystal)
        if back:
            done += 1
            if kept is not None and isinstance(back, dict):
                kept.append({"key": f"{name}:{id_}", "done": name, "id": str(id_), "at": needs._iso(at),
                             "ref": f"atm:{record}", "crystal": str(crystal), **back})
        else:
            skipped.append({"key": f"{name}:{id_}", "ref": f"atm:{record}", "code": code})
    return {"undone": done, "skipped": skipped}


def _verdict_back(conn, id_: uuid.UUID, record: uuid.UUID, agent: str) -> bool:
    """The status before the verdict is back and the question is asked anew, quietly: the record is not compared again
    (review_batch.take_back). What one portion of a pass decided about a record goes back together; a verdict of before
    the portions reads its statuses from the log."""
    portion = conn.execute("SELECT batch_id FROM review_batch_item WHERE verification_id = %s", (id_,)).fetchone()
    if portion:
        those = review_batch.decided(conn, portion[0], record).get(record)
        if those is None:                   # went back with another verdict about this record
            return True
    else:
        at, item, revision = conn.execute(
            "SELECT v.created_at, ri.id, ri.atom_revision_id FROM verification v "
            "JOIN review_item ri ON ri.id = v.review_item_id WHERE v.id = %s", (id_,)).fetchone()
        log = conn.execute("SELECT status, changed_at = %s AND agent = %s FROM status_log WHERE record_id = %s "
                           "AND changed_at <= %s ORDER BY changed_at DESC, id DESC LIMIT 2",
                           (at, KEEPER_AGENT, record, at)).fetchall()
        if not log:
            return False
        before = log[1][0] if log[0][1] and len(log) > 1 else log[0][0]
        those = [review_batch.Decided(id_, at, item, revision, before, log[0][0], [])]
    return review_batch.take_back(conn, record, those, agent=agent) is not None


def _link_back(conn, id_: uuid.UUID, record: uuid.UUID, agent: str) -> dict:
    """The link goes and is not proposed again (the veto of link_review.withdraw)."""
    link, = conn.execute("SELECT link_id FROM link_proposal WHERE id = %s", (id_,)).fetchone()
    others = link_review.beside(conn, id_)
    api.link_withdraw(conn, link, agent=agent, can_write=True, owner=agent, reason="what Catalyst did is taken back")
    return {"others": others}


def _merge_back(conn, id_: uuid.UUID, record: uuid.UUID, agent: str) -> dict | bool:
    live = merges.standing(conn, id_) or id_
    merges.undo(conn, live, agent=agent)
    return {"merge": str(live)} if merges.may_repeat(conn, live) else True


def _words_back(conn, id_: uuid.UUID, record: uuid.UUID, agent: str) -> dict | bool:
    """The proposal stays applied: by that the same words are not corrected again (enrichment._clarify_body)."""
    package = conn.execute("SELECT result->>'changeset_id' FROM enrich_proposal WHERE id = %s", (id_,)).fetchone()[0]
    out = api.revert_changeset(conn, package, agent=agent)
    return bool(out["restored"]) and ({"batch": package} if out.get("undoable") else True)


def _alike(conn, one, other) -> bool:
    """Have two revisions the very same text."""
    return conn.execute("SELECT count(DISTINCT content_hash) = 1 FROM atom_revision WHERE id IN (%s, %s)",
                        (one, other)).fetchone()[0]


def _layout_back(conn, id_: uuid.UUID, record: uuid.UUID, agent: str) -> dict | bool:
    """The text as it stood before; the words are the same, so what rests on them stays (tags.lay_out). It is not laid
    out again (maintenance.tidy: one try per text)."""
    was = conn.execute("SELECT b.id, b.payload FROM atom_revision r JOIN atom_revision b ON b.atom_id = r.atom_id "
                       "AND b.n < r.n AND b.review_state IN ('none', 'accepted') WHERE r.id = %s "
                       "ORDER BY b.n DESC LIMIT 1", (id_,)).fetchone()
    if was is None:
        return False
    body = legacy_entities.as_atom_payload(verbatim.overlay(conn, "atom", *was))
    laid = tags.lay_out(conn, record, lambda now, _: (body, False) if _alike(conn, now, id_) else None, agent=agent,
                        reason="what Catalyst did is taken back")
    if laid is None:
        return False
    conn.execute("UPDATE catalyst_tidy SET revision = NULL WHERE atom_id = %s", (record,))
    return {"left": str(laid[0])}


_BACK = {"compared": _verdict_back, "no_proof": _verdict_back, "linked": _link_back, "merged": _merge_back,
         "typos": _words_back, "tidied": _layout_back}


# --- «Отменить» after «Вернуть» ---

def again(call: needs.Call, entry: dict) -> bool:
    """Put back one thing that was taken back (an entry of undo, kept), only while it is as that left it; False — it
    has changed since. In a cloud crystal its server may have to answer first — SyncError."""
    back = False
    try:
        with call.conn.transaction():
            back = _AGAIN[entry["done"]](call, entry)
            if not back:
                raise psycopg.Rollback
    except (*_NOT_AS_IT_WAS, needs.NeedError):
        return False
    return back


def _link_again(call: needs.Call, entry: dict) -> bool:
    return link_review.put_back(call.conn, uuid.UUID(entry["id"]), owner=call.agent, when=entry["at"],
                                others=entry["others"])


def _merge_again(call: needs.Call, entry: dict) -> bool:
    merges.again(call.conn, entry["merge"])
    return True


def _words_again(call: needs.Call, entry: dict) -> bool:
    return way_back.undo(call, uuid.UUID(entry["batch"]))["undone"] > 0


def _layout_again(call: needs.Call, entry: dict) -> bool:
    conn, id_ = call.conn, uuid.UUID(entry["id"])
    record, payload = conn.execute("SELECT atom_id, payload FROM atom_revision WHERE id = %s", (id_,)).fetchone()
    body = legacy_entities.as_atom_payload(verbatim.overlay(conn, "atom", id_, payload))
    if tags.lay_out(conn, record, lambda now, _: (body, False) if _alike(conn, now, entry["left"]) else None,
                    agent=call.agent, reason="what Catalyst did is put back") is None:
        return False
    conn.execute("UPDATE catalyst_tidy SET revision = %s WHERE atom_id = %s", (id_, record))
    return True


_AGAIN = {"linked": _link_again, "merged": _merge_again, "typos": _words_again, "tidied": _layout_again}
