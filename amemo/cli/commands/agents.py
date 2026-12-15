"""Память агентов: hook — хук Claude Code (amemo/agents/hooks.py); install и uninstall — установщик
(amemo/agents/install.py).

`amemo hook СОБЫТИЕ` читает JSON события со stdin и пишет ответ протокола хуков в stdout; код выхода всегда 0, даже
при неверном вызове: код 2 у Claude Code блокирует событие. Поэтому main CLI отдаёт `amemo hook …` сюда до разбора
опций и проверки агента (AMEMO_AS_MODEL с ошибкой не должен ронять сессию); разборщик ниже нужен для справки.

`amemo install AGENT [--project DIR] [--dry-run]` ставит в Claude Code или Codex сервер MCP, хуки и навыки, а в Claude
Desktop, Gemini CLI, Cursor и Kimi Code — только сервер MCP (`--replace` у Codex заменяет описание amemo вне блока);
`amemo uninstall AGENT [--project DIR] [--dry-run]` убирает ровно поставленное. Базы установщик не касается.
`amemo install cowork [--out FILE]` собирает zip-плагин для Claude Cowork (amemo/agents/cowork.py): в аккаунт его
загружает человек. `amemo install claude-code --unless-synced` — прямая установка, пока в Claude Code нет плагина
amemo из аккаунта, и её снятие, когда он появился (install.prefer_plugin; так делает приложение для Windows).
"""
from __future__ import annotations

from pathlib import Path

from ..errors import ENV, USAGE, CliError
from . import add


def register(sub, shared) -> None:
    p = add(sub, shared, "hook", "Read a hook event as JSON from stdin and write the response to stdout (exit code 0).",
            run_hook)
    p.add_argument("event", metavar="EVENT", help="SessionStart, UserPromptSubmit, PreCompact or Stop")

    for name, help_, run in (("install", "Install the amemo MCP server, hooks and skills (Cowork uses a plugin ZIP).",
                              run_install),
                             ("uninstall", "Remove the amemo integration installed for an agent.",
                              run_uninstall)):
        p = add(sub, shared, name, help_, run)
        p.add_argument("target", metavar="AGENT",
                       choices=("claude-code", "codex", "opencode", "cowork", "claude-desktop", "gemini", "cursor",
                                "kimi"),
                       help="claude-code, codex, opencode, claude-desktop, gemini, cursor, kimi or cowork "
                            "(plugin ZIP for the Claude app)")
        p.add_argument("--project", metavar="DIR", type=Path, help="apply changes only to the project in DIR")
        p.add_argument("--out", metavar="FILE", type=Path,
                       help="path to the Cowork plugin ZIP (default ~/amemo-plugin.zip)")
        p.add_argument("--dry-run", action="store_true", help="preview the changes without applying them")
        if name == "install":
            p.add_argument("--replace", action="store_true",
                           help="codex: replace an amemo server that is described outside the amemo block")
            p.add_argument("--unless-synced", action="store_true",
                           help="use a direct Claude Code installation until the claude.ai account plugin syncs, "
                                "then remove the direct installation")


def run_hook(ctx, args) -> int:
    from ...agents import hooks

    return hooks.main(args.event, ctx.env)


def run_install(ctx, args) -> int:
    return _run(ctx, args, remove=False)


def run_uninstall(ctx, args) -> int:
    return _run(ctx, args, remove=True)


def _run(ctx, args, *, remove: bool) -> int:
    from ...agents import cowork, install

    if args.target != "cowork" and args.out is not None:
        raise CliError("--out is only for cowork", exit=USAGE, code="install")
    unless_synced = getattr(args, "unless_synced", False)
    if unless_synced and (args.target != "claude-code" or args.project is not None):
        raise CliError("--unless-synced is only for claude-code and without --project: the plugin from the account is global",
                       exit=USAGE, code="install")
    if args.target == "cowork" and args.project is not None:
        raise CliError("--project is not for cowork: the plugin goes into the account, not into a project", exit=USAGE,
                       code="install")
    try:
        if args.target == "cowork":
            do_plugin = cowork.remove if remove else cowork.build
            report = do_plugin(ctx.env, args.out, dry_run=args.dry_run)
        elif unless_synced:
            report, synced = install.prefer_plugin(ctx.env, dry_run=args.dry_run)
        else:
            if remove:
                report = install.uninstall(args.target, ctx.env, args.project, dry_run=args.dry_run)
            else:
                report = install.install(args.target, ctx.env, args.project, dry_run=args.dry_run,
                                         replace=getattr(args, "replace", False))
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
