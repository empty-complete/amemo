"""Owner switches, manual one-shot passes and legacy OS schedule cleanup."""
from __future__ import annotations

import os

from ..errors import USAGE, CliError
from . import add, group

STATE_TEXT = {"off": "off", "idle": "on, waiting for the next pass", "running": "a pass is running",
              "paused": "paused"}


def register(sub, shared) -> None:
    _, inner = group(sub, shared, "maintain", "Background linking and review of the crystal.")
    add(inner, shared, "enable", "Turn background maintenance on (a paused schedule stays paused).", run_enable)
    add(inner, shared, "disable", "Turn background maintenance off.", run_disable)
    add(inner, shared, "pause", "Pause background maintenance until resumed.", run_pause)
    add(inner, shared, "resume", "Resume paused background maintenance.", run_resume)
    add(inner, shared, "status", "Show switches, last pass, executors and pending proposals.", run_status)
    add(inner, shared, "now", "Run one pass now.", run_now)
    add(inner, shared, "desktop-session", "Hold the live desktop session for an existing service.", run_desktop_session)
    p = add(inner, shared, "run", "Run one pass (the OS schedule calls this).", run_run)
    p.add_argument("--once", action="store_true", required=True, help="run a single pass and exit")
    p.add_argument("--scheduled", action="store_true", help="started by the OS schedule: skip while turned off")
    p.add_argument("--vault", metavar="UUID", help="expected identity of the scheduled crystal")
    p = add(inner, shared, "configure", "Choose the linker and reviewer clients and exact models.", run_configure)
    p.add_argument("--linker", metavar="CLIENT:MODEL", help="for example claude-code:claude-opus-5-5, or default")
    p.add_argument("--reviewer", metavar="CLIENT:MODEL", help="for example claude-code:claude-sonnet-5-5, or default")
    _, sched = group(inner, shared, "schedule", "Inspect or remove an old managed OS schedule.")
    for name, text in (("install", "Explain how to enable in-app background passes."),
                       ("remove", "Remove the schedule amemo installed."),
                       ("show", "Show whether the schedule is installed.")):
        p = add(sched, shared, name, text, run_schedule)
        p.set_defaults(schedule_action=name)
        if name != "show":
            p.add_argument("--dry-run", action="store_true", help="show the changes without making them")


def _person(ctx, what: str) -> None:
    if not ctx.is_person:
        from ... import api

        raise api.Forbidden(f"only a person (person:) {what}, not {ctx.agent}")


def _status(ctx, conn) -> dict:
    from ...maintenance import status

    return status.status(conn, ctx.env, config=_config(ctx))


def _text(s: dict) -> str:
    lines = [f"Background maintenance: {STATE_TEXT[s['state']]}"]
    if s["last_run"]:
        lr = s["last_run"]
        lines.append(f"Last pass: {lr['result']} at {lr['finished_at']}. {lr['label']}")
        lines += [f"  - {text}" for text in lr["reason_labels"]]
    else:
        lines.append("Last pass: never.")
    if s["held"]:
        from ...maintenance import runner

        lines.append(f"Waiting until {s['held']['until']}: {runner.reason_label(s['held']['reason'])}")
    lines.append(f"Checkpoint: {s['checkpoint'] or 'none (the next pass reads the whole crystal)'}")
    for role in ("linker", "reviewer"):
        e = s["executors"][role]
        lines.append(f"{role.capitalize()}: {e['client']} {e['model']} ({e['source']})"
                     + ("" if e["available"] else f" — unavailable: {e['reason']}"))
    pub = s["publication"]
    lines.append("Publication: possible." if pub["enabled"] else f"Publication: off — {pub['label']}")
    if s["pending"]:
        lines.append("Pending proposals: " + ", ".join(f"{k} {v}" for k, v in sorted(s["pending"].items())))
    sch = s["schedule"]
    lines.append(f"Schedule: {'installed' if sch['installed'] else 'not installed'} ({sch['name']}, {sch['platform']})")
    if sch.get("error"):
        command = "enable" if s["enabled"] else "disable"
        lines.append(f"  Schedule error: {sch['error']} Run amemo maintain {command} to retry.")
    return "\n".join(lines)


def _switch(ctx, what: str, **flags) -> int:
    _person(ctx, what)
    from ...maintenance import runs

    conn = ctx.connect()
    runs.set_flags(conn, **flags)
    ctx.emit(_status(ctx, conn), _text)
    return 0


def _activate(ctx, enabled: bool) -> int:
    """One action: the switch plus the vault's daily schedule (installed on enable, removed on disable)."""
    _person(ctx, "turns background maintenance on" if enabled else "turns background maintenance off")
    from ...agents.install import amemo_command
    from ...maintenance import activation

    conn = ctx.connect()
    activation.set_enabled(conn, ctx.env, enabled, amemo=amemo_command(ctx.env)[0], windows=os.name == "nt",
                           config=_config(ctx))
    ctx.emit(_status(ctx, conn), _text)
    return 0


def _config(ctx) -> str | None:
    return str(ctx.settings.config) if ctx.settings.config else None


def run_enable(ctx, args) -> int:
    return _activate(ctx, True)


def run_disable(ctx, args) -> int:
    return _activate(ctx, False)


def run_pause(ctx, args) -> int:
    return _switch(ctx, "pauses background maintenance", paused=True)


def run_resume(ctx, args) -> int:
    return _switch(ctx, "resumes background maintenance", paused=False)


def run_status(ctx, args) -> int:
    ctx.emit(_status(ctx, ctx.connect()), _text)
    return 0


def _pass(ctx, *, scheduled: bool, vault: str | None = None) -> int:
    _person(ctx, "starts a maintenance pass")
    from ...agents.install import amemo_command
    from ...maintenance import activation, runner

    # Legacy OS invocations have no desktop lifecycle pipe. Do not open the queue.
    if scheduled:
        from ...catalyst import recovery
        if not recovery.live():
            ctx.emit({"result": "skipped", "reasons": ["app_inactive"], "label": "The app is closed."},
                     lambda out: out["label"])
            return 0
    conn = ctx.connect()
    if vault is not None and activation.vault_id(conn) != vault:
        raise CliError("The scheduled crystal differs from this configuration.", exit=USAGE, code="vault_mismatch")
    provider = ctx.provider()
    out = runner.run_once(conn, ctx.env, amemo=amemo_command(ctx.env)[0], scheduled=scheduled,
                          owner=ctx.settings.agent, semantic_ok=provider is not None, provider=provider)
    ctx.emit(out, lambda o: "\n".join([o["label"], *(f"  - {runner.reason_label(r)}" for r in o["reasons"])]))
    return 0


def run_desktop_session(ctx, args):
    import sys
    from ... import team
    from ...catalyst import recovery
    from ...maintenance import activation

    _person(ctx, "holds a desktop session")
    if ctx.env.get("AMEMO_DESKTOP_PIPE") != "1" or sys.stdin.isatty():
        raise CliError("This command needs the desktop parent's heartbeat pipe.", exit=USAGE, code="app_inactive")
    conn = ctx.connect()
    if team.initialised(conn) or ctx.settings.tokens is not None:
        raise CliError("Desktop jobs require a personal service.", exit=USAGE, code="person_required")
    owner = f"{activation.vault_id(conn)}/{ctx.settings.agent}"
    try:
        while sys.stdin.buffer.read(1) == b".":
            recovery.renew(conn, owner, recovery.SESSION)
    finally:
        recovery.release(conn, owner, recovery.SESSION)
    return 0


def run_now(ctx, args) -> int:
    return _pass(ctx, scheduled=False)


def run_run(ctx, args) -> int:
    return _pass(ctx, scheduled=args.scheduled, vault=args.vault)


def _spec(value: str) -> str | None:
    from ...maintenance import attest, runner

    if value == "default":
        return None
    client, _, model = value.partition(":")
    if client not in runner.SUPPORTED:
        raise CliError(f"executor_unsupported: {client!r}; use one of {', '.join(runner.SUPPORTED)}", exit=USAGE,
                       code="executor_unsupported")
    try:
        attest.pin(model, client=client)
    except attest.Unpinned as e:
        raise CliError(f"model_unpinned: {e}", exit=USAGE, code="model_unpinned") from None
    return value


def run_configure(ctx, args) -> int:
    _person(ctx, "configures background maintenance")
    from ...maintenance import runs

    if args.linker is None and args.reviewer is None:
        raise CliError("give --linker, --reviewer or both", exit=USAGE, code="usage")
    values = {role: _spec(getattr(args, role)) for role in ("linker", "reviewer") if getattr(args, role) is not None}
    conn = ctx.connect()
    for role, value in values.items():
        runs.set_executor(conn, role, value)
    ctx.emit(_status(ctx, conn), _text)
    return 0


def run_schedule(ctx, args) -> int:
    from ...agents.install import amemo_command
    from ...maintenance import schedule

    from ...maintenance import activation

    windows = os.name == "nt"
    vault = activation.vault_id(ctx.connect())
    if args.schedule_action == "show":
        ctx.emit(schedule.status(ctx.env, windows=windows, vault=vault, config=_config(ctx)),
                 lambda s: f"Schedule {s['name']}: {'installed' if s['installed'] else 'not installed'} ({s['platform']})")
        return 0
    _person(ctx, "changes the maintenance schedule")
    if args.schedule_action == "install":
        raise CliError("Run amemo maintain enable and open the desktop app for automatic passes.",
                       exit=USAGE, code="app_schedule")
    command, _ = amemo_command(ctx.env)
    try:
        report = schedule.plan(ctx.env, amemo=command, windows=windows, remove=True,
                               dry_run=args.dry_run, vault=vault, config=_config(ctx))
        if not args.dry_run:
            schedule.verify_retirement(report, ctx.env)
        schedule.apply(report, ctx.env, runner=lambda argv, env: schedule.run_command(argv, env))
    except schedule.ScheduleError as e:
        raise CliError(str(e), exit=USAGE, code="schedule") from None
    ctx.emit(report.to_json(), lambda r: "\n".join(report.lines()))
    return 0
