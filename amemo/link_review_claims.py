"""Pending review operations over the link review store (migration 0014): claim, release, resolve.

A reviewer run claims pending proposals under a DB lease (link_review.CLAIM_LEASE, FOR UPDATE SKIP LOCKED), reads
both pinned revisions in full (privacy-stripped) and stages one verdict per proposal. resolve() never publishes: it
writes one staged link_review row, the durable idempotency record of (proposal, run). The model fields stay NULL —
a running headless reviewer reports its model only at exit — and the claim stays with the reviewer until the trusted
runner seals the runs and applies or voids the verdict (link_review.py), which also releases the claim.
"""
from __future__ import annotations

import uuid

from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from . import link_review as lr
from . import verbatim
from .ids import uuid7

MAX_LIMIT = 20
_END_KEYS = ("ref", "revision", "quote", "start", "end")


def _pid(value) -> uuid.UUID:
    try:
        return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))
    except ValueError:
        raise lr.NotFound("proposal_missing", f"{value!r}: no such proposal") from None


def _pinned(p: dict, side: str) -> lr._End:
    return lr._End(p[f"{side}_atom"], p[f"{side}_revision"], p[f"{side}_quote"], p[f"{side}_start"], p[f"{side}_end"])


def _end_json(e: lr._End) -> dict:
    return {"ref": f"atm:{e.atom}", "revision": e.revision, "quote": e.quote, "start": e.start, "end": e.end}


# --- claim -----------------------------------------------------------------------------------------------------

_CANDIDATES = """
SELECT p.*, rs.payload AS src_payload, rd.payload AS dst_payload, rs.id AS src_revision_id, rd.id AS dst_revision_id
FROM link_proposal p
JOIN atom sa ON sa.id = p.src_atom
JOIN atom da ON da.id = p.dst_atom
JOIN atom_current cs ON cs.atom_id = p.src_atom AND cs.n = p.src_revision
JOIN atom_current cd ON cd.atom_id = p.dst_atom AND cd.n = p.dst_revision
JOIN atom_revision rs ON rs.atom_id = p.src_atom AND rs.n = p.src_revision
JOIN atom_revision rd ON rd.atom_id = p.dst_atom AND rd.n = p.dst_revision
WHERE {visible} AND {startable} AND p.state = 'pending' AND p.id > %(after)s
  AND (p.claimed_by IS NULL OR p.claimed_until <= now())
  AND p.proposer_run_id <> %(run)s
  AND NOT coalesce(p.proposer_model = %(model)s::text, false)
  AND sa.status <> ALL(%(inactive)s) AND da.status <> ALL(%(inactive)s)
  AND NOT EXISTS (SELECT 1 FROM link_review r WHERE r.proposal_id = p.id
                  AND (r.reviewer_run_id = %(run)s OR r.outcome = 'staged'))
ORDER BY p.id
LIMIT %(batch)s
"""

# Lock one chosen candidate only if no concurrent reviewer holds it or claimed it since the unlocked read.
_TAKE = """
SELECT id FROM link_proposal p
WHERE {visible} AND id = %(id)s AND state = 'pending' AND (claimed_by IS NULL OR claimed_until <= now())
  AND NOT EXISTS (SELECT 1 FROM link_review r WHERE r.proposal_id = p.id
                  AND (r.reviewer_run_id = %(run)s OR r.outcome = 'staged'))
FOR UPDATE SKIP LOCKED
"""


def _candidates() -> str:
    """The pending proposals a reviewer may read; one whose link cannot be written is not worth a run."""
    return _CANDIDATES.format(visible=lr.visible_proposal(), startable=lr.startable_sql())


def _item(conn, run: lr._Run, p: dict) -> dict | None:
    """The claim view of a candidate, or None when an end is unreadable, vetoed or its quote no longer sits in the
    privacy-stripped text of its revision, when the vocabulary lost the relation, or when the link of another
    program that already stopped this proposal still stands (external_link): a verdict could not be written."""
    try:
        concept = lr._concept(conn, p["rel"])
    except lr.Invalid:
        return None
    if p["pending_reason"] == "external_link":
        link = lr._active_link(conn, p["rel"], p["src_atom"], p["dst_atom"], bool(concept.get("symmetric")))
        if link is not None and not lr._manual(link[1]):
            return None
    ends = {}
    for side in ("src", "dst"):
        e = _pinned(p, side)
        # the quote indexes the exact text (new proposals) or the canonical one (proposals made before exact reads);
        # the reviewer reads the text its offsets index, the exact one first
        texts = [lr.revision_text(b) for b in verbatim.payloads(conn, "atom", p[f"{side}_revision_id"],
                                                                 p[f"{side}_payload"])]
        text = next((t for t in texts if t[e.start:e.end] == e.quote), None)
        if not lr.can_read(conn, run, e.atom) or text is None:
            return None
        ends[side] = {**_end_json(e), "text": text}
    if lr._vetoed(conn, p["rel"], p["src_atom"], p["dst_atom"], bool(concept.get("symmetric"))):
        return None
    return {"proposal_id": str(p["id"]), "rel": p["rel"], "symmetric": bool(concept.get("symmetric")),
            "rules_version": p["rules_version"], "reason": p["reason"], "origin": p["origin"],
            "src": ends["src"], "dst": ends["dst"], "proposer": {"run_id": str(p["proposer_run_id"])}}


@lr.bound("reviewer")
def claim(conn, *, principal, limit: int = 1) -> list[dict]:
    """Lease up to `limit` pending proposals to this reviewer run. Never returns its own proposals, ones it already
    decided, ones with a staged verdict awaiting sealing, ones proposed by the same exact model, stale revisions,
    inactive, unreadable or vetoed ends. Concurrent reviewers skip each other's locked rows."""
    run = principal
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= MAX_LIMIT:
        raise lr.Invalid("limit_invalid", f"limit is an integer from 1 to {MAX_LIMIT}")
    out: list[dict] = []
    with conn.transaction():
        lr._open_run(conn, run)
        after = uuid.UUID(int=0)
        with conn.cursor(row_factory=dict_row) as cur:
            while len(out) < limit:
                rows = cur.execute(_candidates(),
                                   {"after": after, "run": run.run_id, "model": run.model,
                                    "inactive": list(lr.INACTIVE), "batch": max(limit * 4, 20)}).fetchall()
                for p in rows:
                    if len(out) >= limit:
                        break
                    item = _item(conn, run, p)
                    if item is not None and conn.execute(_TAKE.format(visible=lr.visible_proposal()),
                                                         {"id": p["id"], "run": run.run_id}).fetchone():
                        out.append(item)
                if not rows:
                    break
                after = rows[-1]["id"]
            ids = [uuid.UUID(i["proposal_id"]) for i in out]
            if ids:
                leased = dict(conn.execute(
                    "UPDATE link_proposal SET claimed_by = %s, claimed_until = now() + %s WHERE id = ANY(%s) "
                    "RETURNING id, claimed_until", (run.run_id, lr.CLAIM_LEASE, ids)).fetchall())
                for item in out:
                    item["claimed_until"] = leased[uuid.UUID(item["proposal_id"])].isoformat()
    return out


def waiting(conn) -> bool:
    """Is there a pending proposal that a new reviewer run could claim now?"""
    run = lr._Run(uuid.UUID(int=0), "reviewer", None, "unknown")
    after = run.run_id
    with conn.cursor(row_factory=dict_row) as cur:
        while rows := cur.execute(_candidates(),
                                  {"after": after, "run": run.run_id, "model": run.model,
                                   "inactive": list(lr.INACTIVE), "batch": MAX_LIMIT}).fetchall():
            if any(_item(conn, run, p) is not None for p in rows):
                return True
            after = rows[-1]["id"]
    return False


# --- release ---------------------------------------------------------------------------------------------------

def _lock(conn, pid: uuid.UUID) -> dict:
    with conn.cursor(row_factory=dict_row) as cur:
        p = cur.execute(f"SELECT *, claimed_until > now() AS lease_live FROM link_proposal p WHERE id = %s "
                        f"AND {lr.visible_proposal()} FOR UPDATE",
                        (pid,)).fetchone()
    if p is None:
        raise lr.NotFound("proposal_missing", f"{pid}: no such proposal")
    return p


def _holds(p: dict, run: lr._Run) -> bool:
    return p["state"] == "pending" and p["claimed_by"] == run.run_id and bool(p["lease_live"])


def _decided(conn, pid: uuid.UUID, run: lr._Run):
    with conn.cursor(row_factory=dict_row) as cur:
        return cur.execute("SELECT id, verdict, outcome FROM link_review WHERE proposal_id = %s "
                           "AND reviewer_run_id = %s ORDER BY id LIMIT 1", (pid, run.run_id)).fetchone()


@lr.bound("reviewer")
def release(conn, proposal_id, *, principal) -> dict:
    """Give back an undecided claim this run holds. A staged verdict keeps its claim until sealing."""
    run = principal
    pid = _pid(proposal_id)
    with conn.transaction():
        p = _lock(conn, pid)
        lr._open_run(conn, run)
        if not _holds(p, run) or _decided(conn, pid, run) is not None:
            raise lr.Conflict("claim_not_held", "this run holds no open claim on the proposal")
        conn.execute("UPDATE link_proposal SET claimed_by = NULL, claimed_until = NULL WHERE id = %s", (pid,))
    return {"proposal_id": str(pid), "released": True}


# --- resolve ---------------------------------------------------------------------------------------------------

def _check_current(conn, run: lr._Run, p: dict, *, full: bool) -> None:
    """Both pinned revisions readable and current; with full, also active ends and no owner veto."""
    concept = lr._concept(conn, p["rel"])
    src, dst = _pinned(p, "src"), _pinned(p, "dst")
    if full:
        lr._check_pair(conn, run, p["rel"], concept, src, dst)
        return
    for e, label in ((src, "src"), (dst, "dst")):
        cur = lr._current(conn, e.atom)
        if cur is None or not lr.can_read(conn, run, e.atom):
            raise lr.NotFound("revision_missing", f"{label}: no such atom")
        if cur[0] != e.revision:
            raise lr.Conflict("stale_revision", f"{label}: revision {e.revision} is not current ({cur[0]})")


def _counter(conn, run: lr._Run, p: dict, counter, warnings: list) -> dict:
    """Validate a counter {rel, src, dst, reason} on the same unordered atom pair; returns its stored JSON."""
    if not isinstance(counter, dict):
        raise lr.Invalid("counter_invalid", "counter is an object with rel, src, dst and reason")
    rel = counter.get("rel")
    concept = lr._concept(conn, rel)
    src, dst = lr._end(conn, counter.get("src"), "counter.src"), lr._end(conn, counter.get("dst"), "counter.dst")
    if {src.atom, dst.atom} != {p["src_atom"], p["dst_atom"]}:
        raise lr.Invalid("counter_other_pair", "a counter stays on the same two atoms")
    src, dst = lr._order(concept, src, dst)
    if rel == p["rel"] and (src.atom, dst.atom) == (p["src_atom"], p["dst_atom"]):
        raise lr.Invalid("counter_same", "a counter proposes another code or direction")
    reason = lr._strip_text(counter.get("reason"), "counter.reason", warnings)
    lr._check_pair(conn, run, rel, concept, src, dst)
    return {"rel": rel, "src": _end_json(src), "dst": _end_json(dst), "reason": reason}


def _answer(pid, review: dict, p: dict, warnings: list) -> dict:
    waiting = review["outcome"] == "staged" and review["verdict"] != "defer"
    return {"proposal_id": str(pid), "verdict_id": str(review["id"]), "verdict": review["verdict"],
            "outcome": review["outcome"], "state": p["state"],
            "pending_reason": "run_incomplete" if waiting else p["pending_reason"],
            "counter_proposal": None, "warnings": warnings}


@lr.bound("reviewer")
def resolve(conn, proposal_id, *, principal, verdict: str, reason: str, counter: dict | None = None) -> dict:
    """Stage this reviewer run's verdict on a proposal it holds. Idempotent per (proposal, run): the same verdict
    again returns the first answer; another verdict from the same run is run_reused. Never publishes."""
    run = principal
    if verdict not in lr.VERDICTS:
        raise lr.Invalid("verdict_invalid", f"{verdict!r}: a verdict is one of {', '.join(lr.VERDICTS)}")
    if (verdict == "counter") != (counter is not None):
        raise lr.Invalid("counter_invalid", "counter is given with the counter verdict and only with it")
    warnings: list[dict] = []
    reason = lr._strip_text(reason, "reason", warnings)
    pid = _pid(proposal_id)
    with conn.transaction():
        p = _lock(conn, pid)
        first = _decided(conn, pid, run)
        if first is not None:
            if first["verdict"] != verdict:
                raise lr.Conflict("run_reused", f"this run already gave {first['verdict']} on the proposal")
            return _answer(pid, first, p, [])
        lr._open_run(conn, run)
        if p["state"] == "stale" and p["claimed_by"] == run.run_id:
            raise lr.Conflict("stale_revision", "a pinned revision changed while this run held the claim")
        if not _holds(p, run):
            raise lr.Conflict("claim_not_held", "this run holds no open claim on the proposal")
        if p["proposer_run_id"] == run.run_id:
            raise lr.Denied("self_review", "a run cannot review its own proposal")
        stored = None
        if verdict in ("accept", "counter"):
            _check_current(conn, run, p, full=True)
        elif verdict == "reject":
            _check_current(conn, run, p, full=False)
        if verdict == "counter":
            stored = _counter(conn, run, p, counter, warnings)
        if not lr.access.permits_value(conn, [reason, stored]):
            raise lr.NotFound("reference_missing", "a review input is unavailable")
        review = {"id": uuid7(), "verdict": verdict, "outcome": "staged"}
        conn.execute("INSERT INTO link_review (id, proposal_id, reviewer_run_id, verdict, reason, counter) "
                     "VALUES (%s, %s, %s, %s, %s, %s)",
                     (review["id"], pid, run.run_id, verdict, reason, Jsonb(stored) if stored else None))
    return _answer(pid, review, p, warnings)
