"""One owner action: enabling maintenance also registers the vault's daily schedule (fake OS runner, temp profile)."""
import pytest

from amemo import db
from amemo.maintenance import activation, runs, schedule, status

pytestmark = pytest.mark.usefixtures("schedule_command_recorder")


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


@pytest.fixture
def env(tmp_path):
    return {"HOME": str(tmp_path), "XDG_CONFIG_HOME": str(tmp_path / "cfg"), "PATH": str(tmp_path / "nobin")}


class Fake:
    def __init__(self, fail=None):
        self.calls, self.fail = [], fail

    def __call__(self, argv, env):
        if self.fail:
            raise schedule.ScheduleError(self.fail)
        self.calls.append(argv)


def enable(conn, env, runner, on=True, config=None):
    return activation.set_enabled(conn, env, on, amemo=["/opt/amemo"], windows=False, runner=runner, config=config)


def vault(conn):
    return conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()[0]


def test_enable_registers_once_and_duplicate_enable_is_a_no_op(kb, env):
    fake = Fake()
    out = enable(kb, env, fake)
    assert out["enabled"] is True and out["schedule"]["installed"] and out["schedule"]["error"] is None
    assert out["schedule"]["name"] == schedule.name_for(vault(kb)) and out["schedule"]["changed"]
    n = len(fake.calls)
    assert n == 2
    again = enable(kb, env, fake)
    assert len(fake.calls) == n and again["schedule"]["changed"] is False and again["schedule"]["installed"]


def test_pause_and_resume_leave_the_schedule_alone(kb, env):
    fake = Fake()
    enable(kb, env, fake)
    n = len(fake.calls)
    runs.set_flags(kb, paused=True)
    runs.set_flags(kb, paused=False)
    assert len(fake.calls) == n and status.status(kb, env, windows=False)["schedule"]["installed"]


def test_installation_failure_is_reported_and_retry_works(kb, env):
    out = enable(kb, env, Fake(fail="systemctl --user daemon-reload: exit code 1 Failed to connect to bus"))
    assert out["enabled"] is True and out["schedule"]["installed"] is False
    assert "Failed to connect to bus" in out["schedule"]["error"]
    s = status.status(kb, env, windows=False)
    assert s["schedule"]["error"] and "Failed to connect to bus" in s["schedule"]["error"]
    fake = Fake()
    out = enable(kb, env, fake)
    assert out["schedule"]["installed"] and out["schedule"]["error"] is None and fake.calls
    assert status.status(kb, env, windows=False)["schedule"]["error"] is None


def test_disable_removes_the_schedule(kb, env):
    fake = Fake()
    enable(kb, env, fake)
    out = enable(kb, env, fake, on=False)
    assert out["enabled"] is False and out["schedule"]["installed"] is False
    assert ["systemctl", "--user", "daemon-reload"] == fake.calls[-1]


def test_two_vaults_get_their_own_schedules(kb, pg2, env):
    db.prepare(pg2)
    fake = Fake()
    enable(kb, env, fake, config="/home/u/a/amemo.toml")
    enable(pg2, env, fake, config="/home/u/b/amemo.toml")
    a, b = (status.status(c, env, windows=False)["schedule"] for c in (kb, pg2))
    assert a["installed"] and b["installed"] and a["name"] != b["name"]
    enable(kb, env, fake, on=False)
    assert not status.status(kb, env, windows=False)["schedule"]["installed"]
    assert status.status(pg2, env, windows=False)["schedule"]["installed"]


def test_foreign_unit_blocks_with_a_clear_error(kb, env, tmp_path):
    unit = tmp_path / "cfg/systemd/user" / f"{schedule.name_for(vault(kb))}.timer"
    unit.parent.mkdir(parents=True)
    unit.write_text("[Timer]\nOnCalendar=hourly\n")
    out = enable(kb, env, Fake())
    assert out["schedule"]["installed"] is False and "not written by amemo" in out["schedule"]["error"]
