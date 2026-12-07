"""One owner action turns background maintenance on or off for a vault, including its OS schedule.

Enabling sets the switch and installs (or updates) the vault's daily schedule idempotently; disabling clears the
switch and removes the schedule amemo installed. Pause and resume never touch the schedule: a scheduled pass of a
paused vault ends at once as paused. When registration fails the switch keeps the owner's choice, the error is
stored (status.schedule.error) and enabling again retries. The schedule is per vault (schedule.name_for(base_id))
and carries only the non-secret config path, never the DSN.
"""
from __future__ import annotations

from . import runs, schedule


def vault_id(conn) -> str | None:
    row = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
    return row[0] if row else None


def set_enabled(conn, env, enabled: bool, *, amemo: list[str], windows: bool, runner=None,
                config: str | None = None) -> dict:
    # The flag update locks this vault's state row until its OS action and recorded outcome agree.
    with conn.transaction():
        runs.set_flags(conn, enabled=enabled)
        vault = vault_id(conn)
        changed, error = False, None
        try:
            report = schedule.plan(env, amemo=amemo, windows=windows, remove=not enabled, vault=vault, config=config)
            schedule.apply(report, env, runner=runner or schedule.run_command)
            changed = report.changed
        except (schedule.ScheduleError, OSError) as e:
            error = str(e)
        runs.set_schedule_error(conn, error)
    st = schedule.status(env, windows=windows, vault=vault, config=config)
    return {"enabled": enabled, "schedule": {**st, "changed": changed, "error": error}}
