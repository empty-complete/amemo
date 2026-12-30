"""Миграции SQL, загрузка словарей и шаблонов, продолжение счётчика id, защита истории — на PostgreSQL 18."""
import shutil
import threading
import unicodedata
import uuid

import psycopg
import pytest

from amemo import db, ids, packs
from v1_support import same_database

MIGRATIONS = ["0001_core.sql", "0002_objects.sql", "0003_packs.sql", "0004_hub.sql", "0005_search.sql",
              "0006_check.sql", "0007_ontology.sql", "0008_folders.sql", "0009_record_list.sql",
              "0010_graph_overview.sql", "0011_object_text_ocr.sql", "0012_tasks.sql",
              "0013_rename_amemo.sql", "0014_link_review.sql", "0015_maintenance.sql", "0016_submit_receipt.sql",
              "0017_derived.sql", "0018_verbatim.sql", "0019_enrichment.sql", "0020_schedule_registration.sql",
              "0021_enrichment_definition.sql", "0022_kind_alias.sql", "0023_maintenance_run_id.sql",
              "0024_revision_clarity.sql", "0025_agent_chat.sql", "0026_keeper_turn.sql", "0027_keeper_grouping.sql",
              "0028_keeper_review.sql", "0029_objects_as_atoms.sql", "0030_keeper_accounts.sql",
              "0031_person.sql", "0032_crystal.sql", "0033_team.sql",
              "0034_access_log_refusals.sql", "0035_member_model.sql", "0035_remote_once.sql",
              "0036_crystal_sync.sql", "0037_agent_effort.sql", "0038_team_work.sql", "0041_chat_threads.sql",
              "0042_duplicates.sql", "0043_catalyst_review.sql",
              "0044_cloud_access.sql", "0045_catalyst_scope.sql", "0045_kinds_version.sql",
              "0046_catalyst_memory.sql",
              "0047_catalyst_credit.sql", "0048_catalyst_jobs.sql", "0049_catalyst_turn_job.sql",
              "0050_catalyst_revision.sql", "0051_crystal_ontology.sql",
              "0052_catalyst_team.sql", "0053_catalyst_research.sql", "0054_ontology_references.sql",
              "0055_chat_duplicates.sql", "0056_catalyst_switch.sql", "0057_sync_ontology_stop.sql",
              "0058_catalyst_revision_runtime.sql", "0059_record_versions.sql", "0060_outgoing_hash.sql",
              "0061_keys.sql", "0062_join.sql", "0063_same.sql", "0064_people.sql", "0065_together.sql",
              "0070_files_in_place.sql", "0071_cards.sql", "0072_cloud_files.sql", "0073_zotero.sql",
              "0074_exchange.sql", "0075_styles.sql",
              "0080_catalyst_finding_item.sql", "0081_revision_attachments.sql",
              "0082_report_format.sql", "0087_owner_step.sql", "0088_access_keys.sql",
              "0089_chat_talk.sql", "0090_chat_files.sql", "0091_model_runs.sql", "0092_background.sql",
              "0093_own_model.sql", "0094_needs.sql", "0095_catalyst_compares.sql", "0096_crystal_rights.sql",
              "0097_notes.sql", "0098_talk_note.sql", "0099_grant_rights.sql", "0100_link_review_link.sql",
              "0101_tidy.sql", "0104_memory_beside.sql", "0105_advice_and_imports.sql",
              "0106_catalyst_numbers.sql", "0107_document_changes.sql"]


def test_migration_files_are_listed():
    """Новая миграция — сюда же: так её применение проверяют все тесты ниже."""
    assert sorted(p.name for p in db.SQL_DIR.glob("[0-9][0-9][0-9][0-9]_*.sql")) == MIGRATIONS


def test_migrate_applies_once(pg):
    assert db.migrate(pg) == MIGRATIONS
    assert db.migrate(pg) == []
    names = [r[0] for r in pg.execute("SELECT name FROM schema_migrations ORDER BY name")]
    assert names == MIGRATIONS


def test_a_base_already_at_0101_takes_the_files_that_came_later(pg, tmp_path, monkeypatch):
    old = tmp_path / "sql"
    names = ["0093_own_model.sql", "0098_talk_note.sql", "0104_memory_beside.sql", "0105_advice_and_imports.sql",
             "0106_catalyst_numbers.sql", "0107_document_changes.sql"]
    shutil.copytree(db.SQL_DIR, old, ignore=shutil.ignore_patterns(*names))
    with monkeypatch.context() as patch:
        patch.setattr(db, "SQL_DIR", old)
        assert "0101_tidy.sql" in db.prepare(pg)
    assert db.prepare(pg) == names
    assert db.migrate(pg) == []
    assert pg.execute("SELECT * FROM own_model").fetchall() == []
    assert pg.execute("SELECT without_search, offer, offer_record, cut FROM agent_chat_turn").fetchall() == []
    assert pg.execute("SELECT helped FROM written_here").fetchall() == []
    assert pg.execute("SELECT beside FROM catalyst_dependency").fetchall() == []


def test_a_crystal_joined_twice_in_0_1_0a18_keeps_its_last_connection(pg, migrations_before):
    """0.1.0a18 made a second row for the same crystal (home-2); the unique index of 0036 would stop the update."""
    crystal, other = ids.uuid7(), ids.uuid7()
    with migrations_before("0035_remote_once.sql"):
        db.migrate(pg)
        for name, of, day in (("home", crystal, 1), ("home-2", crystal, 2), ("work", other, 1), ("old", None, 1),
                              ("old-2", None, 2)):
            pg.execute("INSERT INTO remote (id, name, url, token, crystal, added_at) VALUES "
                       "(%s, %s, 'https://example.org', 't', %s, make_timestamptz(2026, 11, %s, 0, 0, 0))",
                       (ids.uuid7(), name, of, day))
    db.migrate(pg)
    assert [r[0] for r in pg.execute("SELECT name FROM remote ORDER BY name")] == ["home-2", "old", "old-2", "work"]


def test_trigger_functions_are_renamed(pg):
    """0013: функции триггеров — amemo_*, прежних amem_* нет; сообщения «amemo: …» — test_truncate_is_forbidden."""
    db.migrate(pg)
    names = {r[0] for r in pg.execute("SELECT proname FROM pg_proc WHERE proname LIKE 'amem%' "
                                      "AND pronamespace = current_schema()::regnamespace")}
    assert names == {"amemo_forbid_change", "amemo_revision_review", "amemo_link_retire", "amemo_source_check",
                     "amemo_review_item_check", "amemo_verbatim_revision",
                     "amemo_changeset_person", "amemo_main_crystal", "amemo_access_log_guard",
                     "amemo_sync_note", "amemo_sync_guard", "amemo_sync_history", "amemo_sync_backfill",
                     "amemo_seed_crystal_kinds", "amemo_record_merge_undo", "amemo_distinct_pair_withdraw",
                     "amemo_catalyst_server_mode", "amemo_catalyst_remote_epoch", "amemo_catalyst_public",
                     "amemo_catalyst_revoke_derived", "amemo_credit_sync", "amemo_pin_revision",
                     "amemo_record_ontology_change", "amemo_link_rel_definition", "amemo_init_ontology",
                     "amemo_atom_kind_definition", "amemo_definition_key", "amemo_version_answer_append_only",
                     "amemo_mirror_object", "amemo_text_guard", "amemo_file_request_open", "amemo_card_raw_append_only",
                     "amemo_key_note", "amemo_sync_note_files", "amemo_crystal_sort", "amemo_right_chosen",
                     "amemo_right_server", "amemo_right", "amemo_right_guard", "amemo_catalyst_atom_moved"}


def test_migrate_needs_utf8_database():
    """База не в UTF8 отвергается до первой миграции, с понятной причиной: иначе упал бы уже 0001 на первой кириллице."""
    class Conn:
        autocommit = True
        info = type("Info", (), {"parameter_status": lambda _, name: "SQL_ASCII"})()
        executed: list = []

        def execute(self, sql, params=None):
            self.executed.append(sql)

    conn = Conn()
    with pytest.raises(db.MigrationError, match="UTF8 encoding is required, not SQL_ASCII"):
        db.migrate(conn)
    assert conn.executed == []


@pytest.mark.parametrize("run", [db.migrate, db.rehearse])
def test_migrate_needs_postgresql_18(run):
    """Сервер старше PostgreSQL 18 отвергается до первой миграции и до пробного прогона: на младших версиях amemo
    не проверяется."""
    class Conn:
        autocommit = True
        info = type("Info", (), {"parameter_status": lambda _, name: "UTF8", "server_version": 160011})()
        executed: list = []

        def execute(self, sql, params=None):
            self.executed.append(sql)

    conn = Conn()
    with pytest.raises(db.MigrationError, match="PostgreSQL 18 or newer is required, but the server is 16"):
        run(conn)
    assert conn.executed == []


def test_changed_migration_is_refused(pg, tmp_path, monkeypatch):
    sql_dir = tmp_path / "sql"
    shutil.copytree(db.SQL_DIR, sql_dir)
    monkeypatch.setattr(db, "SQL_DIR", sql_dir)
    db.migrate(pg)
    path = sql_dir / "0001_core.sql"
    path.write_text(path.read_text(encoding="utf-8") + "\n-- правка задним числом\n", encoding="utf-8")
    with pytest.raises(db.MigrationError, match="0001_core.sql: the file was changed"):
        db.migrate(pg)


def _concept_count():
    return len(packs.service_concepts()) + sum(len(p.concepts) for p in packs.load_packs())


def _template_count():
    return sum(len(p.templates) for p in packs.load_packs())


def test_load_vocab_fills_concepts_and_templates(pg):
    db.migrate(pg)
    db.load_vocab(pg)
    db.load_vocab(pg)                                   # повторно — без ошибок и без дублей
    assert pg.execute("SELECT count(*) FROM concept").fetchone()[0] == _concept_count()
    assert pg.execute("SELECT count(*) FROM template").fetchone()[0] == _template_count()
    about = pg.execute("SELECT data FROM concept WHERE scheme = 'rel' AND code = 'about'").fetchone()[0]
    assert about["pairs"] == ["atom>atom"] and about["via_field"] == "about"
    origins = dict(pg.execute("SELECT scheme, min(origin) FROM concept GROUP BY scheme").fetchall())
    assert origins["kind"] == "core" and origins["status"] == "schema"


def test_pack_wins_over_agent_concept(pg):
    db.migrate(pg)
    pg.execute("INSERT INTO concept (scheme, code, data, origin, updated_at) VALUES "
               "('kind', 'fact', '{\"scheme\": \"kind\"}', 'agent', now())")
    db.load_vocab(pg)
    data, origin = pg.execute("SELECT data, origin FROM concept WHERE scheme = 'kind' AND code = 'fact'").fetchone()
    assert origin == "core" and data["label"]["ru"] == "факт"


def test_template_changed_without_new_version_is_refused(pg, monkeypatch):
    db.migrate(pg)
    db.load_vocab(pg)
    loaded = packs.load_packs()
    core = next(p for p in loaded if p.name == "core")
    core.templates = [t.model_copy(update={"description": None}) if t.code == "has_label" else t
                      for t in core.templates]
    monkeypatch.setattr(packs, "load_packs", lambda: loaded)
    with pytest.raises(db.MigrationError, match="template has_label 1.0.1: already loaded with other content"):
        db.load_vocab(pg)


def test_seed_ids_continues_after_latest_id(pg, monkeypatch):
    monkeypatch.setattr(ids, "_last_ms", ids._last_ms)      # вернуть счётчик после теста
    monkeypatch.setattr(ids, "_seq", ids._seq)
    db.prepare(pg)
    future = uuid.UUID(int=ids.uuid7().int + (10 * 24 * 3600 * 1000 << 80))   # id на 10 дней вперёд
    pg.execute("INSERT INTO agent (id) VALUES ('model:claude')")
    pg.execute("INSERT INTO changeset (id, agent, state, created_at) VALUES (%s, 'model:claude', 'approved', now())",
               (future,))
    db.seed_ids(pg)
    assert ids.uuid7() > future


def test_prepare_is_committed_and_visible(pg):
    db.prepare(pg)
    with same_database(pg) as other:
        assert other.execute("SELECT count(*) FROM schema_migrations").fetchone()[0] == len(MIGRATIONS)
        assert other.execute("SELECT count(*) FROM concept").fetchone()[0] == _concept_count()


def test_write_functions_need_autocommit(pg):
    with same_database(pg) as plain:                    # psycopg по умолчанию — без autocommit
        with pytest.raises(db.MigrationError, match="autocommit"):
            db.migrate(plain)


def test_concurrent_migrations_apply_once(pg):
    results, errors = [], []

    def run():
        try:
            with same_database(pg, autocommit=True) as conn:
                results.append(db.migrate(conn))
        except Exception as e:                                  # noqa: BLE001 — ошибку потока проверяет тест
            errors.append(e)

    threads = [threading.Thread(target=run) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert sorted(results) == [[], MIGRATIONS]


def test_missing_migration_file_is_refused(pg, tmp_path, monkeypatch):
    db.migrate(pg)
    monkeypatch.setattr(db, "SQL_DIR", tmp_path)                 # код «старее» базы
    with pytest.raises(db.MigrationError, match="the code does not have: 0001_core.sql"):
        db.migrate(pg)


PROTECTED = ["atom_revision", "link", "changeset", "status_log", "atom_about", "atom_derived",
             "template", "object", "object_path", "object_version", "object_status", "source",
             "review_item", "verification", "import_history", "folder_log", "crystal_log", "access_log"]


def test_truncate_is_forbidden(pg):
    """Every table of PROTECTED on one base: the refusal comes before the TRUNCATE does anything."""
    db.migrate(pg)
    for table in PROTECTED:
        with pytest.raises(psycopg.errors.RaiseException, match=f"amemo: TRUNCATE в таблице {table} запрещено"):
            pg.execute(f"TRUNCATE {table} CASCADE")


def _changeset_and_atom(pg):
    db.prepare(pg)                           # kind/rel — внешние ключи на concept; атому — основной кристалл (0032)
    pg.execute("INSERT INTO agent (id) VALUES ('model:claude')")
    cs, atom = ids.uuid7(), ids.uuid7()
    pg.execute("INSERT INTO changeset (id, agent, state, created_at) VALUES (%s, 'model:claude', 'approved', now())",
               (cs,))
    pg.execute("INSERT INTO atom (id, kind, status, created_at, status_changed_at) "
               "VALUES (%s, 'fact', 'draft', now(), now())", (atom,))
    return cs, atom


def test_ids_must_be_uuid7(pg):
    db.migrate(pg)
    _changeset_and_atom(pg)
    with pytest.raises(psycopg.errors.CheckViolation):
        pg.execute("INSERT INTO changeset (id, agent, state, created_at) VALUES (%s, 'model:claude', 'approved', now())",
                   (uuid.uuid4(),))


def test_review_decision_needs_reviewer_on_insert(pg):
    db.migrate(pg)
    cs, atom = _changeset_and_atom(pg)
    with pytest.raises(psycopg.errors.CheckViolation):
        pg.execute("INSERT INTO atom_revision (id, atom_id, n, schema_version, payload, content_hash, changeset_id, "
                   "recorded_at, review_state) VALUES (%s, %s, 1, 'amem.atom/1', '{}', %s, %s, now(), 'accepted')",
                   (ids.uuid7(), atom, "sha256-c1:" + "0" * 64, cs))


def test_every_uuid_id_is_checked_for_uuid7(pg):
    """У каждой таблицы с id uuid — CHECK UUIDv7: один чужой id остановил бы сервер в seed_ids."""
    db.migrate(pg)
    tables = [r[0] for r in pg.execute(
        "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t "
        "ON t.table_schema = c.table_schema AND t.table_name = c.table_name "
        "WHERE c.table_schema = current_schema() AND c.column_name = 'id' AND c.data_type = 'uuid' "
        "AND t.table_type = 'BASE TABLE' ORDER BY c.table_name")]
    checked = {r[0] for r in pg.execute(
        "SELECT t.relname FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid "
        "WHERE c.contype = 'c' AND t.relnamespace = current_schema()::regnamespace "
        "AND pg_get_constraintdef(c.oid) LIKE '%(id)::text ~ ''^[0-9a-f]{8}-[0-9a-f]{4}-7%'")}
    assert {"object", "object_status", "source"} <= set(tables)
    assert set(tables) - checked == set()



def test_changeset_person_is_the_only_column_that_changes(pg):
    """0031: у пакета меняется только person (заполнение и ON UPDATE CASCADE из amemo identity adopt);
    остальное — как прежде, запрещено, и удалить пакет нельзя."""
    db.migrate(pg)
    cs, _ = _changeset_and_atom(pg)
    pg.execute("INSERT INTO agent (id) VALUES ('person:ann')")
    first, second = ids.uuid7(), ids.uuid7()
    pg.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'ann', 'person:ann')", (first,))
    pg.execute("UPDATE changeset SET person = %s WHERE id = %s", (first, cs))
    # 0082: у пакета с отчётом есть вычисляемая колонка — в триггере её у новой строки ещё нет, и смена person проходит
    checked = ids.uuid7()
    pg.execute("INSERT INTO changeset (id, agent, state, check_report, created_at) VALUES "
               "(%s, 'model:claude', 'approved', '{\"format\": \"amem.check/1\"}', now())", (checked,))
    pg.execute("UPDATE changeset SET person = %s WHERE id = %s", (first, checked))
    pg.execute("UPDATE person SET uid = %s WHERE uid = %s", (second, first))         # каскад в changeset
    assert pg.execute("SELECT person, report_format FROM changeset WHERE id = ANY(%s) ORDER BY report_format",
                      ([cs, checked],)).fetchall() == [(second, "amem.check/1"), (second, None)]
    for one, change in ((cs, "reason = 'задним числом'"), (checked, "reason = 'задним числом'"),
                        (checked, "check_report = '{\"format\": \"amem.tags/1\"}'")):
        with pytest.raises(psycopg.errors.RaiseException, match="amemo: UPDATE в таблице changeset запрещено"):
            pg.execute(f"UPDATE changeset SET {change} WHERE id = %s", (one,))
    with pytest.raises(psycopg.errors.RaiseException, match="amemo: DELETE в таблице changeset запрещено"):
        pg.execute("DELETE FROM changeset WHERE id = %s", (cs,))
    with pytest.raises(psycopg.errors.CheckViolation):
        pg.execute("INSERT INTO person (uid, agent) VALUES (%s, 'model:claude')", (ids.uuid7(),))
    pg.execute("INSERT INTO person (uid, name) VALUES (%s, 'гость')", (ids.uuid7(),))     # без агента — можно


def test_team_tables_keep_only_hashes_and_follow_the_person(pg):
    """0033: токены и приглашения — только sha256; участник, токен и приглашение идут за uid человека (adopt);
    журнал доступа не меняется."""
    db.migrate(pg)
    pg.execute("INSERT INTO agent (id) VALUES ('person:ann')")
    first, second = ids.uuid7(), ids.uuid7()
    pg.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'ann', 'person:ann')", (first,))
    pg.execute("INSERT INTO member (person, role) VALUES (%s, 'admin')", (first,))
    pg.execute("INSERT INTO access_token (id, hash, person, device) VALUES (%s, %s, %s, 'laptop')",
               (ids.uuid7(), DIGEST, first))
    pg.execute("INSERT INTO invitation (id, hash, member, expires_at) VALUES (%s, %s, %s, now() + interval '1 day')",
               (ids.uuid7(), "sha256:" + "cd" * 32, first))
    pg.execute("INSERT INTO access_log (action, actor) VALUES ('join', %s)", (first,))
    pg.execute("UPDATE person SET uid = %s WHERE uid = %s", (second, first))
    assert pg.execute("SELECT (SELECT person FROM member), (SELECT person FROM access_token), "
                      "(SELECT member FROM invitation), (SELECT actor FROM access_log)").fetchone() == \
        (second, second, second, first)
    with pytest.raises(psycopg.errors.CheckViolation):
        pg.execute("INSERT INTO access_token (id, hash, person, device) VALUES (%s, 'secret', %s, 'x')",
                   (ids.uuid7(), second))
    with pytest.raises(psycopg.errors.CheckViolation):
        pg.execute("INSERT INTO member (person, role) VALUES (%s, 'owner')", (ids.uuid7(),))
    with pytest.raises(psycopg.errors.RaiseException, match="amemo: DELETE в таблице access_log запрещено"):
        pg.execute("DELETE FROM access_log")
    with pytest.raises(psycopg.errors.RaiseException, match="amemo: UPDATE в таблице access_log запрещено"):
        pg.execute("UPDATE access_log SET address = 'x'")


def test_only_refusal_rows_of_the_access_log_are_deleted(pg):
    """0034: строки отказов (sign_in_refused, join_refused) удаляются — их чистит служба; любые другие — нет."""
    db.migrate(pg)
    pg.execute("INSERT INTO access_log (action, address) VALUES ('sign_in_refused', '203.0.113.1'), "
               "('join_refused', '203.0.113.2'), ('join', NULL), ('member_remove', NULL), ('token_revoke', NULL), "
               "('role_change', NULL)")
    assert pg.execute("DELETE FROM access_log WHERE action IN ('sign_in_refused', 'join_refused')").rowcount == 2
    for action in ("join", "member_remove", "token_revoke", "role_change"):
        with pytest.raises(psycopg.errors.RaiseException, match="amemo: DELETE в таблице access_log запрещено"):
            pg.execute("DELETE FROM access_log WHERE action = %s", (action,))

DIGEST = "sha256:" + "ab" * 32
NFD = unicodedata.normalize("NFD", "й.pdf")


def _objects(pg) -> dict:
    """Файл с путём, версией, текстом и отметкой; страница сайта и переписка с версией; файл и страница сайта без
    версий; ревизии двух атомов (второй — объект, вид document) с источником — строки, на которых проверяются ограничения таблиц объектов."""
    cs, atom = _changeset_and_atom(pg)
    world = {"file": ids.uuid7(), "web": ids.uuid7(), "message": ids.uuid7(), "bare": ids.uuid7(),
             "web_bare": ids.uuid7(), "revision": ids.uuid7(), "document": ids.uuid7(), "second_revision": ids.uuid7()}
    pg.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'a.pdf', now())",
               (world["file"],))
    pg.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'file', 'b.pdf', now())",
               (world["bare"],))
    pg.execute("INSERT INTO object (id, kind, url, retrieved_at, created_at) "
               "VALUES (%s, 'web', 'https://example.org/a', '2026-10-25', now())", (world["web"],))
    pg.execute("INSERT INTO object (id, kind, url, retrieved_at, created_at) "
               "VALUES (%s, 'web', 'https://example.org/c', '2026-10-25', now())", (world["web_bare"],))
    pg.execute("INSERT INTO object (id, kind, original_name, created_at) VALUES (%s, 'message', 'Письмо', now())",
               (world["message"],))
    pg.execute("INSERT INTO object_path (path, object_id, added_at) VALUES ('docs/a.pdf', %s, now())", (world["file"],))
    pg.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
               "VALUES (%s, 'file', 1, %s, 3, now())", (world["file"], DIGEST))
    for kind in ("web", "message"):
        pg.execute("INSERT INTO object_version (object_id, kind, n, recorded_at) VALUES (%s, %s, 1, now())",
                   (world[kind], kind))
    pg.execute("INSERT INTO object_text (digest, page, text) VALUES (%s, 1, 'страница')", (DIGEST,))
    pg.execute("INSERT INTO object_status (id, object_id, status, agent, changed_at) "
               "VALUES (%s, %s, 'parsed', 'model:claude', now())", (ids.uuid7(), world["file"]))
    pg.execute("INSERT INTO atom_revision (id, atom_id, n, schema_version, payload, content_hash, changeset_id, "
               "recorded_at, review_state) VALUES (%s, %s, 1, 'amem.atom/1', '{}', %s, %s, now(), 'none')",
               (world["revision"], atom, "sha256-c1:" + "0" * 64, cs))
    pg.execute("INSERT INTO source (id, atom_revision_id, position, object_id, object_version) "
               "VALUES (%s, %s, 0, %s, 1)", (ids.uuid7(), world["revision"], world["file"]))
    pg.execute("INSERT INTO atom (id, kind, status, created_at, status_changed_at) "
               "VALUES (%s, 'document', 'draft', now(), now())", (world["document"],))
    pg.execute("INSERT INTO atom_revision (id, atom_id, n, schema_version, payload, content_hash, changeset_id, "
               "recorded_at, review_state) VALUES (%s, %s, 1, 'amem.atom/1', '{}', %s, %s, now(), 'none')",
               (world["second_revision"], world["document"], "sha256-c1:" + "1" * 64, cs))
    pg.execute("INSERT INTO source (id, atom_revision_id, position, object_id, object_version) "
               "VALUES (%s, %s, 0, %s, 1)", (ids.uuid7(), world["second_revision"], world["file"]))
    return world


OBJECT_ROWS = {"object": "original_name", "object_path": "path", "object_version": "size", "object_status": "note"}


@pytest.mark.parametrize("op", ["UPDATE", "DELETE"])
@pytest.mark.parametrize("table", OBJECT_ROWS)
def test_object_rows_cannot_change(pg, table, op):
    """Объекты, их пути, версии и отметки не меняются и не удаляются: копия по ссылке источника — навсегда."""
    db.migrate(pg)
    _objects(pg)
    column = OBJECT_ROWS[table]
    sql = f"UPDATE {table} SET {column} = {column}" if op == "UPDATE" else f"DELETE FROM {table}"
    with pytest.raises(psycopg.errors.RaiseException, match=f"amemo: {op} в таблице {table} запрещено"):
        pg.execute(sql)


def test_source_row_changes_only_by_check_result(pg):
    """Строку источника меняет только итог сверки с файлом; удалить её нельзя."""
    db.migrate(pg)
    _objects(pg)
    pg.execute("UPDATE source SET verdict = 'ok', page = 2, anchor = 'Таблица 1', checked_at = now()")
    with pytest.raises(psycopg.errors.RaiseException, match="только итог сверки"):
        pg.execute("UPDATE source SET quote = 'другая цитата'")
    with pytest.raises(psycopg.errors.RaiseException, match="нельзя удалить"):
        pg.execute("DELETE FROM source")


def _insert_object(kind, name=None, url=None, retrieved=None):
    return ("INSERT INTO object (id, kind, original_name, url, retrieved_at, created_at) "
            "VALUES (%(new)s, %(kind)s, %(name)s, %(url)s, %(retrieved)s, now())",
            {"kind": kind, "name": name, "url": url, "retrieved": retrieved})


def _insert_version(object_key, kind, n, digest=None, size=None):
    return ("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
            "VALUES (%(object)s, %(kind)s, %(n)s, %(digest)s, %(size)s, now())",
            {"object_key": object_key, "kind": kind, "n": n, "digest": digest, "size": size})


def _insert_source(position=1, verdict=None, checked=False, page=None, anchor=None, revisions=("atom",), version=1,
                   edition=None):
    """revisions — чья ревизия у источника: atom (первый атом), second (второй) или ни одной; unknown — ревизии нет."""
    return ("INSERT INTO source (id, atom_revision_id, position, object_id, object_version, "
            "verdict, page, anchor, edition_id, checked_at) VALUES (%(new)s, %(atom_ref)s, "
            "%(position)s, %(file)s, %(version)s, %(verdict)s, %(page)s, %(anchor)s, %(edition)s, "
            "CASE WHEN %(checked)s THEN now() END)",
            {"position": position, "verdict": verdict, "checked": checked, "page": page, "anchor": anchor,
             "revisions": revisions, "version": version, "edition": edition})


def _row(world, params):
    """Параметры вставки: новый id, строки из _objects и параметры случая."""
    row = {"new": ids.uuid7(), "missing": ids.uuid7(), "nfd": NFD, "digest": DIGEST, **world, **params}
    if "object_key" in row:
        row["object"] = world[row["object_key"]]
    revisions = row.get("revisions", ())
    row["atom_ref"] = (world["revision"] if "atom" in revisions else world["second_revision"]
                       if "second" in revisions else ids.uuid7() if "unknown" in revisions else None)
    return row


Check, Unique, Foreign = (psycopg.errors.CheckViolation, psycopg.errors.UniqueViolation,
                          psycopg.errors.ForeignKeyViolation)
# в каждом случае нарушено ровно одно правило — убранное ограничение не спрячется за соседним
VIOLATIONS = {
    "сайт без адреса": (*_insert_object("web", retrieved="2026-10-25"), Check),
    "пустой адрес": (*_insert_object("web", url="", retrieved="2026-10-25"), Check),
    "файл с адресом": (*_insert_object("file", name="c.pdf", url="https://example.org/c"), Check),
    "сайт без даты обращения": (*_insert_object("web", url="https://example.org/b"), Check),
    "переписка с датой обращения": (*_insert_object("message", name="Ещё письмо", retrieved="2026-10-25"), Check),
    "файл без имени": (*_insert_object("file"), Check),
    "пустое имя": (*_insert_object("file", name=""), Check),
    "имя не в NFC": (*_insert_object("file", name=NFD), Check),
    "адрес не в NFC": (*_insert_object("web", url="https://example.org/" + NFD, retrieved="2026-10-25"), Check),
    "путь не в NFC": ("INSERT INTO object_path (path, object_id, added_at) VALUES (%(nfd)s, %(file)s, now())",
                      {}, Check),
    "пустой путь": ("INSERT INTO object_path (path, object_id, added_at) VALUES ('', %(file)s, now())", {}, Check),
    "путь у страницы сайта": ("INSERT INTO object_path (path, object_id, added_at) "
                              "VALUES ('docs/web.pdf', %(web)s, now())", {}, Foreign),
    "путь у второго объекта": ("INSERT INTO object_path (path, object_id, added_at) "
                               "VALUES ('docs/a.pdf', %(bare)s, now())", {}, Unique),
    "путь с видом сайта": ("INSERT INTO object_path (path, object_id, kind, added_at) "
                           "VALUES ('docs/web.pdf', %(web)s, 'web', now())", {}, Check),
    "digest без размера": (*_insert_version("bare", "file", 1, "sha256:" + "cd" * 32), Check),
    "файл без digest": (*_insert_version("bare", "file", 1), Check),
    "digest не sha256": (*_insert_version("bare", "file", 1, "sha256:XYZ", 3), Check),
    "digest у страницы сайта": (*_insert_version("web_bare", "web", 1, "sha256:" + "cd" * 32, 3), Check),
    "размер у страницы сайта": (*_insert_version("web_bare", "web", 1, size=5), Check),
    "версия 0": (*_insert_version("bare", "file", 0, "sha256:" + "cd" * 32, 3), Check),
    "отрицательный размер": (*_insert_version("bare", "file", 1, "sha256:" + "cd" * 32, -1), Check),
    "вторая версия переписки": (*_insert_version("message", "message", 2), Check),
    "вид версии не тот": (*_insert_version("bare", "web", 1), Foreign),
    "страница 0 с текстом": ("INSERT INTO object_text (digest, page, text) VALUES (%(digest)s, 0, 'текст')", {},
                             Check),
    "отрицательная страница текста": ("INSERT INTO object_text (digest, page, text) VALUES (%(digest)s, -1, '')", {},
                                      Check),
    "отметка неизвестного агента": ("INSERT INTO object_status (id, object_id, status, agent, changed_at) "
                                    "VALUES (%(new)s, %(file)s, 'parsed', 'model:nobody', now())", {}, Foreign),
    "отметка неизвестного объекта": ("INSERT INTO object_status (id, object_id, status, agent, changed_at) "
                                     "VALUES (%(new)s, %(missing)s, 'parsed', 'model:claude', now())", {}, Foreign),
    "источник без ревизии": (*_insert_source(revisions=()), psycopg.errors.NotNullViolation),
    "источник неизвестной ревизии": (*_insert_source(revisions=("unknown",)), Foreign),
    "итог сверки без времени": (*_insert_source(verdict="ok"), Check),
    "время сверки без итога": (*_insert_source(checked=True), Check),
    "страница без итога сверки": (*_insert_source(page=3), Check),
    "место без итога сверки": (*_insert_source(anchor="Таблица 1"), Check),
    "страница 0": (*_insert_source(verdict="ok", checked=True, page=0), Check),
    "тот же номер в ревизии": (*_insert_source(position=0), Unique),
    "тот же номер во второй ревизии": (*_insert_source(position=0, revisions=("second",)), Unique),
    "отрицательный номер источника": (*_insert_source(position=-1), Check),
    "версии объекта нет": (*_insert_source(version=5), Foreign),
    "редакции нет": (*_insert_source(edition=ids.uuid7()), Foreign),
}
VALID = [
    _insert_object("web", url="https://example.org/b", retrieved="2026-10-25"),
    _insert_object("message", name="Ещё письмо"),
    _insert_object("file", name="c.pdf"),
    _insert_object("file", name="a.pdf"),             # одноимённые файлы из разных папок — разные объекты
    _insert_object("file", name="Письмо"),            # имя уникально только у переписки
    _insert_version("bare", "file", 1, "sha256:" + "cd" * 32, 3),
    _insert_source(verdict="ok", checked=True, page=3, anchor="Таблица 1"),
    _insert_source(position=1, revisions=("second",)),
    # 0036: одно содержимое и один адрес могут быть у двух объектов (личного и объекта сервера команды)
    _insert_version("bare", "file", 2, DIGEST, 3),
    _insert_object("web", url="https://example.org/a", retrieved="2026-10-25"),
    _insert_object("message", name="Письмо"),
]


def test_object_constraints(pg):
    """Every case of VIOLATIONS on one base: each refused insert is its own statement and leaves nothing."""
    db.migrate(pg)
    world = _objects(pg)
    for case, (sql, params, error) in VIOLATIONS.items():
        with pytest.raises(error):
            pg.execute(sql, _row(world, params))
            pytest.fail(f"{case}: not refused")
        assert pg.info.transaction_status == psycopg.pq.TransactionStatus.IDLE, case


def test_object_constraints_accept_valid_rows(pg):
    """Те же вставки с правильными значениями проходят: каждый случай выше отвергнут своим правилом."""
    db.migrate(pg)
    world = _objects(pg)
    for sql, params in VALID:
        pg.execute(sql, _row(world, params))


def test_crystal_log_changes_only_the_person(pg):
    """0032: журнал кристаллов — только добавление; меняется лишь person (ON UPDATE CASCADE из amemo identity adopt)."""
    db.prepare(pg)
    main = pg.execute("SELECT id FROM crystal").fetchone()[0]
    pg.execute("INSERT INTO agent (id) VALUES ('person:ann')")
    first, second = ids.uuid7(), ids.uuid7()
    pg.execute("INSERT INTO person (uid, name, agent) VALUES (%s, 'ann', 'person:ann')", (first,))
    pg.execute("INSERT INTO crystal_log (agent, person, action, crystal) VALUES ('person:ann', %s, 'rename', %s)",
               (first, main))
    pg.execute("UPDATE person SET uid = %s WHERE uid = %s", (second, first))
    assert pg.execute("SELECT person FROM crystal_log").fetchone()[0] == second
    with pytest.raises(psycopg.errors.RaiseException, match="amemo: UPDATE в таблице crystal_log запрещено"):
        pg.execute("UPDATE crystal_log SET action = 'create'")
    with pytest.raises(psycopg.errors.RaiseException, match="amemo: DELETE в таблице crystal_log запрещено"):
        pg.execute("DELETE FROM crystal_log")
    with pytest.raises(psycopg.errors.CheckViolation):
        pg.execute("INSERT INTO crystal (id, name) VALUES (%s, '  ')", (ids.uuid7(),))
