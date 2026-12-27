"""The progress of a running pass for the owner's own interface (Catalyst's crystal, the status bar, the chat panel).

Read-only: everything comes from what a pass already records. A linker run pages through its window with
amemo_link_changes and the server keeps the position (maintenance_run.scan_cursor, scan_seen); its proposals carry
proposer_run_id and created_at (link_proposal, enrich_proposal). A reviewer run stages verdicts (link_review).

A verifier run keeps its batch in maintenance_run.scan_cursor and stages verdicts (catalyst_verdict).

progress() answers: is a pass running, which run and phase, how far (seen of total for the linker and the verifier), the latest
records it read with their titles, the latest proposals and verdicts with the records they touch, and a summary of
the last finished pass. Titles are shown to the owner only (the HTTP route checks that).
"""
from __future__ import annotations

import json
from datetime import datetime

from .. import enrichment, lang, link_review, private, review, visibility
from ..catalyst import scope
from . import access, runs
from .scan import INACTIVE, NOT_CARD, TEXT_JOIN, TEXT_TIME

RECENT = 12
# what the running run does: the linker reads changed records, the reviewer judges proposals, the verifier checks
# queued records against their sources
PHASE = {"linker": "reading", "reviewer": "reviewing", "verifier": "verifying"}
# what a proposal did to a record, one word for the crystal's chip
ENRICH_OUTCOME = {"group": "grouped", "classify": "classified", "split": "split"}
VERDICT_OUTCOME = {"accept": "accepted", "reject": "rejected", "defer": "deferred", "counter": "countered"}

_T = TEXT_TIME           # the window of scan.changed: a renamed record is neither read nor counted again
_WINDOW = (f"FROM atom_current c JOIN atom a ON a.id = c.atom_id {TEXT_JOIN} WHERE a.status <> ALL(%s) AND {NOT_CARD} "
           f"AND {_T} <= %s "
           f"AND (%s::timestamptz IS NULL OR {_T} > %s)")


def _iso(v: datetime | None) -> str | None:
    return v.isoformat() if v else None


def _label(value) -> str:
    return private.strip(lang.pick(value) or "").strip()


def _labels(conn, ids) -> dict[str, str]:
    ids = list(dict.fromkeys(str(i) for i in ids))
    if not ids:
        return {}
    rows = conn.execute("SELECT atom_id, payload->'label' FROM atom_current WHERE atom_id = ANY(%s::uuid[])",
                        (ids,)).fetchall()
    return {str(r[0]): _label(r[1]) for r in rows}


def _scan(conn, run: dict) -> dict:
    """Total of the linker's window and the latest records it read (up to the server-side position)."""
    since, until = run["interval_start"], run["interval_end"]
    if until is None:
        return {"total": None, "seen": 0, "recent": []}
    args = (list(INACTIVE), until, since, since)
    window = (f"{_WINDOW} AND {visibility.sql('a')} AND {access.writable_sql('a')} "
              f"AND {runs.delegated_sql('%s::uuid', 'ARRAY[a.id]')}")
    if scope.current_step() is not None:
        args += (run["id"],)
    total = conn.execute(f"SELECT count(*) {window}", args).fetchone()[0]
    seen = run["scan_seen"] or 0
    if not seen:
        return {"total": total, "seen": 0, "recent": []}
    # the cursor is the position after the last page; without one the window was read to its end (or from the start)
    cursor = run["scan_cursor"]
    if cursor:
        from .scan import _decode

        t, atom = _decode(cursor)
        bound, bound_args = f" AND ({_T}, c.atom_id) <= (%s, %s::uuid)", (t, atom)
    else:
        bound, bound_args = "", ()
    rows = conn.execute(f"SELECT c.atom_id, c.payload->'label' {window}{bound} ORDER BY {_T} DESC, c.atom_id DESC "
                        f"LIMIT %s", (*args, *bound_args, min(seen, RECENT))).fetchall()
    seen = min(seen, conn.execute(f"SELECT count(*) {window}{bound}", (*args, *bound_args)).fetchone()[0])
    return {"total": total, "seen": seen, "recent": [{"ref": f"atm:{r[0]}", "label": _label(r[1])} for r in reversed(rows)]}


def _stage(flags) -> int | None:
    """The size of the whole verify stage from a verifier run's flags (stage:N), None for a run without it."""
    for flag in flags or ():
        key, _, value = flag.partition(":")
        if key == "stage" and value.isdigit():
            return int(value)
    return None


def _verified(conn, run: dict, binding: str) -> dict:
    """The verify stage of this pass, over every chunk: its size (the stage:N flag; a run without it counts its own
    batch from maintenance_run.scan_cursor), how many items its runs have answered and the titles of the latest
    records they answered. The stage's runs are the verifier runs since the latest linker run."""
    stage = _stage(run["flags"])
    if stage is None:
        issued = json.loads(run["scan_cursor"]) if run["scan_cursor"] else None
        ids = [run["id"]]
        total = len(issued) if issued is not None else None
    else:
        ids = [r[0] for r in conn.execute(
            f"SELECT id FROM maintenance_run r WHERE {binding} AND role = 'verifier' AND started_at <= %s "
            "AND started_at >= coalesce((SELECT max(started_at) FROM maintenance_run r "
            f"WHERE role = 'linker' AND started_at <= %s AND {binding}), '-infinity')",
            (run["started_at"], run["started_at"])).fetchall()]
        if run["id"] not in ids:
            ids.append(run["id"])
        total = stage
    # the items the stage was given: a refuted record also gets a published recommendation on the semantic_doubt
    # item the keeper itself creates when its chunk is sealed (verify._seal), and that follow-up is not one more
    # answer. A doubt item another model left is real work of the stage (verify.NOT_OWN_CHECK issues it) and counts
    from ..authorship import KEEPER_AGENT as KEEPER

    answered = (" FROM catalyst_verdict v JOIN review_item ri ON ri.id = v.review_item_id "
                "WHERE v.run_id = ANY(%s::uuid[]) "
                "AND NOT (ri.reason = 'semantic_doubt' AND ri.created_by IS NOT DISTINCT FROM %s) "
                f"AND {review.visible_item()}")
    seen = conn.execute("SELECT count(*)" + answered, (ids, KEEPER)).fetchone()[0]
    rows = conn.execute("SELECT ri.record_id" + answered + " ORDER BY v.created_at DESC, v.id DESC LIMIT %s",
                        (ids, KEEPER, RECENT)).fetchall()
    labels = _labels(conn, [r[0] for r in rows])
    if total is not None:
        seen = min(seen, total)
    return {"total": total, "seen": seen,
            "recent": [{"ref": f"atm:{r[0]}", "label": labels.get(str(r[0]), "")} for r in reversed(rows)]}


def _events(conn, run_ids: list, since: datetime) -> tuple[list[dict], dict]:
    """The latest proposals and verdicts of this pass, each with the record it touched, and the counts."""
    counted = access.counted_sql("p.pending_reason")
    lp = (f" FROM link_proposal p WHERE p.proposer_run_id=ANY(%s::uuid[]) AND {counted} "
          f"AND {link_review.visible_proposal()}")
    ep = (f" FROM enrich_proposal p WHERE p.proposer_run_id=ANY(%s::uuid[]) AND {counted} "
          f"AND {enrichment.visible_proposal()}")
    rv = (" FROM link_review r JOIN link_proposal p ON p.id=r.proposal_id WHERE r.reviewer_run_id=ANY(%s::uuid[]) "
          f"AND {access.counted_sql('r.void_reason')} AND {link_review.visible_proposal()} "
          f"AND {runs.delegated_sql('r.reviewer_run_id', 'ARRAY[p.src_atom,p.dst_atom]')}")
    links = conn.execute("SELECT id, src_atom, created_at" + lp + " ORDER BY created_at DESC LIMIT %s",
                         (run_ids, RECENT)).fetchall()
    enrich = conn.execute("SELECT id, op, atoms[1], created_at" + ep + " ORDER BY created_at DESC LIMIT %s",
                          (run_ids, RECENT)).fetchall()
    verdicts = conn.execute("SELECT r.id, r.verdict, p.src_atom, r.created_at" + rv + " ORDER BY r.created_at DESC LIMIT %s",
                            (run_ids, RECENT)).fetchall()
    counts = conn.execute(f"SELECT (SELECT count(*){lp}), (SELECT count(*){ep} AND op='group'), "
                          f"(SELECT count(*){ep} AND op<>'group'), (SELECT count(*){rv})", (run_ids,) * 4).fetchone()
    raw = ([(f"link:{r[0]}", r[1], "linked", r[2]) for r in links]
           + [(f"enrich:{r[0]}", r[2], ENRICH_OUTCOME.get(r[1], r[1]), r[3]) for r in enrich]
           + [(f"review:{r[0]}", r[2], VERDICT_OUTCOME.get(r[1], r[1]), r[3]) for r in verdicts])
    raw = sorted((e for e in raw if e[3] >= since), key=lambda e: e[3])[-RECENT:]
    labels = _labels(conn, [e[1] for e in raw])
    events = [{"id": e[0], "ref": f"atm:{e[1]}", "label": labels.get(str(e[1]), ""), "outcome": e[2],
               "at": _iso(e[3])} for e in raw]
    return events, {"links": counts[0], "groups": counts[1], "other": counts[2], "verdicts": counts[3]}


def progress(conn) -> dict:
    binding = runs.delegated_sql("r.id", "ARRAY[]::uuid[]")
    running = conn.execute(
        "SELECT id, role, started_at, interval_start, interval_end, scan_cursor, scan_seen, scan_complete_at, flags "
        f"FROM maintenance_run r WHERE {binding} AND state = 'running' ORDER BY started_at DESC LIMIT 1").fetchone()
    st = conn.execute("SELECT last_result, last_reasons, last_run_at FROM maintenance_state WHERE id = 1"
                      ).fetchone()
    last = None
    if st and st[0]:
        last = {"result": st[0], "reasons": list(st[1] or []), "finished_at": _iso(st[2])}
    if running is None:
        if last and last["finished_at"] and last["result"] in ("done", "failed"):
            # the runs of the pass that finished last: a recorded done or failed result always comes from a pass
            # that started with its linker run, and every run of it (the reviewer, the verifier's chunks) ends
            # before the result is written. So the pass is the latest linker run finished by then and what follows
            # it, however long the reviewer and verify stages took
            linker = conn.execute(
                f"SELECT started_at FROM maintenance_run r WHERE {binding} AND role = 'linker' AND finished_at <= %s "
                "ORDER BY started_at DESC LIMIT 1", (st[2],)).fetchone()
            ids = [r[0] for r in conn.execute(
                f"SELECT id FROM maintenance_run r WHERE {binding} AND finished_at <= %s AND started_at >= %s "
                "ORDER BY started_at", (st[2], linker[0])).fetchall()] if linker else []
            if ids:
                start = conn.execute("SELECT min(started_at) FROM maintenance_run WHERE id = ANY(%s::uuid[])",
                                     (ids,)).fetchone()[0]
                last["proposed"] = _events(conn, ids, start)[1]
        return {"running": False, "run": None, "phase": None, "total": None, "seen": 0, "recent": [],
                "events": [], "proposed": None, "last": last}
    keys = ("id", "role", "started_at", "interval_start", "interval_end", "scan_cursor", "scan_seen",
            "scan_complete_at", "flags")
    run = dict(zip(keys, running))
    # the pass: this run and, for a reviewer, the linker run just before it
    ids = [run["id"]]
    start = run["started_at"]
    if run["role"] == "reviewer":
        prev = conn.execute(f"SELECT id, started_at FROM maintenance_run r WHERE {binding} AND role = 'linker' AND started_at < %s "
                            "ORDER BY started_at DESC LIMIT 1", (run["started_at"],)).fetchone()
        if prev:
            ids.append(prev[0])
            start = prev[1]
    if run["role"] == "linker":
        scanned = _scan(conn, run)
    elif run["role"] == "verifier":
        scanned = _verified(conn, run, binding)
    else:
        scanned = {"total": None, "seen": 0, "recent": []}
    events, proposed = _events(conn, ids, start)
    return {"running": True,
            "run": {"id": str(run["id"]), "role": run["role"], "started_at": _iso(run["started_at"])},
            "phase": PHASE.get(run["role"], "reviewing"),
            "total": scanned["total"], "seen": scanned["seen"], "recent": scanned["recent"],
            "events": events, "proposed": proposed, "last": last}
