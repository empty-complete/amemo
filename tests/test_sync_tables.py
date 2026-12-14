"""Список таблиц и колонок плана синхронизации, раздел (c), совпадает со схемой после всех миграций: таблица или
колонка без решения «синхронизируется / выводится / не покидает устройство» — ошибка (amemo/sync_schema.py)."""
from amemo import db, sync_schema


def test_every_table_has_a_sync_rule(pg):
    db.prepare(pg)
    tables = {r[0] for r in pg.execute(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() "
        "AND table_type = 'BASE TABLE'").fetchall()}
    assert sorted(tables - set(sync_schema.TABLES)) == [], "a table without a sync rule"
    assert sorted(set(sync_schema.TABLES) - tables) == [], "a rule for a table that does not exist"


def test_every_column_of_a_synced_table_has_a_rule(pg):
    db.prepare(pg)
    for table, (how, _) in sync_schema.TABLES.items():
        if how != sync_schema.SYNCED:
            continue
        columns = {r[0] for r in pg.execute(
            "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() "
            "AND table_name = %s", (table,)).fetchall()}
        ruled = set(sync_schema.COLUMNS.get(table, {}))
        assert sorted(columns - ruled) == [], f"{table}: a column without a sync rule"
        assert sorted(ruled - columns) == [], f"{table}: a rule for a column that does not exist"
