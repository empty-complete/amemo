"""Файлы стилей CSL в пакете (литература 8.7, lit-23a; П2.10). Без базы и без сети."""
import importlib.util
import tomllib
from pathlib import Path

ROOT = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("csl_styles", ROOT / "tools" / "csl_styles.py")
csl_styles = importlib.util.module_from_spec(spec)
spec.loader.exec_module(csl_styles)


def test_p2_10_style_files_equal_the_pinned_commit_with_the_licence_and_the_notice():
    assert csl_styles.check() == []
    assert "Attribution-ShareAlike 3.0" in (csl_styles.STYLES / "LICENSE").read_text(encoding="utf-8")
    notice = (ROOT / "NOTICE.txt").read_text(encoding="utf-8")
    assert "Citation" in notice and "CC BY-SA 3.0" in notice and "citeproc-py" in notice
    project = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert "amemo/packs/csl/styles/LICENSE" in project["project"]["license-files"]
    assert "packs/csl/styles/*" in project["tool"]["setuptools"]["package-data"]["amemo"]
    assert "citeproc-py==0.13.2" in project["project"]["dependencies"]
