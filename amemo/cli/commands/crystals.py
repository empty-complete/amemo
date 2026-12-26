"""amemo crystal — кристаллы этой базы (amemo.crystals, спецификация 2026-12-13-amemo-crystals-design).

amemo crystal [list] — действующие кристаллы с числом записей, основной первым. create NAME, rename ID NAME,
move ID REF... (ссылка или текст, как у amemo folders move), merge ID --into ID, kinds ID [--allow …] [--personal …]
(разрешённые и личные виды; у подключённого командного кристалла — на сервере, роль администратора) — только человек, как в службе:
операции api.crystal_*, ошибки — по общей таблице кодов (409 — выход 6, 404 — 4, 403 и 422 — 2).
"""
from __future__ import annotations

from . import add, group


def register(sub, shared) -> None:
    crystal, inner = group(sub, shared, "crystal", "Manage crystals: list, create, rename, move records, merge")
    crystal.set_defaults(run=run_list)                  # amemo crystal — список
    add(inner, shared, "list", "List the active crystals with record counts", run_list)
    p = add(inner, shared, "create", "Create a crystal (person only)", run_create)
    p.add_argument("name", metavar="NAME")
    p = add(inner, shared, "rename", "Rename a crystal, the main one too (person only)", run_rename)
    p.add_argument("id", metavar="ID")
    p.add_argument("name", metavar="NAME")
    p = add(inner, shared, "move", "Move records into a crystal (person only)", run_move)
    p.add_argument("id", metavar="ID")
    p.add_argument("refs", nargs="+", metavar="REF", help="a reference atm:… or a text that finds one record")
    p = add(inner, shared, "merge", "Merge a crystal into another: its records move, it is closed (person only)",
            run_merge)
    p.add_argument("id", metavar="ID")
    p.add_argument("--into", required=True, metavar="ID", help="the crystal that receives the records")
    p = add(inner, shared, "publish", "Publish personal records into a connected team crystal (person only)",
            run_publish)
    p.add_argument("id", metavar="CRYSTAL", help="the id of the team crystal")
    p.add_argument("refs", nargs="+", metavar="REF", help="a reference atm:…")
    p.add_argument("--with-links", action="store_true",
                   help="publish the personal records they refer to as well (never records about a person)")
    p = add(inner, shared, "kinds", "Show or choose the kinds of records a crystal accepts (administrator)", run_kinds)
    p.add_argument("id", metavar="ID")
    p.add_argument("--allow", metavar="KINDS", help="comma-separated kinds the crystal accepts, e.g. "
                   "decision,deviation,question,note")
    p.add_argument("--personal", metavar="KINDS", help="comma-separated kinds a model never writes into a team crystal "
                   "(person always stays in the list)")


def _line(c: dict) -> str:
    count = f"{c['atoms']} record{'' if c['atoms'] == 1 else 's'}"
    return f"{c['id']}  {c['name']}  {count}{'  (main)' if c['main'] else ''}"


def run_list(ctx, args) -> int:
    from ... import api

    ctx.emit(api.crystal_list(ctx.connect()), lambda d: "\n".join(_line(c) for c in d["crystals"]))
    return 0


def run_create(ctx, args) -> int:
    from ... import api

    ctx.emit(api.crystal_create(ctx.connect(), args.name, agent=ctx.agent), lambda c: f"Created crystal: {_line(c)}")
    return 0


def run_rename(ctx, args) -> int:
    from ... import api

    ctx.emit(api.crystal_rename(ctx.connect(), args.id, args.name, agent=ctx.agent),
             lambda c: f"Renamed crystal: {_line(c)}")
    return 0


def run_move(ctx, args) -> int:
    from ... import api

    conn = ctx.connect()
    done = api.crystal_move(conn, args.id, [api.pick(conn, ref) for ref in args.refs], agent=ctx.agent)
    ctx.emit(done, lambda d: f"Moved {d['count']} of {len(d['moved'])} record(s) into the crystal {args.id}")
    return 0


def run_merge(ctx, args) -> int:
    from ... import api

    done = api.crystal_merge(ctx.connect(), args.id, args.into, agent=ctx.agent)
    ctx.emit(done, lambda d: f"Merged the crystal {d['from']} into {_line(d['into'])}: {d['atoms']} record(s) moved")
    return 0


def run_publish(ctx, args) -> int:
    from ... import api

    done = api.crystal_publish(ctx.connect(), args.id, agent=ctx.settings.agent, refs=args.refs,
                               with_links=args.with_links, store=ctx.store())
    ctx.emit(done, lambda d: f"Published into {d['name']}: {', '.join(d['published']) or 'nothing'}")
    return 0


def _kinds(d: dict) -> str:
    if not d["restricted"]:
        return f"{d['crystal']}: every kind is accepted"
    source = "set by an administrator" if d["stored"] else "default"
    return (f"{d['crystal']}: accepts {', '.join(d['allowed'])} ({source})\n"
            f"personal kinds (models never write them into a team crystal): {', '.join(d['personal'])}")


def _split(value: str | None) -> list[str] | None:
    return None if value is None else [part.strip() for part in value.split(",") if part.strip()]


def run_kinds(ctx, args) -> int:
    from ... import api

    conn = ctx.connect()
    if args.allow is None and args.personal is None:
        ctx.emit(api.crystal_kinds(conn, args.id), _kinds)
        return 0
    allowed = _split(args.allow)
    if allowed is None:
        allowed = api.crystal_kinds(conn, args.id)["allowed"]
        if allowed is None:
            raise api.BadRequest("--allow: the crystal accepts every kind now — name the kinds it should accept")
    ctx.emit(api.crystal_kinds_set(conn, args.id, allowed=allowed, personal=_split(args.personal), agent=ctx.agent),
             _kinds)
    return 0
