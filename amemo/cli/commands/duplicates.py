"""amemo duplicates — дубликаты записей (спецификация 2026-12-15-amemo-duplicates-design, план, раздел 10).

amemo duplicates scan [--no-merge] — найти пары записей одной вещи во всех кристаллах этой базы (кроме командных
копий): явные дубликаты объединяет Каталист (если включено «Каталист объединяет явные дубликаты» и это не сервер
команды; --no-merge — только в очередь), остальные пары встают в очередь проверки с причиной «дубликат».
amemo duplicates undo ID — отменить объединение (пока остающуюся запись не правили).
amemo duplicates auto on|off — «Каталист объединяет явные дубликаты» (включено сразу; на сервере команды не действует).
"""
from __future__ import annotations

from . import add, group


def register(sub, shared) -> None:
    dup, inner = group(sub, shared, "duplicates", "Find records of one thing, merge obvious ones, undo a merge")
    p = add(inner, shared, "scan", "Find duplicate pairs: merge obvious ones and queue the rest for review", run_scan)
    p.add_argument("--no-merge", action="store_true", help="queue every pair for review, merge nothing")
    p = add(inner, shared, "undo", "Undo a merge while the remaining record is unchanged (person only)", run_undo)
    p.add_argument("id", metavar="ID", help="the merge id (shown on the record page and by scan --json)")
    p = add(inner, shared, "auto", "Let Catalyst merge obvious duplicates by itself, or only queue them (person only)",
            run_auto)
    p.add_argument("switch", choices=("on", "off"))


def _summary(d: dict) -> str:
    merged = len(d["merged"])
    lines = [f"Pairs found: {d['pairs']}. Merged: {merged}. Queued for review: {len(d['queued'])}."]
    for m in d["merged"]:
        lines.append(f"  merged {m['retired']} into {m['survivor']} (undo: amemo duplicates undo {m['id']})")
    for q in d["queued"]:
        lines.append(f"  queued {q['record']} with {q['pair']} ({q['rule']})")
    return "\n".join(lines)


def run_scan(ctx, args) -> int:
    from ... import api

    ctx.emit(api.duplicates_scan(ctx.connect(), agent=ctx.agent, merge=not args.no_merge), _summary)
    return 0


def run_undo(ctx, args) -> int:
    from ... import api

    done = api.merge_undo(ctx.connect(), args.id, agent=ctx.agent)
    ctx.emit(done, lambda d: f"Undone: {d['retired']} is separate from {d['survivor']} again")
    return 0


def run_auto(ctx, args) -> int:
    from ...maintenance import runs
    from ..errors import USAGE, CliError

    if not ctx.agent.startswith("person:"):
        raise CliError(f"only a person (person:) changes this setting, not {ctx.agent}", exit=USAGE, code="forbidden")
    state = runs.set_flags(ctx.connect(), auto_merge=args.switch == "on")
    ctx.emit({"auto_merge": state["auto_merge"]},
             lambda d: "Catalyst merges obvious duplicates." if d["auto_merge"] else
             "Catalyst only queues duplicates for review.")
    return 0
