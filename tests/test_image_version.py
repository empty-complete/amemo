"""tools/image_version.py: the release target of the Dockerfile names its version, warns off a release tag and stops
when the checkout has migrations the package from PyPI lacks (a server built from these sources would not start)."""
import importlib.util
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("image_version", Path(__file__).parents[1] / "tools" / "image_version.py")
image_version = importlib.util.module_from_spec(spec)
spec.loader.exec_module(image_version)


@pytest.fixture
def trees(tmp_path, monkeypatch):
    checkout, package = tmp_path / "checkout", tmp_path / "package"
    for root in (checkout, package):
        (root / "sql").mkdir(parents=True)
        (root / "__init__.py").write_text('__version__ = "0.1.0a18"\n')
        (root / "sql" / "0001_core.sql").write_text("SELECT 1;\n")
    monkeypatch.setattr(image_version, "RECORD", tmp_path / "version")
    monkeypatch.setattr(image_version, "installed", lambda: ("0.1.0a18", package))
    return checkout, package, tmp_path / "version"


def test_a_release_checkout_writes_the_version_without_a_warning(trees, capsys):
    checkout, _, record = trees
    assert image_version.main(["release", str(checkout)]) == 0
    out = capsys.readouterr().out
    assert record.read_text() == "0.1.0a18 pypi\n" and "installed from PyPI (release v0.1.0a18)" in out
    assert "WARNING" not in out


def test_a_checkout_with_other_code_builds_the_release_with_a_warning(trees, capsys):
    checkout, _, record = trees
    (checkout / "team.py").write_text("x = 1\n")
    assert image_version.main(["release", str(checkout)]) == 0
    assert "WARNING" in capsys.readouterr().out and record.read_text() == "0.1.0a18 pypi\n"


def test_a_checkout_with_newer_migrations_stops_and_names_the_tag_and_target_web(trees, capsys):
    checkout, _, record = trees
    (checkout / "sql" / "0058_newer.sql").write_text("SELECT 2;\n")
    assert image_version.main(["release", str(checkout)]) == 1
    err = capsys.readouterr().err
    assert "0058_newer.sql" in err and "git checkout vX" in err and "target web" in err
    assert not record.exists()
    assert image_version.main(["release", str(checkout), "--older-ok"]) == 0   # AMEMO_VERSION named (CI)
    assert record.read_text() == "0.1.0a18 pypi\n"


def test_the_wheels_of_the_branch_with_the_same_code_write_wheels(trees, capsys):
    checkout, package, record = trees
    for root in (checkout, package):
        (root / "team.py").write_text("x = 1\n")
    assert image_version.main(["wheels", str(checkout)]) == 0
    assert record.read_text() == "0.1.0a18 wheels\n" and "wheels of this branch" in capsys.readouterr().out


@pytest.mark.parametrize("change", ["other_py", "missing_py", "checkout_migration", "wheel_migration"])
def test_wheels_of_other_code_stop_the_build(trees, capsys, change):
    checkout, package, record = trees
    if change == "other_py":
        (checkout / "team.py").write_text("x = 1\n")
        (package / "team.py").write_text("x = 2\n")
    elif change == "missing_py":
        (checkout / "team.py").write_text("x = 1\n")
    elif change == "checkout_migration":
        (checkout / "sql" / "0070_newer.sql").write_text("SELECT 2;\n")
    else:
        (package / "sql" / "0070_extra.sql").write_text("SELECT 2;\n")
    assert image_version.main(["wheels", str(checkout)]) == 1
    assert "deploy/wheels" in capsys.readouterr().err and not record.exists()


def test_wheel_names_the_one_pure_wheel_and_refuses_none_or_two(tmp_path, capsys):
    (tmp_path / "amemo-0.1.0a19-py3-none-any.whl").write_bytes(b"")
    (tmp_path / "amemo_web-0.1.0a19-py3-none-any.whl").write_bytes(b"")
    (tmp_path / "amemo_gate-0.1.0a19-py3-none-manylinux2014_x86_64.whl").write_bytes(b"")
    assert image_version.main(["wheel", str(tmp_path), "amemo"]) == 0
    assert capsys.readouterr().out.strip().endswith("amemo-0.1.0a19-py3-none-any.whl")
    with pytest.raises(SystemExit):
        image_version.main(["wheel", str(tmp_path), "amemo_gate"])          # no pure wheel of it here
    (tmp_path / "amemo-0.1.0a18-py3-none-any.whl").write_bytes(b"")
    with pytest.raises(SystemExit):
        image_version.main(["wheel", str(tmp_path), "amemo"])
