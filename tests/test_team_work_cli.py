"""CLI работы команды (план 2026-12-14-amemo-team-work, задачи 4 и 9): amemo crystal kinds, amemo project bind|show,
amemo news."""
from test_cli import js

pytest_plugins = ["test_service_write", "test_cli"]      # фикстуры kb, run, env


def main_crystal(kb) -> str:
    return str(kb.execute("SELECT amemo_main_crystal()").fetchone()[0])


def test_amemo_crystal_kinds_shows_and_sets_the_list(run, kb):
    crystal = main_crystal(kb)
    code, out, err = run("crystal", "kinds", crystal)
    assert code == 0 and "every kind is accepted" in out, err
    code, out, err = run("crystal", "kinds", crystal, "--allow", "decision,note", "--json")
    assert code == 0, err
    assert js(out)["allowed"] == ["decision", "note"] and js(out)["personal"] == ["person"]
    code, out, _ = run("crystal", "kinds", crystal)
    assert "accepts decision, note (set by an administrator)" in out
    code, _, err = run("crystal", "kinds", crystal, "--allow", "nonsense")
    assert code == 2 and "not kinds of this base" in err
