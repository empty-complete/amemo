"""One owner action: changing maintenance removes the vault's legacy schedule (fake OS runner, temp profile)."""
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


def seed_legacy(conn, env, config=None):
    report = schedule.plan(env, amemo=["/opt/amemo"], windows=False, vault=vault(conn), config=config)
    schedule.apply(report, env, runner=Fake())


def test_enable_and_pause_only_change_app_flags(kb, env):
    fake = Fake()
    for _ in range(2):
        out = enable(kb, env, fake)
        assert out["enabled"] and not out["schedule"]["installed"] and not out["schedule"]["changed"]
    runs.set_flags(kb, paused=True)
    assert enable(kb, env, fake)["enabled"] and runs.state(kb)["paused"]
    runs.set_flags(kb, paused=False)
    assert fake.calls == [] and not runs.state(kb)["paused"]


@pytest.mark.parametrize("enabled", [True, False])
def test_switch_removes_old_owned_schedule(kb, env, enabled):
    seed_legacy(kb, env)
    fake = Fake()
    out = enable(kb, env, fake, on=enabled)
    assert out["enabled"] is enabled and not out["schedule"]["installed"]
    assert out["schedule"]["changed"] and fake.calls[-1] == ["systemctl", "--user", "daemon-reload"]
    enable(kb, env, fake, on=enabled)
    assert len(fake.calls) == 2


def test_cleanup_failure_preserves_definition_and_retry_works(kb, env):
    seed_legacy(kb, env)
    out = enable(kb, env, Fake(fail="Failed to connect to bus"))
    assert out["enabled"] and "Failed to connect to bus" in out["schedule"]["error"]
    assert status.status(kb, env, windows=False)["schedule"]["installed"]
    assert enable(kb, env, Fake())["schedule"]["error"] is None
    assert not status.status(kb, env, windows=False)["schedule"]["installed"]


def test_two_vaults_clean_up_only_their_own_registration(kb, pg2, env):
    db.prepare(pg2)
    seed_legacy(kb, env, "/home/u/a/amemo.toml")
    seed_legacy(pg2, env, "/home/u/b/amemo.toml")
    enable(kb, env, Fake(), config="/home/u/a/amemo.toml")
    assert not status.status(kb, env, windows=False)["schedule"]["installed"]
    assert status.status(pg2, env, windows=False)["schedule"]["installed"]


def test_cleanup_leaves_foreign_timer_untouched(kb, env, tmp_path):
    unit = tmp_path / "cfg/systemd/user" / f"{schedule.name_for(vault(kb))}.timer"
    unit.parent.mkdir(parents=True)
    unit.write_text("[Timer]\nOnCalendar=hourly\n")
    fake = Fake()
    assert enable(kb, env, fake)["enabled"]
    assert unit.read_text() == "[Timer]\nOnCalendar=hourly\n" and fake.calls == []
