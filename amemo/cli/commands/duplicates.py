"""amemo duplicates — дубликаты записей (спецификация 2026-12-15-amemo-duplicates-design, план, раздел 10).

amemo duplicates scan [--no-merge] — найти пары записей одной вещи во всех кристаллах этой базы (кроме командных
копий) и поставить их в очередь проверки с причиной «дубликат»; явные пары — одной группой. Каталист объединяет явные
сам, только если включено «Каталист объединяет явные дубликаты» (выключено сразу; --no-merge — не объединять никогда).
amemo duplicates clear [--merge [--yes]] — показать группу явных пар; --merge — показать и спросить человека, затем
объединить показанные (каждую можно отменить); --yes — без вопроса, для сценариев человека; агенту — отказ.
amemo duplicates undo ID — отменить объединение (пока остающуюся запись не правили).
amemo duplicates auto on|off — «Каталист объединяет явные дубликаты» (включено сразу; на сервере команды не действует).
"""
from __future__ import annotations

import sys

from ..errors import USAGE, CliError
from . import add, group

YES = ("y", "yes", "д", "да")


def register(sub, shared) -> None:
    dup, inner = group(sub, shared, "duplicates", "Find records of one thing, merge obvious ones, undo a merge")
    p = add(inner, shared, "scan", "Find duplicate pairs: merge obvious ones and queue the rest for review", run_scan)
    p.add_argument("--no-merge", action="store_true", help="queue every pair for review, merge nothing")
    p = add(inner, shared, "clear", "Show the clear pairs waiting for review; --merge shows them and asks you before "
            "merging: the person decides, an agent is refused", run_clear)
    p.add_argument("--merge", action="store_true",
                   help="merge the pairs shown, each with its own undo, after you answer yes (person only)")
    p.add_argument("--yes", "-y", action="store_true",
                   help="with --merge: do not ask (for a person's own scripts; an agent is refused)")
    p = add(inner, shared, "undo", "Undo a merge while the remaining record is unchanged (person only)", run_undo)
    p.add_argument("id", metavar="ID", help="the merge id (shown on the record page and by scan --json)")
    p = add(inner, shared, "auto", "Let Catalyst merge obvious duplicates by itself, or only queue them (person only)",
            run_auto)
    p.add_argument("switch", choices=("on", "off"))


def _summary(d: dict) -> str:
    merged = len(d["merged"])
    lines = [f"Pairs found: {d['pairs']}. Merged: {merged}. Queued for review: {len(d['queued'])}, "
             f"clear: {d.get('clear', 0)} (merge them at once: amemo duplicates clear --merge)."]
    if d.get("stopped"):
        lines.append("Stopped after this many pairs: run the scan again to continue.")
    for m in d["merged"]:
        lines.append(f"  merged {m['retired']} into {m['survivor']} (undo: amemo duplicates undo {m['id']})")
    for q in d["queued"]:
        lines.append(f"  queued {q['record']} with {q['pair']} ({q['rule']})")
    return "\n".join(lines)


def run_scan(ctx, args) -> int:
    from ... import api

    ctx.emit(api.duplicates_scan(ctx.connect(), agent=ctx.agent, merge=not args.no_merge), _summary)
    return 0


def _clear(d: dict) -> str:
    if "merged" in d:
        lines = [f"Merged: {len(d['merged'])}. Skipped: {len(d['skipped'])}."]
        lines += [f"  merged {m['retired']} into {m['survivor']} (undo: amemo duplicates undo {m['id']})"
                  for m in d["merged"]]
        return "\n".join(lines)
    lines = [f"Clear pairs: {len(d['items'])}."]
    lines += [f"  {i['retired']['label']} ({i['retired']['ref']}) into {i['survivor']['ref']}" for i in d["items"]]
    return "\n".join(lines)


def run_clear(ctx, args) -> int:
    from ... import api

    if args.yes and not args.merge:
        raise CliError("--yes goes with --merge", exit=USAGE, code="usage")
    if args.merge and not ctx.agent.startswith("person:"):
        raise CliError(f"{ctx.agent}: only the person merges the clear pairs; an agent proposes them", exit=USAGE,
                       code="person_only", hint="run it from your own terminal, without an agent")
    conn = ctx.connect()
    shown = api.duplicates_clear(conn)
    if not args.merge or not shown["items"]:
        ctx.emit(shown, _clear)
        return 0
    if not args.yes:
        # человек решает: сначала список, затем вопрос; без терминала — только с --yes
        if not _interactive(ctx):
            raise CliError("the clear pairs are merged only after you see them and answer yes", exit=USAGE,
                           code="confirmation_required", hint="run it in a terminal, or add --yes in your own script")
        print(_clear(shown), file=ctx.err)
        print(f"Merge these {len(shown['items'])} pairs? Each can be undone. [y/N] ", end="", file=ctx.err, flush=True)
        if sys.stdin.readline().strip().lower() not in YES:
            ctx.emit({"merged": [], "skipped": []}, lambda d: "Nothing merged.")
            return 0
    done = api.duplicates_merge_clear(conn, agent=ctx.agent, items=[{"item": i["item"], "version": i["version"]}
                                                                    for i in shown["items"]])
    ctx.emit(done, _clear)
    return 0


def _interactive(ctx) -> bool:
    try:
        tty = sys.stdin.isatty()
    except (AttributeError, ValueError, OSError):
        return False
    return tty and not ctx.json and not ctx.env.get("CI", "").strip()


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
