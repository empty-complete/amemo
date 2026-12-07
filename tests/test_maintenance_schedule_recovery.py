"""The scheduler and its definition files can fail or drift independently."""
import sys

import pytest

from amemo.maintenance import schedule


@pytest.fixture
def fake_os(tmp_path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    state = tmp_path / "os-registration"
    for program in ("systemctl", "schtasks"):
        exe = bin_dir / program
        exe.write_text(f"""#!{sys.executable}
import os, sys
from pathlib import Path
state = Path(os.environ["FAKE_REGISTRATION"])
args = sys.argv[1:]
if "/Query" in args and "/FO" in args:
    if os.environ.get("FAKE_QUERY_ERROR") == "1":
        sys.exit(1)
    if state.exists():
        print('"\\\\amemo-maintain","n/a","Ready"')
    sys.exit(0)
if "show" in args:
    if os.environ.get("FAKE_QUERY_ERROR") == "1":
        sys.exit(1)
    print("LoadState=loaded" if state.exists() else "LoadState=not-found")
    print("ActiveState=active" if state.exists() else "ActiveState=inactive")
    print("UnitFileState=enabled" if state.exists() else "UnitFileState=")
    sys.exit(0)
if "is-enabled" in args or "is-active" in args or "/Query" in args:
    sys.exit(0 if state.exists() else 1)
if "enable" in args or "/Create" in args:
    if os.environ.get("FAKE_LOST_INSTALL") != "1":
        state.touch()
elif "disable" in args or "/Delete" in args:
    if "/Delete" in args and not state.exists():
        sys.exit(1)
    if os.environ.get("FAKE_LOST_REMOVE") != "1":
        state.unlink(missing_ok=True)
elif "daemon-reload" in args and os.environ.get("FAKE_RELOAD_ERROR") == "1":
    sys.exit(1)
""")
        exe.chmod(0o700)
    env = {"HOME": str(tmp_path), "XDG_CONFIG_HOME": str(tmp_path / "cfg"), "LOCALAPPDATA": str(tmp_path),
           "FAKE_REGISTRATION": str(state), "PATH": str(bin_dir)}
    return env, state


@pytest.mark.parametrize("windows", [False, True])
def test_success_without_os_registration_is_recoverable(fake_os, windows):
    env, registered = fake_os
    env["FAKE_LOST_INSTALL"] = "1"
    with pytest.raises(schedule.ScheduleError):
        schedule.apply(schedule.plan(env, amemo=["amemo"], windows=windows), env)
    assert not schedule.status(env, windows=windows)["installed"]
    env.pop("FAKE_LOST_INSTALL")
    schedule.apply(schedule.plan(env, amemo=["amemo"], windows=windows), env)
    assert registered.exists() and schedule.status(env, windows=windows)["installed"]
    registered.unlink()                                    # The task was removed outside amemo.
    assert not schedule.status(env, windows=windows)["installed"]
    repaired = schedule.apply(schedule.plan(env, amemo=["amemo"], windows=windows), env)
    assert repaired.changed and registered.exists() and schedule.status(env, windows=windows)["installed"]


def test_disable_can_retry_a_failed_reload(fake_os):
    env, registered = fake_os
    schedule.apply(schedule.plan(env, amemo=["amemo"], windows=False), env)
    env["FAKE_RELOAD_ERROR"] = "1"
    with pytest.raises(schedule.ScheduleError):
        schedule.apply(schedule.plan(env, amemo=["amemo"], windows=False, remove=True), env)
    env.pop("FAKE_RELOAD_ERROR")
    retry = schedule.apply(schedule.plan(env, amemo=["amemo"], windows=False, remove=True), env)
    assert retry.changed and ["systemctl", "--user", "daemon-reload"] in retry.commands
    assert not registered.exists() and not schedule.status(env, windows=False)["installed"]


@pytest.mark.parametrize("windows", [False, True])
def test_silent_unschedule_failure_is_retried(fake_os, windows):
    env, registered = fake_os
    schedule.apply(schedule.plan(env, amemo=["amemo"], windows=windows), env)
    env["FAKE_LOST_REMOVE"] = "1"
    with pytest.raises(schedule.ScheduleError):
        schedule.apply(schedule.plan(env, amemo=["amemo"], windows=windows, remove=True), env)
    assert registered.exists() and schedule.status(env, windows=windows)["installed"]
    env.pop("FAKE_LOST_REMOVE")
    schedule.apply(schedule.plan(env, amemo=["amemo"], windows=windows, remove=True), env)
    assert not registered.exists() and not schedule.status(env, windows=windows)["installed"]


@pytest.mark.parametrize("windows", [False, True])
def test_unconfirmed_removal_keeps_definition_to_retry(fake_os, windows):
    env, _ = fake_os
    schedule.apply(schedule.plan(env, amemo=["amemo"], windows=windows), env)
    env["FAKE_QUERY_ERROR"] = "1"
    with pytest.raises(schedule.ScheduleError):
        schedule.apply(schedule.plan(env, amemo=["amemo"], windows=windows, remove=True), env)
    env.pop("FAKE_QUERY_ERROR")
    # Windows refuses /Delete on an already removed task; a successful listing confirms it is gone.
    retry = schedule.apply(schedule.plan(env, amemo=["amemo"], windows=windows, remove=True), env)
    assert retry.changed and not schedule.status(env, windows=windows)["installed"]
