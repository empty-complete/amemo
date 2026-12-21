"""Owner switch for in-app maintenance and cleanup of an older managed OS registration."""
from __future__ import annotations

from . import runs, schedule


def vault_id(conn) -> str | None:
    row = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
    return row[0] if row else None


def retire(conn, env, *, amemo, windows, runner=None, config=None):
    vault = vault_id(conn)
    changed, error = False, None
    try:
        report = schedule.plan(env, amemo=amemo, windows=windows, remove=True, vault=vault, config=config)
        schedule.verify_retirement(report, env)
        schedule.apply(report, env, runner=runner or schedule.run_command)
        changed = report.changed
    except (schedule.ScheduleError, OSError) as exc:
        error = str(exc)
    runs.set_schedule_error(conn, error)
    return {**schedule.status(env, windows=windows, vault=vault, config=config), "changed": changed, "error": error}


def set_enabled(conn, env, enabled: bool, *, amemo: list[str], windows: bool, runner=None,
                config: str | None = None) -> dict:
    # The flag update locks this vault's state row until its OS action and recorded outcome agree.
    with conn.transaction():
        runs.set_flags(conn, enabled=enabled)
        status = retire(conn, env, amemo=amemo, windows=windows, runner=runner, config=config)
    return {"enabled": enabled, "schedule": status}
