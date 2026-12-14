"""amemo remote — командные кристаллы, к которым подключён человек этой базы (amemo/remote.py).

add АДРЕС [КОД] [--name ИМЯ] — принять приглашение сервера (без КОДА или с «-» код читается со стандартного ввода): amemo предъявляет uid и имя человека (amemo identity),
сервер выдаёт токен этого устройства, он хранится в локальной базе. list [--check] — подключённые кристаллы (без
токенов); --check спрашивает у каждого сервера роль и состояние связи. remove ИМЯ — отозвать токен устройства на
сервере и забыть кристалл. Подключает только человек: модель, принявшая приглашение, получила бы токен человека.
"""
from __future__ import annotations

from ..errors import USAGE, CliError
from . import add, group


def register(sub, shared) -> None:
    _, inner = group(sub, shared, "remote", "Connect team crystals: accept an invitation, list, remove.")
    p = add(inner, shared, "add", "Accept an invitation of a team server and remember its crystal.", run_add)
    p.add_argument("address", metavar="ADDRESS", help="the server, https://team.example.org")
    p.add_argument("code", metavar="CODE", nargs="?", default="-",
                   help="the invitation code (the part after # of the link); omit it or pass - to type it or "
                        "pipe it on standard input, so it stays out of the shell history")
    p.add_argument("--name", help="a short local name of the crystal (default: from its name)")
    p.add_argument("--device", help="the name of this device on the server (default: the host name)")
    p = add(inner, shared, "list", "List the connected team crystals.", run_list)
    p.add_argument("--check", action="store_true", help="ask each server for the role and the connection state")
    p = add(inner, shared, "remove", "Revoke this device's token on the server and forget the crystal.", run_remove)
    p.add_argument("name", metavar="NAME")


def _person(ctx) -> None:
    if not ctx.is_person:
        raise CliError(f"only a person (person:) connects team crystals, not {ctx.agent}", exit=USAGE,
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
    from ... import remote

    _person(ctx)
    made = remote.add(ctx.connect(), args.address, _code(ctx, args.code), agent=ctx.settings.agent, name=args.name,
                      device=args.device)
    ctx.emit(made, lambda r: f"Connected: {_line(r)}")
    return 0


def run_list(ctx, args) -> int:
    from ... import remote

    conn = ctx.connect()
    found = remote.listing(conn)
    if args.check:
        found = [remote.check(conn, r["name"]) for r in found]
    ctx.emit(found, lambda rows: "\n".join(map(_line, rows)) or "No team crystals.")
    return 0


def run_remove(ctx, args) -> int:
    from ... import remote

    _person(ctx)
    gone = remote.remove(ctx.connect(), args.name)
    ctx.emit(gone, lambda g: f"Removed {g['name']}" + ("" if g["token_revoked"] else
                                                     " (the server did not confirm the token revocation)"))
    return 0
