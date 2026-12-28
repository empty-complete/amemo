"""Память агентов: hook — хук Claude Code (amemo/agents/hooks.py); install и uninstall — установщик
(amemo/agents/install.py).

`amemo hook СОБЫТИЕ` читает JSON события со stdin и пишет ответ протокола хуков в stdout; код выхода всегда 0, даже
при неверном вызове: код 2 у Claude Code блокирует событие. Поэтому main CLI отдаёт `amemo hook …` сюда до разбора
опций и проверки агента (AMEMO_AS_MODEL с ошибкой не должен ронять сессию); разборщик ниже нужен для справки.

`amemo install AGENT [--project DIR] [--dry-run]` ставит в Claude Code или Codex сервер MCP, хуки и навыки, а в Claude
Desktop, Gemini CLI, Cursor и Kimi Code — только сервер MCP (`--replace` заменяет описание amemo, которое человек
написал сам);
`amemo uninstall AGENT [--project DIR] [--dry-run]` убирает ровно поставленное, и у VS Code тоже (подключает его
`amemo connect vscode`). Базы установщик не касается.
`amemo install cowork [--out FILE]` собирает по просьбе zip-плагин для аккаунта Claude (amemo/agents/cowork.py):
загружает его человек. Приложению Claude на этом компьютере он не нужен, ему — `amemo install claude-desktop`.
`amemo install claude-code --unless-synced` — прямая установка, пока в Claude Code нет плагина amemo, и её снятие, когда
он появился и доступен вне приложения Claude (install.prefer_plugin; так делает приложение для Windows).
"""
from __future__ import annotations

from pathlib import Path

from ..errors import ENV, USAGE, CliError
from . import add


def register(sub, shared) -> None:
    p = add(sub, shared, "hook", "Read a hook event as JSON from stdin and write the response to stdout (exit code 0).",
            run_hook)
    p.add_argument("event", metavar="EVENT", help="SessionStart, UserPromptSubmit, PreCompact or Stop")

    for name, help_, run in (("install", "Install the amemo MCP server, hooks and skills for a program.",
                              run_install),
                             ("uninstall", "Remove the amemo integration installed for an agent.",
                              run_uninstall)):
        p = add(sub, shared, name, help_, run)
        more = ("vscode",) if name == "uninstall" else ()       # VS Code adds the server itself: amemo connect vscode
        p.add_argument("target", metavar="AGENT",
                       choices=("claude-code", "codex", "opencode", "cowork", "claude-desktop", "gemini", "cursor",
                                "kimi", *more),
                       help=", ".join(("claude-code, codex, opencode, claude-desktop, gemini, cursor, kimi", *more))
                            + " or cowork (a plugin ZIP that you upload to a Claude account)")
        p.add_argument("--project", metavar="DIR", type=Path, help="apply changes only to the project in DIR")
        p.add_argument("--out", metavar="FILE", type=Path,
                       help="cowork: path to the plugin ZIP (default ~/amemo-plugin.zip)")
        p.add_argument("--dry-run", action="store_true", help="preview the changes without applying them")
        if name == "install":
            p.add_argument("--replace", action="store_true",
                           help="replace an amemo entry that you wrote yourself; a dated copy is kept")
            p.add_argument("--unless-synced", action="store_true",
                           help="use a direct Claude Code installation until the claude.ai account plugin syncs, "
                                "then remove the direct installation")


    p = add(sub, shared, "connect", "Show the programs on this computer and connect them to amemo.", run_connect)
    p.add_argument("program", metavar="PROGRAM", nargs="?",
                   help="a program to connect (claude-code, claude-desktop, codex, gemini, cursor, vscode, kimi, "
                        "opencode), a WSL place (claude-code@wsl:NAME, codex@wsl:NAME), or all; omit to list")
    p.add_argument("--check", action="store_true", help="call amemo the way PROGRAM does: initialize and one search")
    p.add_argument("--dry-run", action="store_true", help="preview the changes without applying them")
    p.add_argument("--replace", action="store_true",
                   help="replace your own amemo entry in one program (a dated copy is kept outside WSL)")

    p = add(sub, shared, "disconnect", "Disconnect a program inside WSL.", run_disconnect)
    p.add_argument("program", metavar="PROGRAM", help="claude-code@wsl:NAME or codex@wsl:NAME")
    p.add_argument("--dry-run", action="store_true", help="print the command without starting WSL")


def _can_set_up_wsl(ctx) -> bool:
    return ctx.is_person and ctx.settings.tokens is None


def _person(ctx) -> None:
    if not _can_set_up_wsl(ctx):
        raise CliError("only the person on this computer can set up WSL connections", exit=USAGE,
                       code="person_required")


def run_disconnect(ctx, args) -> int:
    from ...agents import connections, wsl

    _person(ctx)
    inside = wsl.split(args.program)
    if inside is None or inside[1] not in wsl.names():
        raise CliError("disconnect takes a WSL place of this computer", exit=USAGE, code="disconnect")
    result = connections.disconnect(args.program, ctx.env, ctx.settings.state, dry_run=args.dry_run)
    data = {"results": [result.to_json()], "dry_run": args.dry_run}
    ctx.emit(data, lambda d: _result_line(d["results"][0], args.dry_run, disconnect=True))
    return 0 if result.ok else ENV


def run_connect(ctx, args) -> int:
    from ...agents import connections, families, wsl

    state = ctx.settings.state
    if args.program is None:
        data = connections.summary(ctx.env, state)
        ctx.emit(data, lambda d: "\n".join([*map(_connection_line, d["programs"]), *_wsl_lines(d["families"])]))
        return 0
    inside = wsl.split(args.program)
    if inside is not None:
        _person(ctx)
    if args.program != "all" and args.program not in connections.BY_ID and \
            (inside is None or inside[1] not in wsl.names()):
        raise CliError(f"unknown program {args.program!r}: one of {', '.join(connections.BY_ID)} or all", exit=USAGE,
                       code="connect")
    if args.replace and args.program == "all":
        raise CliError("--replace takes one program: Connect all never replaces what you wrote", exit=USAGE,
                       code="connect")
    if args.check:
        if args.program == "all" or inside is not None:
            raise CliError("--check takes one local program", exit=USAGE, code="connect")
        result = connections.check(args.program, ctx.env, state)
        ctx.emit(result.to_json(), lambda d: f"{d['program']}: {d['reason']}" + (f" — {d['detail']}" if d["detail"] else ""))
        return 0 if result.ok else ENV
    if args.program == "all":
        include_wsl = _can_set_up_wsl(ctx)
        if not include_wsl and families.known_wsl(state):
            ctx.note("Skipped WSL connections. Only the person on this computer can set them up.")
        results = connections.connect_all(ctx.env, state, dry_run=args.dry_run, include_wsl=include_wsl)
    else:
        results = [connections.connect(args.program, ctx.env, dry_run=args.dry_run, replace=args.replace,
                                       state_dir=state)]
    data = {"results": [r.to_json() for r in results], "dry_run": args.dry_run}
    ctx.emit(data, lambda d: "\n".join(_result_line(r, args.dry_run) for r in d["results"]) or "Nothing to connect.")
    return 0 if all(r.ok for r in results) else ENV


def _connection_line(row: dict) -> str:
    extra = [row["way"]] if row["way"] else []
    extra += row["problems"]
    if row["last_seen"]:
        extra.append(f"last call {row['last_seen']}")
    return f"{row['id']:<15} {row['state']:<14} {', '.join(extra)}".rstrip()


def _wsl_lines(families: list[dict]) -> list[str]:
    places = [p for family in families for p in family["places"] if p["kind"] == "wsl"]
    return [f"{p['id']:<15} {p['state']}" + (f"  last call {p['last_seen']}" if p["last_seen"] else "") for p in places]


def _result_line(result: dict, dry_run: bool = False, *, disconnect: bool = False) -> str:
    if result["left"] == "decide":
        return f"{result['program']}: needs your decision — {result['error']}"
    if result["left"] == "command":
        if dry_run:
            return result["command"]
        return f"{result['program']}: {result['error']} — run this in the distribution:\n{result['command']}"
    if not result["ok"]:
        return f"{result['program']}: failed — {result['error']}"
    if disconnect:
        return f"{result['program']}: {'disconnected' if result['changed'] else 'already disconnected'}"
    if result["left"] == "link":
        return f"{result['program']}: one step left, open this link:\n{result['command']}"
    left = " — restart the program" if result["left"] == "restart" else ""
    if dry_run:
        return f"{result['program']}: {'would connect' if result['changed'] else 'already connected'}{left}"
    return f"{result['program']}: {'connected' if result['changed'] else 'already connected'}{left}"


def run_hook(ctx, args) -> int:
    from ...agents import hooks

    return hooks.main(args.event, ctx.env)


def run_install(ctx, args) -> int:
    return _run(ctx, args, remove=False)


def run_uninstall(ctx, args) -> int:
    return _run(ctx, args, remove=True)


def _run(ctx, args, *, remove: bool) -> int:
    from ...agents import connections

    if args.dry_run:                          # a dry run writes nothing, not even the lock file
        return _install(ctx, args, remove=remove)
    # the Windows app's start-up `install claude-code --unless-synced` waits for a running connect, however long:
    # failing there would leave Claude Code without amemo until the next start
    wait = float("inf") if getattr(args, "unless_synced", False) else None
    try:
        with connections.connect_lock(ctx.env, ctx.settings.state, wait=wait):
            return _install(ctx, args, remove=remove)
    except connections.Busy as e:
        raise CliError(str(e), exit=ENV, code="install_busy") from None


def _install(ctx, args, *, remove: bool) -> int:
    from ...agents import cowork, install, vscode

    if args.target != "cowork" and args.out is not None:
        raise CliError("--out is only for cowork", exit=USAGE, code="install")
    unless_synced = getattr(args, "unless_synced", False)
    if unless_synced and (args.target != "claude-code" or args.project is not None):
        raise CliError("--unless-synced is only for claude-code and without --project: the plugin from the account is global",
                       exit=USAGE, code="install")
    if args.target == "cowork" and args.project is not None:
        raise CliError("--project is not for cowork: the plugin goes into the account, not into a project", exit=USAGE,
                       code="install")
    if args.target == "vscode" and args.project is not None:
        raise CliError("--project is not for vscode: amemo is in the user profile, not in a project", exit=USAGE,
                       code="install")
    try:
        if args.target == "cowork":
            do_plugin = cowork.remove if remove else cowork.build
            report = do_plugin(ctx.env, args.out, dry_run=args.dry_run)
        elif args.target == "vscode":
            report = vscode.uninstall(ctx.env, dry_run=args.dry_run)
        elif unless_synced:
            from ...agents import connections, platforms

            if connections.turned_off(ctx.env, ctx.settings.state):   # the person pressed «Отключить»: it holds
                report = install.Report("claude-code", platforms.layout("claude-code", ctx.env).format, None,
                                        args.dry_run, notes=["Claude Code was disconnected in Settings: nothing changed"])
                synced = False
            else:
                report, synced = install.prefer_plugin(ctx.env, dry_run=args.dry_run)
        else:
            if remove:
                report = install.uninstall(args.target, ctx.env, args.project, dry_run=args.dry_run)
                if args.target == "claude-code" and args.project is None and not args.dry_run:
                    # the plugin amemo installed from its catalogue goes too (the Windows uninstaller runs this)
                    from ...agents import connections

                    removed, error, more = connections.remove_plugin(ctx.env)
                    report.notes.extend(more)
                    if removed:
                        report.notes.append("removed the amemo plugin of Claude Code")
                    if error is not None:
                        report.warnings.append(error)
            else:
                report = install.install(args.target, ctx.env, args.project, dry_run=args.dry_run,
                                         replace=getattr(args, "replace", False))
                if args.target == "claude-code" and args.project is None and not args.dry_run:
                    from ...agents import connections

                    connections.keep_off(ctx.env, ctx.settings.state, False)
    except install.InstallError as e:
        raise CliError(str(e), exit=USAGE, code="install") from None
    except install.AgentCommandError as e:
        raise CliError(str(e), exit=ENV, code="install_command",
                       hint="check `claude mcp list`; without the claude command in PATH the installer edits the file itself")
    if not ctx.json:
        for line in report.notes:
            ctx.note(f"amemo: {line}")
        for line in report.warnings:
            ctx.note(f"amemo: warning: {line}")
    data = report.to_json()
    if unless_synced:
        data["synced"] = synced
    ctx.emit(data, lambda _: "\n".join(report.lines()))
    return 0
