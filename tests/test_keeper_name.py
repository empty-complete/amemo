"""The keeper is called «Каталист»: the old name «Катализ» stays only in old specs under docs/superpowers and in
applied migrations (a changed migration file is refused by its sha256, amemo/db.py)."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OLD = "Катализ"


def test_the_old_keeper_name_is_gone_from_readme_code_and_tools():
    files = [ROOT / "README.ru.md", ROOT / "README.md"]
    for top in ("amemo", "tools", "tests", "plugins"):
        files += [p for p in (ROOT / top).rglob("*") if p.suffix in {".py", ".md", ".json", ".toml", ".txt"}]
    found = [f"{p.relative_to(ROOT)}:{n}" for p in files if p.is_file()
             for n, line in enumerate(p.read_text(encoding="utf-8", errors="ignore").splitlines(), 1)
             if OLD in line and p.name != Path(__file__).name]
    assert found == []
