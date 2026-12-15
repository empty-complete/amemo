"""Миграция 0043: роль verifier, настройки проверки, столбцы verification, таблицы Каталиста."""
import psycopg
import pytest

from amemo import db
from amemo.ids import uuid7


def test_verifier_role_and_settings(pg):
    db.prepare(pg)
    st = pg.execute("SELECT catalyst_verifies, verify_budget FROM maintenance_state WHERE id = 1").fetchone()
    assert st == (False, 100)       # проверка записей выключена, пока человек её не включит
    pg.execute("INSERT INTO maintenance_run (id, role, client) VALUES (%s, 'verifier', 'claude-code')", (uuid7(),))
    with pytest.raises(psycopg.errors.CheckViolation):
        pg.execute("INSERT INTO maintenance_run (id, role, client) VALUES (%s, 'judge', 'claude-code')", (uuid7(),))


def test_tables_exist(pg):
    db.prepare(pg)
    for t in ("catalyst_verdict", "review_batch", "review_batch_item", "catalyst_memory", "catalyst_note_flag"):
        assert pg.execute("SELECT to_regclass(%s)", (t,)).fetchone()[0] is not None
    cols = {r[0] for r in pg.execute("SELECT column_name FROM information_schema.columns "
                                     "WHERE table_name = 'verification'")}
    assert {"run_id", "model", "place"} <= cols


def test_lesson_length(pg):
    db.prepare(pg)
    with pytest.raises(psycopg.errors.CheckViolation):
        pg.execute("INSERT INTO catalyst_memory (id, text, origin) VALUES (%s, %s, 'pass')", (uuid7(), "x" * 301))
