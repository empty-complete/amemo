"""Порядки миграций частей в tools/upgrade_check.py (П4.1, П4.10, П4.11): проверка ловит то, что должна.

На настоящих файлах её гоняет задание upgrade в .github/workflows/ci.yml, на базах всех выпусков от 0.1.0a14 до
0.1.0a18. Здесь — на своих маленьких миграциях: базовая до 0061, одна у «людей», одна у литературы."""
import importlib.util
from pathlib import Path

import pytest

TOOL = Path(__file__).resolve().parents[1] / "tools" / "upgrade_check.py"
spec = importlib.util.spec_from_file_location("upgrade_check", TOOL)
uc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(uc)

BASE = """
CREATE TYPE place_kind AS ENUM ('path');
CREATE TABLE object (id integer PRIMARY KEY, label text NOT NULL);
CREATE TABLE source (atom integer, object_id integer REFERENCES object (id), quote text);
INSERT INTO object VALUES (1, 'СП 20.13330.2016'), (2, 'ГОСТ 7.1-2003');
INSERT INTO source VALUES (10, 1, 'Таблица 1'), (11, 2, NULL);
"""
PEOPLE = """
CREATE TABLE person_key (uid uuid PRIMARY KEY, label text);
ALTER TABLE object ADD COLUMN owner uuid;
"""
LITERATURE = """
CREATE TABLE object_place (id integer PRIMARY KEY, object_id integer NOT NULL REFERENCES object (id), person uuid);
ALTER TABLE object ADD COLUMN bib jsonb;
"""


def folder(tmp_path, people=PEOPLE, literature=LITERATURE) -> Path:
    sql = tmp_path / "sql"
    sql.mkdir()
    (sql / "0001_base.sql").write_text(BASE, encoding="utf-8")
    (sql / "0061_people.sql").write_text(people, encoding="utf-8")
    (sql / "0070_literature.sql").write_text(literature, encoding="utf-8")
    return sql


def test_orders_keep_each_family_ascending():
    people, literature = ["0061", "0062"], ["0070", "0071", "0072"]
    found = uc.orders(people, literature)
    assert found[0] == people + literature and found[1] == literature + people
    for order in found:
        assert [x for x in order if x in people] == people
        assert [x for x in order if x in literature] == literature
    assert uc.orders([], ["0070"]) == [["0070"]]


def test_p4_10_two_families_in_any_order_give_one_schema(pgdb, tmp_path):
    """П4.10, П4.1. Добавленные столбцы двух семей встают в разном порядке, а схема и прежние строки — те же."""
    dsn = pgdb()
    summary = uc.check_orders(dsn, sql_dir=folder(tmp_path))
    assert "1 of people, 1 of literature, 2 orders give one schema" in summary
    assert "'object': 2" in summary and "'source': 2" in summary


def test_p4_10_an_enum_value_added_by_both_families_is_another_schema(pgdb, tmp_path):
    """П4.10. ADD VALUE без BEFORE и AFTER из двух семей даёт разный порядок значений: схема не одна."""
    sql = folder(tmp_path, people=PEOPLE + "ALTER TYPE place_kind ADD VALUE 'person';\n",
                 literature=LITERATURE + "ALTER TYPE place_kind ADD VALUE 'zotero';\n")
    with pytest.raises(AssertionError, match=r"gives another schema .*\(П4\.10\).*enums"):
        uc.check_orders(pgdb(), sql_dir=sql)


def test_p4_10_a_file_that_needs_the_other_family_does_not_apply(pgdb, tmp_path):
    sql = folder(tmp_path, literature=LITERATURE + "ALTER TABLE person_key ADD COLUMN cite text;\n")
    with pytest.raises(AssertionError, match=r"order 0070 0061: 0070_literature.sql does not apply"):
        uc.check_orders(pgdb(), sql_dir=sql)


def test_p4_11_a_foreign_key_between_the_families_is_refused(pgdb, tmp_path):
    """П4.11. Между таблицами литературы и таблицами «ключи, люди, сеть» нет ни одного внешнего ключа."""
    sql = folder(tmp_path, literature=LITERATURE + """
DO $$ BEGIN
  IF to_regclass('person_key') IS NOT NULL THEN
    ALTER TABLE object_place ADD COLUMN signer uuid REFERENCES person_key (uid);
  END IF;
END $$;
""")
    with pytest.raises(AssertionError, match=r"foreign keys between the families \(П4\.11\).*object_place.*person_key"):
        uc.check_orders(pgdb(), sql_dir=sql)


def test_p4_1_rows_of_the_old_tables_stay_byte_for_byte(pgdb, tmp_path):
    """П4.1. Строки object, object_version, object_path, source и ревизий побайтно те же."""
    sql = folder(tmp_path, literature=LITERATURE + "UPDATE source SET quote = 'Таблица 2' WHERE atom = 10;\n")
    with pytest.raises(AssertionError, match=r"the rows of source changed \(П4\.1\)"):
        uc.check_orders(pgdb(), sql_dir=sql)
