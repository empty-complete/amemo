"""One managed OS schedule for the background pass; tests never call the real systemctl or schtasks."""
import pytest

from amemo.maintenance import schedule

pytestmark = pytest.mark.usefixtures("schedule_command_recorder")

AMEMO = ["/opt/amemo/bin/amemo"]


def linux_env(tmp_path):
    return {"HOME": str(tmp_path), "XDG_CONFIG_HOME": str(tmp_path / "cfg")}


def recorder():
    calls = []
    return calls, lambda argv, env: calls.append(argv)


def test_linux_timer_is_daily_persistent_and_runs_one_pass(tmp_path):
    env = linux_env(tmp_path)
    calls, run = recorder()
    report = schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False), env, runner=run)
    unit = (tmp_path / "cfg/systemd/user/amemo-maintain.timer").read_text()
    assert unit.startswith(schedule.MARKER) and "OnCalendar=daily" in unit and "Persistent=true" in unit
    svc = (tmp_path / "cfg/systemd/user/amemo-maintain.service").read_text()
    assert "ExecStart=/opt/amemo/bin/amemo maintain run --once --scheduled" in svc and "Type=oneshot" in svc
    assert calls == [["systemctl", "--user", "daemon-reload"],
                     ["systemctl", "--user", "enable", "--now", "amemo-maintain.timer"]]
    assert report.changed


def test_install_is_idempotent(tmp_path):
    env = linux_env(tmp_path)
    calls, run = recorder()
    schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False), env, runner=run)
    again = schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False), env, runner=run)
    assert again.changes == [] and again.commands == [] and len(calls) == 2 and not again.changed


def test_exec_path_with_spaces_is_quoted(tmp_path):
    env = linux_env(tmp_path)
    schedule.apply(schedule.plan(env, amemo=["/home/a b/amemo"], windows=False), env, runner=lambda a, e: None)
    svc = (tmp_path / "cfg/systemd/user/amemo-maintain.service").read_text()
    assert 'ExecStart="/home/a b/amemo" maintain run --once --scheduled' in svc


def test_secrets_never_reach_unit_files(tmp_path):
    env = {**linux_env(tmp_path), "AMEMO_RUN_CREDENTIAL": "amr_secret", "AMEMO_DSN": "postgresql://u:pw@h/db"}
    schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False), env, runner=lambda a, e: None)
    for name in ("amemo-maintain.service", "amemo-maintain.timer"):
        text = (tmp_path / "cfg/systemd/user" / name).read_text()
        assert "amr_secret" not in text and "pw@" not in text


def test_windows_task_xml_catches_up_and_is_single_instance():
    xml = schedule.task_xml([r"C:\Users\u\AppData\Local\amemo\bin\amemo.exe"])
    assert "<StartWhenAvailable>true</StartWhenAvailable>" in xml
    assert "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>" in xml
    assert "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>" in xml
    assert "<Command>C:\\Users\\u\\AppData\\Local\\amemo\\bin\\amemo.exe</Command>" in xml
    assert "<Arguments>maintain run --once --scheduled</Arguments>" in xml
    assert schedule.MARKER_XML in xml


def test_windows_task_xml_escapes_and_handles_python_fallback():
    xml = schedule.task_xml([r"C:\Py & Co\python.exe", "-m", "amemo.cli"])
    assert "<Command>C:\\Py &amp; Co\\python.exe</Command>" in xml
    assert "<Arguments>-m amemo.cli maintain run --once --scheduled</Arguments>" in xml


def test_windows_install_uses_schtasks_xml_and_is_idempotent(tmp_path):
    env = {"LOCALAPPDATA": str(tmp_path)}
    calls, run = recorder()
    schedule.apply(schedule.plan(env, amemo=["amemo.exe"], windows=True), env, runner=run)
    xml = tmp_path / "amemo" / "amemo-maintain.xml"
    assert calls == [["schtasks", "/Create", "/TN", "amemo-maintain", "/XML", str(xml), "/F"]]
    assert xml.read_bytes().startswith(b"\xff\xfe")              # UTF-16 LE with BOM, as Task Scheduler expects
    again = schedule.apply(schedule.plan(env, amemo=["amemo.exe"], windows=True), env, runner=run)
    assert again.commands == [] and len(calls) == 1


def test_windows_remove_deletes_task_and_file(tmp_path):
    env = {"LOCALAPPDATA": str(tmp_path)}
    calls, run = recorder()
    schedule.apply(schedule.plan(env, amemo=["amemo.exe"], windows=True), env, runner=run)
    schedule.apply(schedule.plan(env, amemo=["amemo.exe"], windows=True, remove=True), env, runner=run)
    assert calls[-1] == ["schtasks", "/Delete", "/TN", "amemo-maintain", "/F"]
    assert not (tmp_path / "amemo" / "amemo-maintain.xml").exists()


def test_dry_run_writes_and_runs_nothing(tmp_path):
    env = linux_env(tmp_path)
    calls, run = recorder()
    r = schedule.apply(schedule.plan(env, amemo=["amemo"], windows=False, dry_run=True), env, runner=run)
    assert r.changes and r.commands and not calls and not (tmp_path / "cfg").exists()
    assert r.lines()[0].startswith("Would run:")


def test_remove_is_idempotent_and_only_ours(tmp_path):
    env = linux_env(tmp_path)
    calls, run = recorder()
    schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False), env, runner=run)
    schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False, remove=True), env, runner=run)
    assert calls[-2:] == [["systemctl", "--user", "disable", "--now", "amemo-maintain.timer"],
                          ["systemctl", "--user", "daemon-reload"]]
    assert not (tmp_path / "cfg/systemd/user/amemo-maintain.timer").exists()
    n = len(calls)
    again = schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False, remove=True), env, runner=run)
    assert len(calls) == n and not again.changed


def test_foreign_unit_is_left_alone(tmp_path):
    env = linux_env(tmp_path)
    foreign = tmp_path / "cfg/systemd/user/amemo-maintain.timer"
    foreign.parent.mkdir(parents=True)
    foreign.write_text("[Timer]\nOnCalendar=hourly\n")
    r = schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False, remove=True), env, runner=lambda a, e: None)
    assert foreign.exists() and r.notes
    with pytest.raises(schedule.ScheduleError):
        schedule.plan(env, amemo=AMEMO, windows=False)


def test_status_reports_presence(tmp_path):
    env = linux_env(tmp_path)
    assert schedule.status(env, windows=False) == {"installed": False, "name": "amemo-maintain", "platform": "systemd"}
    schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False), env, runner=lambda a, e: None)
    assert schedule.status(env, windows=False)["installed"] is True
    assert schedule.status({"LOCALAPPDATA": str(tmp_path)}, windows=True)["platform"] == "windows"


def test_failed_registration_is_reported_not_hidden(tmp_path):
    env = linux_env(tmp_path)

    def broken(argv, env):
        raise schedule.ScheduleError("systemctl: Failed to connect to bus")
    with pytest.raises(schedule.ScheduleError, match="bus"):
        schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False), env, runner=broken)


VAULT_A, VAULT_B = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", "0193a1b2-c3d4-7000-8000-000000000001"


def test_name_is_per_vault():
    assert schedule.name_for(None) == "amemo-maintain"
    assert schedule.name_for(VAULT_A) == "amemo-maintain-0193a1b2c3d47e5f8a9b0c1d2e3f4a5b"


def test_two_vaults_get_two_schedules_with_their_config(tmp_path):
    env = linux_env(tmp_path)
    calls, run = recorder()
    for vault, cfg in ((VAULT_A, "/home/u/a/amemo.toml"), (VAULT_B, "/home/u/b b/amemo.toml")):
        schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False, vault=vault, config=cfg), env, runner=run)
    units = tmp_path / "cfg/systemd/user"
    a = (units / "amemo-maintain-0193a1b2c3d47e5f8a9b0c1d2e3f4a5b.service").read_text()
    b = (units / "amemo-maintain-0193a1b2c3d470008000000000000001.service").read_text()
    assert 'Environment="AMEMO_CONFIG=/home/u/a/amemo.toml"' in a
    assert 'Environment="AMEMO_CONFIG=/home/u/b b/amemo.toml"' in b
    assert ["systemctl", "--user", "enable", "--now", "amemo-maintain-0193a1b2c3d470008000000000000001.timer"] in calls
    assert schedule.status(env, windows=False, vault=VAULT_A)["installed"]
    assert schedule.status(env, windows=False, vault=VAULT_B)["name"] == "amemo-maintain-0193a1b2c3d470008000000000000001"
    schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False, vault=VAULT_A, remove=True), env, runner=run)
    assert not schedule.status(env, windows=False, vault=VAULT_A)["installed"]
    assert schedule.status(env, windows=False, vault=VAULT_B)["installed"]


def test_windows_vault_task_sets_config_through_cmd(tmp_path):
    env = {"LOCALAPPDATA": str(tmp_path)}
    calls, run = recorder()
    schedule.apply(schedule.plan(env, amemo=[r"C:\a\amemo.exe"], windows=True, vault=VAULT_A,
                                 config=r"C:\Users\u\amemo.toml"), env, runner=run)
    assert calls[0][:4] == ["schtasks", "/Create", "/TN", "amemo-maintain-0193a1b2c3d47e5f8a9b0c1d2e3f4a5b"]
    xml = (tmp_path / "amemo" / "amemo-maintain-0193a1b2c3d47e5f8a9b0c1d2e3f4a5b.xml").read_bytes().decode("utf-16")
    assert "<Command>cmd.exe</Command>" in xml and "AMEMO_CONFIG=C:\\Users\\u\\amemo.toml" in xml
    assert "maintain run --once --scheduled" in xml


def test_config_with_quote_is_refused(tmp_path):
    with pytest.raises(schedule.ScheduleError):
        schedule.plan(linux_env(tmp_path), amemo=AMEMO, windows=False, vault=VAULT_A, config='/x/"evil.toml')


def test_failed_registration_restores_previous_files(tmp_path):
    env = linux_env(tmp_path)

    def broken(argv, env):
        raise schedule.ScheduleError("no bus")
    with pytest.raises(schedule.ScheduleError):
        schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False), env, runner=broken)
    assert not (tmp_path / "cfg/systemd/user/amemo-maintain.timer").exists()
    assert schedule.status(env, windows=False)["installed"] is False


@pytest.mark.parametrize("windows", [False, True])
def test_existing_short_name_is_reused_only_for_its_vault(tmp_path, windows):
    env = {**linux_env(tmp_path), "LOCALAPPDATA": str(tmp_path)}
    cfg = str(tmp_path / "old & config.toml")
    name = "amemo-maintain-0193a1b2c3d4"
    if windows:
        path = tmp_path / "amemo" / f"{name}.xml"
        path.parent.mkdir(parents=True)
        path.write_text(schedule.task_xml(AMEMO, cfg), encoding="utf-16")
    else:
        folder = tmp_path / "cfg/systemd/user"
        folder.mkdir(parents=True)
        (folder / f"{name}.service").write_text(schedule.service_text(AMEMO, cfg))
        (folder / f"{name}.timer").write_text(schedule.timer_text())
    _, run = recorder()
    assert schedule.status({**env, "AMEMO_CONFIG": cfg}, windows=windows, vault=VAULT_A)["installed"]
    kept = schedule.apply(schedule.plan(env, amemo=AMEMO, windows=windows, vault=VAULT_A, config=cfg), env, runner=run)
    assert kept.name == name and kept.changed
    assert schedule.status(env, windows=windows, vault=VAULT_A)["name"] == name
    # Even reusing this config path at a later time must not give the second vault control of the first task.
    other = schedule.apply(schedule.plan(env, amemo=AMEMO, windows=windows, vault=VAULT_B, config=cfg), env, runner=run)
    assert other.name == schedule.name_for(VAULT_B) and other.name != name
    schedule.apply(schedule.plan(env, amemo=AMEMO, windows=windows, vault=VAULT_B, config=cfg, remove=True), env, runner=run)
    assert schedule.status(env, windows=windows, vault=VAULT_A)["installed"]


def test_remembered_asks_the_scheduler_once_a_minute(monkeypatch):
    calls = []
    monkeypatch.setattr(schedule, "registration_present", lambda env, platform, name: calls.append(name) or True)
    now = [100.0]
    remembered = schedule.Remembered(ttl=60, clock=lambda: now[0])
    env = {"HOME": "/h"}
    assert remembered(env, "systemd", "amemo-maintain") and remembered(env, "systemd", "amemo-maintain")
    assert calls == ["amemo-maintain"]
    now[0] += 59
    remembered(env, "systemd", "amemo-maintain")
    assert len(calls) == 1
    now[0] += 2
    remembered(env, "systemd", "amemo-maintain")
    assert len(calls) == 2
    remembered(env, "systemd", "amemo-other")              # another entry is its own question
    assert len(calls) == 3
    remembered.forget()
    remembered(env, "systemd", "amemo-maintain")
    assert len(calls) == 4


def test_apply_forgets_the_remembered_answer(tmp_path, monkeypatch):
    env = {"HOME": str(tmp_path), "XDG_CONFIG_HOME": str(tmp_path / "cfg")}
    present = [False]
    monkeypatch.setattr(schedule, "registration_present", lambda env, platform, name: present[0])
    monkeypatch.setattr(schedule, "REMEMBERED", schedule.Remembered(ttl=3600))
    schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False), env, runner=lambda a, e: present.__setitem__(0, True))
    assert schedule.status(env, windows=False, present=schedule.REMEMBERED)["installed"] is True
    present[0] = False                                      # removed outside amemo: remembered within the minute
    assert schedule.status(env, windows=False, present=schedule.REMEMBERED)["installed"] is True
    assert schedule.status(env, windows=False)["installed"] is False
    with pytest.raises(schedule.ScheduleError):          # a repair the scheduler does not confirm still forgets
        schedule.apply(schedule.plan(env, amemo=AMEMO, windows=False), env, runner=lambda a, e: None)
    assert schedule.status(env, windows=False, present=schedule.REMEMBERED)["installed"] is False
