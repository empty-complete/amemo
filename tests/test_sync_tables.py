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


FILES_IN_PLACE = ("object_place", "object_copy", "object_facts", "object_held", "object_text_equal", "object_agents",
                  "file_request", "doc_job")


def test_tables_of_files_in_place_never_leave_this_computer(pg):
    """П4.12 (lit-3, 0070): восемь таблиц файлов на месте — местные; текст страниц больше не выводится заново, он
    хранится здесь и тоже местный."""
    db.prepare(pg)
    for table in FILES_IN_PLACE:
        assert sync_schema.TABLES[table] == (sync_schema.LOCAL, None), table
        assert pg.execute("SELECT to_regclass(%s)", (table,)).fetchone()[0] is not None, table
    assert sync_schema.TABLES["object_text"] == (sync_schema.LOCAL, None)


def test_tables_of_cloud_files_have_their_rules(pg):
    """П4.12 (lit-29, 0072): the witness travels with the revision, its check stays here; who sent a file is known to
    the server only; what this computer knows of the files of a crystal and the view cache stay here."""
    db.prepare(pg)
    assert sync_schema.TABLES["source_witness"] == (sync_schema.SYNCED, "revision.witnesses")
    assert sync_schema.TABLES["sync_file"] == (sync_schema.SERVER, None)
    for table in ("cloud_file", "view_cache"):
        assert sync_schema.TABLES[table] == (sync_schema.LOCAL, None), table
    assert sync_schema.COLUMNS["source_witness"]["fits"] == sync_schema.LOCAL
    assert sync_schema.COLUMNS["source_witness"]["received_at"] == sync_schema.LOCAL
    assert pg.execute("SELECT 1 FROM information_schema.columns WHERE table_name = 'sync_outbox' "
                      "AND column_name = 'witnesses'").fetchone()
