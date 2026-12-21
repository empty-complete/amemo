"""`amemo maintain`: owner switches, status, schedule (with a recorder runner) — never the real OS schedule."""
import json
import re

import pytest

from amemo import cli, db
from amemo.maintenance import runs, schedule

pytestmark = pytest.mark.usefixtures("schedule_command_recorder")


@pytest.fixture(autouse=True)
def fake_os(monkeypatch):
    """Every OS scheduler command goes to this recorder; the real systemctl/schtasks never runs here."""
    calls = []
    monkeypatch.setattr(schedule, "run_command", lambda argv, env: calls.append(argv))
    return calls


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


@pytest.fixture
def menv(kb, dsn, tmp_path):
    return {"AMEMO_DSN": dsn, "HOME": str(tmp_path), "XDG_CONFIG_HOME": str(tmp_path / "cfg"),
            "AMEMO_DATA": str(tmp_path / "objects"), "PATH": str(tmp_path / "empty-bin"), "AMEMO_AGENT": "person:ann"}


def m(env, capsys, *args):
    code = cli.main(["maintain", *args, "--json"], env=env)
    out, err = capsys.readouterr()
    data = json.loads(out) if out.strip() else None
    return code, data, err + (json.dumps(data) if code else "")    # --json errors are problem objects on stdout


def test_enable_pause_resume_disable_round_trip(kb, menv, capsys):
    code, s, _ = m(menv, capsys, "enable")
    assert code == 0 and s["enabled"] is True and s["state"] == "idle"
    code, s, _ = m(menv, capsys, "pause")
    assert s["paused"] is True and s["state"] == "paused"
    code, s, _ = m(menv, capsys, "enable")
    assert s["paused"] is True                             # enabling again does not unpause
    code, s, _ = m(menv, capsys, "resume")
    assert s["paused"] is False and s["state"] == "idle"
    code, s, _ = m(menv, capsys, "disable")
    assert s["enabled"] is False and s["state"] == "off"


def test_status_contract(kb, menv, capsys):
    code, s, _ = m(menv, capsys, "status")
    assert code == 0 and {"enabled", "paused", "state", "publication", "executors", "schedule", "runs"} <= set(s)
    assert s["executors"]["linker"]["reason"] == "executor_missing"     # no claude on the empty PATH


def test_text_status_is_english(kb, menv, capsys):
    assert cli.main(["maintain", "status"], env=menv) == 0
    out = capsys.readouterr().out
    assert "Background maintenance: off" in out and not re.search("[А-Яа-яЁё]", out)


def test_configure_executors(kb, menv, capsys):
    runs.set_flags(kb, independent_review=True)        # otherwise the keeper reviews and the saved reviewer waits
    code, s, _ = m(menv, capsys, "configure", "--reviewer", "claude-code:claude-sonnet-5-5")
    assert code == 0 and s["executors"]["reviewer"]["model"] == "claude-sonnet-5-5"
    assert s["executors"]["reviewer"]["source"] == "settings"
    code, _, err = m(menv, capsys, "configure", "--linker", "claude-code:opus")
    assert code == 2 and "model_unpinned" in err
    code, _, err = m(menv, capsys, "configure", "--linker", "cowork:claude-opus-5-5")
    assert code == 2 and "executor_unsupported" in err
    code, s, _ = m(menv, capsys, "configure", "--reviewer", "default")
    assert s["executors"]["reviewer"]["source"] == "default"


def test_model_cannot_switch_maintenance(kb, menv, capsys):
    code, _, err = m({**menv, "AMEMO_AS_MODEL": "claude-opus-5-5"}, capsys, "enable")
    assert code != 0 and "person" in err
    assert runs.state(kb)["enabled"] is False


def test_paused_run_once_stays_paused(kb, menv, capsys):
    m(menv, capsys, "pause")
    code, out, _ = m(menv, capsys, "run", "--once")
    assert code == 0 and out["result"] == "paused"
    assert runs.state(kb)["paused"] is True


def test_scheduled_run_while_disabled_does_nothing(kb, menv, capsys):
    code, out, _ = m(menv, capsys, "run", "--once", "--scheduled")
    assert code == 0 and out["result"] == "skipped" and out["reasons"] == ["app_inactive"]


def test_now_with_missing_executable_is_skipped_not_crashed(kb, menv, capsys):
    code, out, _ = m(menv, capsys, "now")
    assert code == 0 and out["result"] in ("skipped", "refused")
    assert runs.state(kb)["checkpoint"] is None


def seed_legacy(kb, env):
    from amemo.maintenance import activation
    plan = schedule.plan(env, amemo=["amemo"], windows=False, vault=activation.vault_id(kb))
    schedule.apply(plan, env, runner=schedule.run_command)


def test_schedule_show_and_remove_use_recorder(kb, menv, capsys, fake_os):
    code, r, _ = m(menv, capsys, "schedule", "show")
    assert code == 0 and r["installed"] is False
    for extra in ([], ["--dry-run"]):
        code, _, error = m(menv, capsys, "schedule", "install", *extra)
        assert code != 0 and "app_schedule" in error and not fake_os
    seed_legacy(kb, menv)
    code, r, _ = m(menv, capsys, "schedule", "remove", "--dry-run")
    assert code == 0 and r["dry_run"] and r["changed"]
    code, r, _ = m(menv, capsys, "schedule", "remove")
    assert r["changed"] and fake_os[-1] == ["systemctl", "--user", "daemon-reload"]
    assert runs.state(kb)["enabled"] is False             # schedule never flips the owner's switches


@pytest.mark.parametrize("command", ["maintain", "maintain status", "maintain schedule", "maintain run"])
def test_help_is_english(command, capsys, tmp_path):
    code = cli.main([*command.split(), "--help"], env={"HOME": str(tmp_path), "AMEMO_LANG": "ru"})
    out, err = capsys.readouterr()
    assert code == 0 and not re.search("[А-Яа-яЁё]", out)


def test_enabling_app_schedule_removes_old_registration(kb, menv, capsys, fake_os):
    seed_legacy(kb, menv)
    fake_os.clear()
    code, s, _ = m(menv, capsys, "enable")
    assert code == 0 and not s["schedule"]["installed"] and s["schedule"]["error"] is None
    assert len(fake_os) == 2 and fake_os[-1] == ["systemctl", "--user", "daemon-reload"]
    for change in ("enable", "pause", "resume", "disable"):
        m(menv, capsys, change)
    assert len(fake_os) == 2


def test_enable_reports_registration_failure_and_retries(kb, menv, capsys, monkeypatch, fake_os):
    def broken(argv, env):
        raise schedule.ScheduleError("systemctl --user daemon-reload: exit code 1 Failed to connect to bus")
    seed_legacy(kb, menv)
    monkeypatch.setattr(schedule, "run_command", broken)
    code, s, _ = m(menv, capsys, "enable")
    assert code == 0 and s["enabled"] and s["schedule"]["installed"] and "bus" in s["schedule"]["error"]
    monkeypatch.setattr(schedule, "run_command", lambda argv, env: fake_os.append(argv))
    code, s, _ = m(menv, capsys, "enable")
    assert not s["schedule"]["installed"] and s["schedule"]["error"] is None


def test_schedule_rejects_config_repointed_to_another_vault(kb, menv, capsys, monkeypatch):
    from amemo.catalyst import recovery
    monkeypatch.setattr(recovery, "live", lambda: True)
    code, _, error = m(menv, capsys, "run", "--scheduled", "--once", "--vault", "00000000-0000-7000-8000-000000000001")
    assert code != 0 and "vault_mismatch" in error
    assert not runs.recent(kb) and runs.state(kb)["checkpoint"] is None
