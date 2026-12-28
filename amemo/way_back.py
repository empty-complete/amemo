"""«Отменить» after a batch was reverted («Вернуть всё», «Убрать все» of «Изменения», «Вернуть» at a corrected word;
design of 27 December, part 6, points 5 and 6).

The reverting of a batch (records.revert) is itself new revisions, statuses and retired links, and reverting that one
does not bring the batch back: it knows neither the statuses of the records it left alone nor the questions it closed
nor the links. So revert() looks at the records and the links before and after, and what has changed is kept for the
person who pressed, as «Новое» keeps an answer (need_answer: ids, statuses and times, never a text, 90 days). undo()
puts exactly that back: the texts as new revisions, the statuses, the questions asked again, the links as new rows of
the same author, with the decisions of Catalyst behind them. A record that was changed since stays as it is now, with
its links, and is named.

What is put back stands in changesets marked with the batch (authorship.back_report): it can be reverted once more,
and put back once more.

A batch of a cloud crystal is reverted by its server, and the server keeps the way back: undo() asks it there."""
from __future__ import annotations

import uuid
from collections.abc import Callable
from contextlib import nullcontext
from datetime import datetime, timezone

from . import authorship, identity, link_review, merges, needs, records, sync
from .ids import uuid7

KIND = "revert"                             # need_answer.kind; its key is revert:<the batch>


# --- the reverting keeps what it takes ---

def revert(conn, batch: uuid.UUID, act: Callable[[], dict], *, agent: str) -> dict:
    """act — the reverting of the batch → its answer and undoable: is there a way back. There is none for an agent, for
    a batch that had nothing to revert, and where the revert did more than undo() puts back: an accepted version that
    waits again, a waiting text without a question, a record left with no text."""
    if not agent.startswith(identity.PERSON_PREFIX):
        return {**act(), "undoable": False}
    with conn.transaction():
        batches = [batch, *records.put_back(conn, batch)]
        ids = [r[0] for r in conn.execute("SELECT DISTINCT atom_id FROM atom_revision "
                                          "WHERE changeset_id = ANY(%s::uuid[]) ORDER BY atom_id",
                                          (batches,)).fetchall()]
        records._lock_many(conn, [("atom", i) for i in ids])            # in the order of revert itself
        before, links = needs._standing(conn, ids), _live(conn, batches, ids)
        out = act()
        after = needs._standing(conn, ids)
        gone = {r[0] for r in conn.execute("SELECT id FROM link WHERE id = ANY(%s::uuid[]) AND retired_at IS NOT NULL",
                                           (list(links),)).fetchall()}
        steps = needs._steps(before, after) if before.keys() == after.keys() else []
        asked = {f"atm:{s['record']}" for s in steps if s["closed"]}
        whole = before.keys() == after.keys() and not out.get("reopened") and asked.issuperset(out["declined"])
        entry = {"records": steps, "links": [{"link": str(i), "decisions": links[i]} for i in links if i in gone]}
        kept = whole and (steps or gone) and keep(conn, batch, entry, agent=agent)
    return {**out, "undoable": bool(kept)}


def keep(conn, batch: uuid.UUID, entry: dict, *, agent: str) -> str | None:
    key = f"{KIND}:{batch}"
    return needs.keep(conn, identity.ensure(conn, agent), key, KIND, KIND, [{"key": key, **entry}])


def _live(conn, batches: list[uuid.UUID], ids: list[uuid.UUID]) -> dict[uuid.UUID, list]:
    """The live links of the batches and of their records, the only ones a revert can end → the decisions of Catalyst
    behind each: [id, when]."""
    return dict(conn.execute(
        "SELECT l.id, (SELECT coalesce(jsonb_agg(jsonb_build_array(p.id, p.decided_at) ORDER BY p.id), '[]'::jsonb) "
        "FROM link_proposal p WHERE p.link_id = l.id AND p.state = 'published') FROM link l WHERE l.retired_at IS NULL "
        "AND (l.changeset_id = ANY(%(batches)s::uuid[]) OR l.src_atom = ANY(%(ids)s::uuid[]) "
        "OR l.dst_atom = ANY(%(ids)s::uuid[])) ORDER BY l.id", {"batches": batches, "ids": ids}).fetchall())


# --- «Отменить» ---

def undo(call: needs.Call, batch: uuid.UUID) -> dict:
    """Put back what the last reverting of the batch by this person took → {undone, links, skipped: [{ref, code}]}: how
    many records and links, and the records that were changed since (changed_since). All of them were — 409 with the
    same names; it is put back already — 409 already_undone; it was not reverted here — 404."""
    from . import api
    conn, there = call.conn, api._changeset_remote(call.conn, batch)
    if there is not None and there[1]:
        return _undo_there(call, there[0], batch)
    with sync.local_writes(conn, there[0]) if there else nullcontext(), conn.transaction():
        row = conn.execute("SELECT id, undo->'rows'->0, undone_at FROM need_answer WHERE person = %s AND key = %s "
                           "ORDER BY at DESC, id DESC LIMIT 1 FOR UPDATE",      # a second press waits here
                           (call.person, f"{KIND}:{batch}")).fetchone()
        if row is None:
            raise needs.NeedError("this batch was not reverted by you", code="not_found", status=404)
        if row[2] is not None:
            raise needs._undone()
        out = (_merged if "merge" in row[1] else _put_back)(call, batch, row[1])
        conn.execute("UPDATE need_answer SET undone_at = now() WHERE id = %s", (row[0],))
    return out


def _undo_there(call: needs.Call, remote: sync.Remote, batch: uuid.UUID) -> dict:
    """The server reverted the batch and puts it back; the copy catches up. A batch that left in several units is
    several batches there: what went back before a lost connection is not asked for twice."""
    from . import api
    conn, refusal = call.conn, None
    out = {"undone": 0, "links": 0, "skipped": []}
    for unit in sync.batches_there(conn, remote, batch):
        try:
            made = sync.forward(conn, remote, "POST", f"/api/v1/changesets/{unit}/revert/undo", None, agent=call.agent)
        except sync.SyncError as e:
            if e.code not in ("already_undone", "changed_since"):
                raise
            if refusal is None or e.code == "changed_since":
                refusal = e
            made = {"undone": 0, "links": 0, "skipped": e.extra.get("skipped") or []}
        out = {k: out[k] + made[k] for k in out}
    api._catch_up(conn, remote, call.store)
    if refusal is not None and not out["undone"] and not out["links"]:
        raise needs._moved(out["skipped"]) if refusal.code == "changed_since" else refusal
    # Catalyst of this member goes on with the new row of his link: his decision stands behind it here
    conn.execute("UPDATE link_proposal p SET link_id = n.id FROM link o JOIN link n ON n.rel = o.rel "
                 "AND n.src_atom = o.src_atom AND n.dst_atom = o.dst_atom AND n.agent = o.agent "
                 "AND n.retired_at IS NULL WHERE p.link_id = o.id AND p.state = 'published' AND o.changeset_id = %s "
                 "AND o.retired_at IS NOT NULL", (batch,))
    return out


def _merged(call: needs.Call, _batch: uuid.UUID, entry: dict) -> dict:
    """The batch had merged two records, and its reverting took them apart (merges.undo)."""
    try:
        made = merges.again(call.conn, entry["merge"])
    except merges.MergeError as e:
        if e.why == "already_undone":
            raise needs._undone() from None
        raise needs._moved([{"ref": entry["ref"], "code": "changed_since"}]) from None
    return {"undone": 2, "links": sum(1 for m in made["moved"] if m["how"] == "moved"), "skipped": []}


def _put_back(call: needs.Call, batch: uuid.UUID, entry: dict) -> dict:
    conn = call.conn
    links = {r[0]: r[1:] for r in conn.execute(
        "SELECT id, rel, src_atom, dst_atom, note, qualifiers, confidence, agent FROM link WHERE id = ANY(%s::uuid[])",
        ([x["link"] for x in entry["links"]],)).fetchall()}
    records._ensure_agent(conn, call.agent)
    last = records._lock_many(conn, [("atom", i) for i in sorted(
        {uuid.UUID(s["record"]) for s in entry["records"]} | {end for link in links.values() for end in link[1:3]})])
    at = max(datetime.now(timezone.utc), last) if last else datetime.now(timezone.utc)

    def package(agent: str) -> uuid.UUID:
        return records._new_changeset(conn, agent=agent, activity=None, reason=f"undo of the revert of {batch}",
                                      state="approved", check_report=authorship.back_report(batch), at=at)
    whole = package(call.agent)
    stay: dict[uuid.UUID, None] = {}
    undone = back = 0
    for step in entry["records"]:
        record = uuid.UUID(step["record"])
        if needs._changed(conn, step):
            stay[record] = None
        else:
            needs._record_back(call, record, step, at, whole)
            undone += 1
    symmetric = merges._symmetric(conn)
    for x in entry["links"]:
        link = links[uuid.UUID(x["link"])]
        moved = _changed_end(conn, link, x["decisions"], link[0] in symmetric, stay)
        if moved is not None:
            stay[moved] = None
            continue
        _link_back(conn, uuid.UUID(x["link"]), link, x["decisions"], link[0] in symmetric, whole, package, at)
        back += 1
    skipped = [{"ref": f"atm:{record}", "code": "changed_since"} for record in stay]
    if not undone and not back:
        raise needs._moved(skipped)
    return {"undone": undone, "links": back, "skipped": skipped}


def _changed_end(conn, link: tuple, decisions: list, symmetric: bool, stay: dict) -> uuid.UUID | None:
    """The record for which a link does not go back: it stays as it is now, its text is no longer the one Catalyst
    decided about, or the person has withdrawn the link since. None — the link goes back."""
    rel, src, dst = link[:3]
    for end in (src, dst):
        if end in stay:
            return end
    for id_, _ in decisions:
        for end, n in conn.execute("SELECT src_atom, src_revision FROM link_proposal WHERE id = %(id)s UNION ALL "
                                   "SELECT dst_atom, dst_revision FROM link_proposal WHERE id = %(id)s",
                                   {"id": id_}).fetchall():
            if _number(conn, end, n) is None:
                return end
    return src if link_review._vetoed(conn, rel, src, dst, symmetric) else None


def _number(conn, record: uuid.UUID, n: int) -> int | None:
    """The number of the current revision, when it is the very text of revision n."""
    row = conn.execute("SELECT c.n FROM atom_current c JOIN atom_revision r ON r.atom_id = c.atom_id "
                       "AND r.content_hash = c.content_hash WHERE c.atom_id = %s AND r.n = %s", (record, n)).fetchone()
    return row and row[0]


def _link_back(conn, old: uuid.UUID, link: tuple, decisions: list, symmetric: bool, whole: uuid.UUID,
               package: Callable[[str], uuid.UUID], at: datetime) -> None:
    """The link as a new row: a retired one never comes back. One that somebody has made anew meanwhile is enough. A
    link of Catalyst is alone in a changeset of his, as he makes it: by that he can end it himself, on a server too."""
    rel, src, dst, note, qualifiers, confidence, agent = link
    if records._active_link(conn, rel, [(src, dst), *([(dst, src)] if symmetric else [])]) is not None:
        return
    his = agent == link_review.PUBLISHER or agent.startswith(authorship.KEEPER_THERE)
    new = uuid7()
    merges._insert_link(conn, new, rel, src, dst, note, qualifiers, confidence, package(agent) if his else whole, agent,
                        at)
    for id_, when in decisions:
        a, a_n, b, b_n = conn.execute("SELECT src_atom, src_revision, dst_atom, dst_revision FROM link_proposal "
                                      "WHERE id = %s", (id_,)).fetchone()
        conn.execute("UPDATE link_proposal SET state = 'published', pending_reason = NULL, link_id = %s, "
                     "src_revision = %s, dst_revision = %s, decided_at = %s WHERE id = %s AND state = 'stale'",
                     (new, _number(conn, a, a_n), _number(conn, b, b_n), when, id_))
        conn.execute("UPDATE link_review SET link_id = %s WHERE proposal_id = %s AND link_id = %s "
                     "AND outcome = 'applied'", (new, id_, old))
