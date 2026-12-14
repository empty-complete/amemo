"""amemo team — сервер команды (amemo/team.py, спецификация 2026-12-13-amemo-team-crystal-service-design).

Команды запускает оператор сервера в его терминале (с доступом к базе): это та же власть, что у владельца базы,
поэтому они не спрашивают роль. Модель их не запускает (как amemo token): выдавший себе приглашение агент
получил бы доступ человека.

amemo team init — включить режим команды и показать один раз первое приглашение администратора; повтор при живом
администраторе или ждущем приглашении администратора только сообщает состояние. invite --role РОЛЬ [--days N] —
приглашение нового человека; invite --member UID [--hours N] — приглашение ещё одного устройства участника
(восстановление, когда он потерял все устройства). members, role UID РОЛЬ, remove UID, log [--limit N].
Код приглашения показывается один раз и больше нигде не хранится, кроме хэша.
"""
from __future__ import annotations

from ..errors import USAGE, CliError
from . import add, group


def register(sub, shared) -> None:
    _, inner = group(sub, shared, "team", "Run a team server: initialise team mode, invite people, manage members.")
    p = add(inner, shared, "init", "Turn on team mode and show the first administrator invitation once.", run_init)
    p.add_argument("--days", type=int, help="the invitation lifetime in days (default 7)")
    p = add(inner, shared, "invite", "Invite a person with a role, or another device of a member.", run_invite)
    who = p.add_mutually_exclusive_group(required=True)
    who.add_argument("--role", choices=("reader", "member", "admin"), help="the role of the new person")
    who.add_argument("--member", metavar="UID", help="another device of this member (keeps their role)")
    p.add_argument("--days", type=int, help="the lifetime in days (default: 7, a device invitation 1)")
    p.add_argument("--hours", type=int, help="the lifetime in hours")
    add(inner, shared, "members", "List the members with their roles.", run_members)
    p = add(inner, shared, "role", "Change the role of a member.", run_role)
    p.add_argument("uid", metavar="UID")
    p.add_argument("role", metavar="ROLE", choices=("reader", "member", "admin"))
    p = add(inner, shared, "remove", "Remove a member: their tokens are revoked, their records stay.", run_remove)
    p.add_argument("uid", metavar="UID")
    p = add(inner, shared, "log", "Show the access log: joins, tokens, roles, refused sign-ins.", run_log)
    p.add_argument("--limit", type=int, default=50, help="how many entries (default 50)")


def _person(ctx) -> None:
    if not ctx.is_person:
        raise CliError(f"only a person (person:) runs a team server, not {ctx.agent}", exit=USAGE, code="forbidden")


def _link(ctx, code: str) -> str | None:
    public = ctx.settings.public_url
    return f"{public}/join#{code}" if public else None


def _shown(ctx, made: dict) -> str:
    link = _link(ctx, made["code"])
    what = f"role {made['role']}" if made["role"] else f"another device of {made['member']}"
    lines = [made["code"], f"Invitation ({what}), valid until {made['expires_at']}. The code is shown once."]
    lines.append(f"Link: {link}" if link else "Set AMEMO_PUBLIC_URL to get a link https://<address>/join#<code>.")
    lines.append("From amemo: amemo remote add <address> <code>.")
    return "\n".join(lines)


def run_init(ctx, args) -> int:
    from ... import team

    _person(ctx)
    result = team.init(ctx.connect(), days=args.days)
    if result.get("invitation"):
        result["invitation"]["link"] = _link(ctx, result["invitation"]["code"])

    def text(r: dict) -> str:
        if r["created"]:
            return "Team mode is on: the tokens file is no longer read (restart the service).\n" + \
                _shown(ctx, r["invitation"])
        return (f"Team mode is on since {r['since']}: {r['admins']} administrator(s), {r['admin_invitations']} "
                f"unused administrator invitation(s). No new invitation was made.")
    ctx.emit(result, text)
    return 0


def run_invite(ctx, args) -> int:
    from ... import team

    _person(ctx)
    made = team.invite(ctx.connect(), role=args.role, member=args.member, days=args.days, hours=args.hours)
    made["link"] = _link(ctx, made["code"])
    ctx.emit(made, lambda m: _shown(ctx, m))
    return 0


def _member_line(m: dict) -> str:
    gone = f"  removed {m['removed_at']}" if m["removed_at"] else ""
    return f"{m['uid']}  {m['role']:<6}  {m['name'] or ''} ({m['agent']})  tokens {m['tokens']}{gone}"


def run_members(ctx, args) -> int:
    from ... import team

    ctx.emit(team.members(ctx.connect()), lambda d: "\n".join(map(_member_line, d["members"])) or "No members yet.")
    return 0


def run_role(ctx, args) -> int:
    from ... import team

    _person(ctx)
    ctx.emit(team.set_role(ctx.connect(), args.uid, args.role, actor=None), lambda m: _member_line(m))
    return 0


def run_remove(ctx, args) -> int:
    from ... import team

    _person(ctx)
    ctx.emit(team.remove(ctx.connect(), args.uid, actor=None), lambda m: _member_line(m))
    return 0


def run_log(ctx, args) -> int:
    from ... import team

    def line(e: dict) -> str:
        who = " ".join(x for x in (e["actor"] and f"by {e['actor']}", e["person"] and f"for {e['person']}",
                                   e["address"] and f"from {e['address']}") if x)
        return f"{e['at']}  {e['action']}  {who}".rstrip()
    ctx.emit(team.access_log(ctx.connect(), limit=args.limit), lambda d: "\n".join(map(line, d["entries"])))
    return 0
