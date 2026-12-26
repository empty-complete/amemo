"""tools/check_migrations.py: два файла миграций с одним номером, начиная с 0061, — отказ (П2.8)."""
import importlib.util
from pathlib import Path

TOOL = Path(__file__).resolve().parents[1] / "tools" / "check_migrations.py"
spec = importlib.util.spec_from_file_location("check_migrations", TOOL)
cm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cm)


def test_p2_8_two_files_with_one_number_from_0061_are_refused(tmp_path, capsys):
    """П2.8. CI отклоняет два файла миграций с одним номером, начиная с 0061."""
    for name in ("0060_outgoing_hash.sql", "0063_people.sql", "0070_files_in_place.sql"):
        (tmp_path / name).write_text("SELECT 1;\n", encoding="utf-8")
    assert cm.main([str(tmp_path)]) == 0
    (tmp_path / "0070_cards.sql").write_text("SELECT 1;\n", encoding="utf-8")
    assert cm.main([str(tmp_path)]) == 1
    assert "0070 is taken by 2 files: 0070_cards.sql, 0070_files_in_place.sql" in capsys.readouterr().err


def test_numbers_before_0061_and_other_files_are_not_checked():
    names = ["0045_a.sql", "0045_b.sql", "0061_a.sql", "README.md", "0061_b.txt", "0079_x.sql", "0079_y.sql"]
    assert cm.duplicates(names) == {"0079": ["0079_x.sql", "0079_y.sql"]}


def test_the_migrations_of_the_code_pass():
    assert cm.main([]) == 0
