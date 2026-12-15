"""amemo news — что нового в кристалле (спецификация 2026-12-14-amemo-team-work-design, решение e плана того же дня).

amemo news [CRYSTAL] [--topic ТЕМА] [--all] [--limit N] — события после отметки «прочитано» человека: без CRYSTAL —
кристалл, к которому привязан этот репозиторий, иначе все кристаллы. Чтение отметку не двигает; --read — отметить
показанное прочитанным (только человек; не всё показано — отказ), --read-all — всё новое, и непоказанное тоже
(больше 100 событий иначе не отметить). Подключённый командный кристалл — ответ сервера (нужна связь).
"""
from __future__ import annotations

import os

from . import add


def register(sub, shared) -> None:
    p = add(sub, shared, "news", "What is new in a crystal since you last read it", run_news)
    p.add_argument("crystal", nargs="?", metavar="CRYSTAL",
                   help="the id of a crystal (default: the crystal of this repository, otherwise every crystal)")
    p.add_argument("--topic", help="only events about this topic")
    p.add_argument("--all", action="store_true", help="notes and every other new record as well")
    p.add_argument("--limit", type=int, help="events per crystal, 1-100 (default 20)")
    p.add_argument("--read", action="store_true", help="mark what is shown as read (a person only)")
    p.add_argument("--read-all", action="store_true",
                   help="mark everything new as read, also what is not shown (a person only)")


def _lines(answer: dict, names: dict) -> list[str]:
    name = names.get(answer["crystal"], answer["crystal"])
    if not answer["events"]:
        return [f"{name}: nothing new"]
    lines = [f"{name}: {answer['unread']} new"]
    for e in answer["events"]:
        who = (e.get("by") or {}).get("name") or (e.get("by") or {}).get("agent") or "someone"
        lines.append(f"  {e['at'][:16].replace('T', ' ')}  {e['event']:<15} {e['kind']:<10} {e['ref']}  "
                     f"{e.get('label') or ''}  — {who}")
    return lines


def run_news(ctx, args) -> int:
    from ... import api, binding
    from ...agents import hooks

    conn = ctx.connect()
    listed = api.crystal_list(conn)["crystals"]
    names = {c["id"]: c["name"] for c in listed}
    targets = [args.crystal] if args.crystal else None
    if targets is None:
        found = binding.resolve(conn, hooks.project_root(os.getcwd()))
        targets = [str(found.crystal)] if found is not None and found.state != "missing" else [c["id"] for c in listed]
    owner = ctx.settings.agent
    answers = [api.crystal_news(conn, target, owner=owner, agent=ctx.agent, everything=args.all, topic=args.topic,
                                limit=args.limit) for target in targets]
    if args.read or args.read_all:
        hidden = 0 if args.read_all else sum(a["unread"] - len(a["events"]) for a in answers)
        if hidden > 0:
            # «прочитано» отмечает до конца, поэтому непоказанное отмечалось бы тоже
            raise api.BadRequest(f"{hidden} new event(s) are not shown: list them all (--limit 100) or mark "
                                 "everything with --read-all")
        for answer in answers:
            api.crystal_read(conn, answer["crystal"], owner=owner, agent=ctx.agent, up_to=answer["cursor"])
    ctx.emit({"crystals": answers}, lambda d: "\n".join(line for a in d["crystals"] for line in _lines(a, names)))
    return 0
