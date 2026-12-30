"""«Журнал» of the page «Работа в фоне» (GET /maintenance/passes): one row for a pass, the newest first, and what came
out of it.

Read-only. The runs of a pass carry its mark (runs.pass_mark); what it did stands in the list of done things
(catalyst.done) by its time, the tokens in the journal of starts (model_run): a start names its run, or by the id of
the mark the pass itself when it was a question without a run (the notes read before the first run, the tidying after
the last). A pass that is still going on is not in the list. Only numbers and codes leave it: no title and no text."""
from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta

from ..catalyst import done
from . import runner, runs

LIMIT = 60
MARGIN = timedelta(minutes=2)            # plain repeats are joined before the first run, sealing comes after the last


def passes(conn) -> list[dict]:
    """[{id, started_at, finished_at, result, reason, groups: [{group, n}], tokens, partial}]. result: done, stopped (by
    the person) or failed; tokens — null when no model was started or none said a number; partial — at least so many."""
    found: dict[str, list] = {}
    for row in conn.execute(
            "SELECT r.id, r.state, r.reason, r.started_at, r.finished_at, r.flags FROM maintenance_run r "
            "WHERE r.started_at >= %s AND EXISTS (SELECT 1 FROM unnest(r.flags) f WHERE starts_with(f, 'pass:')) "
            "ORDER BY r.started_at, r.id", (done._since(),)).fetchall():
        found.setdefault(runs.pass_mark(row[5]), []).append(row)
    marks = [mark for mark, rows in found.items() if all(r[1] != "running" and r[4] for r in rows)][-LIMIT:]
    starts = [_starts(conn, mark, found[mark]) for mark in marks]
    begins = [min([found[mark][0][3], *(u[0] for u in used)]) for mark, used in zip(marks, starts)]
    things = done._things(conn, since=min(begins) - MARGIN) if begins else []
    out = []
    for mark, begin, used in zip(marks, begins, starts):
        rows = found[mark]
        ends = max([*(r[4] for r in rows), *(u[1] for u in used)])
        groups = Counter(t[0] for t in things if begin - MARGIN <= t[2] <= ends + MARGIN)
        said = [sum(n or 0 for n in u[2:]) for u in used if any(n is not None for n in u[2:])]
        bad = next((r for r in rows if r[1] == "failed" or r[1] == "skipped" and _down(r[2])), None)
        stopped = any(r[2] == runs.STOPPED for r in rows)
        out.append({"id": mark.removeprefix("pass:"), "started_at": begin.isoformat(), "finished_at": ends.isoformat(),
                    "result": "stopped" if stopped else "failed" if bad else "done",
                    "reason": bad[2] if bad and not stopped else None,
                    "groups": [{"group": name, "n": n} for name, n in
                               sorted(groups.items(), key=lambda g: (-g[1], done.GROUPS.index(g[0])))],
                    "tokens": sum(said) if said else None, "partial": len(said) < len(used)})
    return _with_last(conn, out[::-1])


def _starts(conn, mark: str, rows: list) -> list[tuple]:
    """The starts of a model in this pass: when they began and ended, and their tokens."""
    return conn.execute(
        "SELECT started_at, finished_at, input, cache_write, cache_read, output FROM model_run "
        "WHERE ref_kind = 'pass' AND ref = ANY(%s::uuid[])", ([runs.pass_id([mark]), *(r[0] for r in rows)],)
    ).fetchall()


def _down(reason: str | None) -> bool:
    """The program or the account did not let him work; a limit, a turn and the word of the person are no fault."""
    code = runner.reasonless(reason)
    return code in runner.CLIENT_DOWN and code not in runner.WAITS


def _with_last(conn, rows: list[dict]) -> list[dict]:
    """A pass that ended before its first run (the program is signed out, the week is used) left no run: it is known
    only as the last result."""
    st = runs.state(conn)
    result, begin, end = st["last_result"], st["last_started_at"], st["last_run_at"]
    if result not in ("failed", "refused", "skipped") or not (begin and end) or end < done._since():
        return rows
    if rows and begin <= datetime.fromisoformat(rows[0]["finished_at"]) + MARGIN:
        return rows
    reasons = list(st["last_reasons"] or [])
    if reasons and runner.reasonless(reasons[0]) in runner.WAITS:
        return rows
    return [{"id": None, "started_at": begin.isoformat(), "finished_at": end.isoformat(), "result": "failed",
             "reason": reasons[0] if reasons else None, "groups": [], "tokens": None, "partial": False}, *rows]
