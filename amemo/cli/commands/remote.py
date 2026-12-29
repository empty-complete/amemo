"""amemo remote — командные кристаллы, к которым подключён человек этой базы (amemo/remote.py).

add АДРЕС [КОД] [--name ИМЯ] — принять приглашение сервера (без КОДА или с «-» код читается со стандартного ввода): amemo предъявляет uid и имя человека (amemo identity),
сервер выдаёт токен этого устройства, он хранится в локальной базе. list [--check] — подключённые кристаллы (без
токенов); --check спрашивает у каждого сервера роль и состояние связи. remove ИМЯ — отозвать токен устройства на
сервере и забыть кристалл (его локальная копия остаётся). Подключает только человек: модель, принявшая
приглашение, получила бы токен человека.

sync [ИМЯ] — обменяться сейчас (без имени — со всеми); --on — включить синхронизацию (копия скачивается), --off
--confirm [--move-to КРИСТАЛЛ] — выключить и удалить копию (неотправленные — в личный кристалл). status — состояние
связи, неотправленные, отклонённые и расхождения (amemo/sync.py). Программа видит и обменивает только кристаллы,
которые человек ей открыл (amemo/rights.py): прочие обменивает служба.
"""
from __future__ import annotations

from ..errors import USAGE, CliError
from . import add, group


def register(sub, shared) -> None:
    _, inner = group(sub, shared, "remote", "Connect cloud crystals: accept an invitation, list, remove.")
    p = add(inner, shared, "add", "Accept an invitation of a team server and remember its crystal.", run_add)
    p.add_argument("address", metavar="ADDRESS", help="the server, https://team.example.org")
    p.add_argument("code", metavar="CODE", nargs="?", default="-",
                   help="the invitation code (the part after # of the link); omit it or pass - to type it or "
                        "pipe it on standard input, so it stays out of the shell history")
    p.add_argument("--name", help="a short local name of the crystal (default: from its name)")
    p.add_argument("--device", help="the name of this device on the server (default: the host name)")
    p.add_argument("--this-is-me", dest="adopt", action="store_true",
                   help="a device invitation made for another id is yours: this computer takes that id, and its own "
                        "records move to it")
    again = p.add_mutually_exclusive_group()
    again.add_argument("--rebuilt", dest="rebuilt", action="store_const", const=True,
                       help="the server names another crystal that looks made again from a copy kept here: it is the "
                            "same crystal made again (the copy stays readable, its pairs move to the new crystal)")
    again.add_argument("--not-rebuilt", dest="rebuilt", action="store_const", const=False,
                       help="it is another crystal: connect it as a new cloud crystal")
    p = add(inner, shared, "list", "List the connected cloud crystals.", run_list)
    p.add_argument("--check", action="store_true", help="ask each server for the role and the connection state")
    p = add(inner, shared, "remove", "Revoke this device's token on the server and forget the crystal.", run_remove)
    p.add_argument("name", metavar="NAME")
    p = add(inner, shared, "sync", "Exchange with the team server now; turn synchronisation on or off.", run_sync)
    p.add_argument("name", metavar="NAME", nargs="?", help="the connected crystal (default: every one)")
    switch = p.add_mutually_exclusive_group()
    switch.add_argument("--on", action="store_true", help="turn synchronisation on: the copy is downloaded")
    switch.add_argument("--off", action="store_true", help="turn synchronisation off and remove the local copy")
    p.add_argument("--confirm", action="store_true", help="confirm removing the local copy (with --off)")
    p.add_argument("--move-to", metavar="CRYSTAL", help="a personal crystal for records that are not sent (with --off)")
    p.add_argument("--resend-lost", action="store_true",
                   help="send again the revisions the server lost (after it was restored from a backup)")
    add(inner, shared, "status", "Show the exchange state of the connected cloud crystals.", run_status)


def _person(ctx) -> None:
    if not ctx.is_person:
        raise CliError(f"only a person (person:) connects cloud crystals, not {ctx.agent}", exit=USAGE,
                       code="forbidden")


def _line(r: dict) -> str:
    return f"{r['name']}  {r['crystal_name'] or ''}  {r['url']}  {r['role'] or '?'}  {r['state'] or ''}".rstrip()


def _code(ctx, value: str) -> str:
    """Код из аргумента или, если его нет («-»), со стандартного ввода: из терминала — без эха."""
    import getpass
    import sys

    if value != "-":
        return value
    stream = getattr(ctx, "stdin", None) or sys.stdin
    code = getpass.getpass("Invitation code: ") if stream.isatty() else stream.readline()
    if not code.strip():
        raise CliError("the invitation code is required: pass it or type it on standard input", exit=USAGE,
                       code="usage")
    return code.strip()


def run_add(ctx, args) -> int:
    from ... import identity, remote

    _person(ctx)
    conn = ctx.connect()
    before = identity.show(conn, ctx.settings.agent)["uid"]
    made = remote.add(conn, args.address, _code(ctx, args.code), agent=ctx.settings.agent, name=args.name,
                      device=args.device, rebuilt=getattr(args, "rebuilt", None), adopt=getattr(args, "adopt", False))
    after = identity.show(conn, ctx.settings.agent)["uid"]
    ctx.emit(made, lambda r: f"Connected: {_line(r)}" + (f"\nYour id is now {after} (was {before})"
                                                          if after != before else ""))
    return 0


def _shown(conn) -> list[dict]:
    """The connections of the crystals this caller sees."""
    from ... import remote, visibility

    seen = visibility.current()
    return [r for r in remote.listing(conn) if seen is None or r["crystal"] in {str(c) for c in seen}]


def run_list(ctx, args) -> int:
    from ... import remote

    conn = ctx.connect()
    found = _shown(conn)
    if args.check:
        found = [remote.check(conn, r["name"]) for r in found]
    ctx.emit(found, lambda rows: "\n".join(map(_line, rows)) or "No cloud crystals.")
    return 0


def run_remove(ctx, args) -> int:
    from ... import remote

    _person(ctx)
    gone = remote.remove(ctx.connect(), args.name)
    ctx.emit(gone, lambda g: f"Removed {g['name']}" + ("" if g["token_revoked"] else
                                                     " (the server did not confirm the token revocation)"))
    return 0


def _status_line(r: dict) -> str:
    s = r["remote"]
    state = s["state"] or ("off" if not s["sync"] else "not yet exchanged")
    extra = [f"{s['unsent']} unsent"] if s["unsent"] else []
    extra += [f"{s['rejected']} refused by the server"] if s["rejected"] else []
    extra += [f"{s['diverged']} diverged"] if s["diverged"] else []
    extra += [f"{s['parked']} set aside: {s['parked_reasons'][0]['reason']}"] if s.get("parked") else []
    extra += [f"incomplete: {', '.join(s['incomplete'][:5])}"] if s.get("incomplete") else []
    extra += [f"{s['lost']} lost by the server (--resend-lost)"] if s.get("lost") else []
    tail = f" ({', '.join(extra)})" if extra else ""
    return f"{s['name']}  {r['name']}  {s['role'] or '?'}  {state}{tail}" + (f"  — {s['error']}" if s["error"] and
                                                                         state not in ("in_sync",) else "")


def run_status(ctx, args) -> int:
    from ... import api

    rows = [c for c in api.crystal_list(ctx.connect())["crystals"] if c.get("remote")]
    ctx.emit(rows, lambda rs: "\n".join(map(_status_line, rs)) or "No cloud crystals.")
    return 0


def run_sync(ctx, args) -> int:
    from ... import remote, sync

    conn = ctx.connect()
    if args.resend_lost:
        _person(ctx)
        if not args.name:
            raise CliError("name the crystal whose lost revisions to send again", exit=USAGE, code="usage")
        done = sync.resend_lost(conn, args.name, agent=ctx.settings.agent, store=ctx.store())
        ctx.emit(done, lambda d: f"{d['name']}: sent again {', '.join(d['resent']) or 'nothing'}" + "".join(
            [f"\n{f['ref']}: not sent — {f['message']}" for f in d["failed"]]
            + [f"\n{ref}: a version of it stays only on this computer" for ref in d["skipped"]]))
        return 0
    if args.on or args.off:
        _person(ctx)
        if not args.name:
            raise CliError("name the crystal to turn synchronisation on or off", exit=USAGE, code="usage")
        if args.on:
            done = sync.enable(conn, args.name, store=ctx.store())
        else:
            done = sync.disable(conn, args.name, confirm=args.confirm, move_to=args.move_to, agent=ctx.settings.agent)
        ctx.emit(done, lambda d: f"{d['name']}: synchronisation {'on' if args.on else 'off'}")
        return 0
    names = [args.name] if args.name else [n for (n,) in conn.execute(
        "SELECT name FROM remote WHERE sync ORDER BY name").fetchall()]
    if not ctx.is_person:
        shown = {r["name"] for r in _shown(conn)}
        if args.name and args.name not in shown:         # closed to this program: as one that was never connected
            raise remote.RemoteError(f"no connected crystal {args.name!r}: amemo remote list", code="not_found",
                                     status=404)
        names = [n for n in names if n in shown]
    results = [sync.exchange(conn, name, store=ctx.store()) for name in names]
    ctx.emit(results, lambda rs: "\n".join(
        f"{r['name']}: sent {r.get('sent', 0)}, accepted {r.get('accepted', 0)}, refused {r.get('rejected', 0)}, "
        f"received {r.get('applied', 0)} documents — {r['state']}" for r in rs) or "No cloud crystals to exchange.")
    return 0
