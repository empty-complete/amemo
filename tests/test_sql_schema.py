"""SQL сходится со схемой LinkML. SQL пишется вручную, поэтому его согласие держат эти проверки:
- перечни в CHECK совпадают с перечислениями схемы, и каждый перечень в базе либо сверяется, либо явно служебный;
- у каждого технического поля записей и у каждого поля источника есть столбец;
- формат content_hash в CHECK таблиц ревизий — тот же шаблон, что в схеме;
- список симметричных видов в индексе link_active — тот же, что в словаре rel."""
import re

import pytest

from amemo import db, lookup, objects, packs, records
from v1_support import schema_attrs, schema_yaml

ENUM_COLUMNS = [
    ("atom", "status", "Status"),
    ("atom_revision", "review_state", "ReviewState"),
    ("changeset", "state", "ChangesetState"),
    ("activity", "kind", "ActivityKind"),
    ("status_log", "status", "Status"),
    ("template", "target", "TemplateTarget"),
    ("object", "kind", "ObjectKind"),
    ("object_status", "status", "ObjectStatus"),
    ("source", "role", "SourceRole"),
    ("source", "verdict", "SourceVerdict"),
    ("review_item", "reason", "ReviewReason"),
    ("review_item", "state", "ReviewItemState"),
    ("verification", "method", "VerificationMethod"),
    ("verification", "outcome", "VerificationOutcome"),
]
# Служебные перечни базы без соответствующего перечисления в LinkML.
NOT_ENUM = {
    # how two cloud rows became one record (0063, net-2): read by amemo/versions/family.py
    ("atom_family", "found"),
    ("catalyst_policy", "priority"),
    # what an agent may do in a crystal of this computer, and the notice of the update (0096): amemo/rights.py
    ("crystal_right", "mode"), ("crystal_right", "sort"), ("catalyst_policy_epoch", "right_notice"),
    # marks at a record (0097): amemo/catalyst/marks.py
    ("note_mark", "kind"), ("note_mark", "by"), ("note_mark", "answer"),
    ("catalyst_report", "mode"), ("catalyst_revision_unit", "outcome"),
    ("catalyst_research_offer", "status"), ("document_attachment", "receipt_action"),
    ("catalyst_job", "state"), ("catalyst_job", "switch"), ("catalyst_step", "status"),
    # Вид записи в журнале, проекции или исходном тексте ревизии (atom/entity).
    ("status_log", "target"),
    ("search_document", "target"),
    ("search_code", "target"),
    ("embedding", "target"),
    ("review_item", "target"),
    ("import_history", "target"),
    ("folder_log", "target"),
    ("crystal_log", "action"),  # действие с кристаллом: create, rename, move, merge
    # синхронизация командного кристалла (0036): вид строки журнала, состояние связи, вид известного, единица
    ("sync_log", "kind"),
    ("remote", "sync_state"),
    ("sync_known", "kind"),
    ("sync_outbox", "state"),
    ("sync_object", "origin"),
    # версии одной записи (0059): как найдена пара и ответ человека — местные таблицы, не поля схемы записи
    ("version_pair", "found"),
    ("version_answer", "answer"),
    # ключи людей (0061): состояние ключа и чем он доказан, роль подписи, как написана строка здесь
    ("person_key", "state"), ("person_key", "by"), ("revision_signature", "role"), ("written_here", "how"),
    ("mirror_object", "origin"),  # объект копии (0059): тот же признак, что sync_object.origin, и переживает копию базы
    # файлы на месте (0070): вид и сторона места, раскладка и происхождение копии, откуда придержанный файл,
    # запрос файла, работа со счётом — местные таблицы, не поля схемы записи
    ("object_place", "kind"), ("object_place", "host"),
    ("object_copy", "layout"), ("object_copy", "origin"),
    ("object_held", "source"),
    ("file_request", "host"), ("file_request", "state"),
    ("doc_job", "state"),
    # Zotero (0073): что стало с файлом отправленной карточки, откуда окружение цитаты — местные таблицы
    ("zotero_sent", "file"), ("quote_around", "origin"),
    # карточка документа (0071): вид ключа, формат и состояние присланных данных, откуда ключ ссылки, чего ждёт обмен
    ("card_key", "kind"), ("card_raw", "format"), ("card_proposal", "state"), ("cite_key", "origin"),
    ("sync_need", "need"),
    ("source_witness", "fits"),  # what keys.check answered here about a witness of a check (0072): local
    ("bib_style", "origin"),  # стиль списка (0075): из коробки или добавлен человеком — местная таблица
    ("bib_export", "host"),  # запомненный файл экспорта (0074): сторона пути, как у object_place
    ("bib_export", "format"),  # bibtex, ris, csl
    ("bib_import", "format"),
    ("catalyst_destination", "purpose"),
    ("catalyst_memory_item", "purpose"),
    ("project_trust", "state"),  # подтверждение привязки репозитория (0038): ждёт, доверено, отклонено
    ("revision_verbatim", "target"),
    ("object_text", "text_source"),  # откуда взят текст страницы в кэше
    ("task", "state"),  # состояние задачи службы (TaskView)
    ("agent_chat_turn", "task"),  # режим обращения к хранителю: вопрос, статистика или реорганизация
    # Фоновый обход: полномочия запуска, источник сведений о модели и результат выполнения.
    ("maintenance_run", "role"),
    ("maintenance_run", "model_source"),
    ("maintenance_run", "state"),
    ("maintenance_state", "last_result"),
    # Когда Каталист работает сам и сколько процентов недели (0092).
    ("maintenance_state", "run_when"), ("maintenance_state", "week_share"),
    ("run_credential", "role"),
    ("record_merge", "rule"),  # признак объединения дубликатов (amemo/merges.py: RULES)
    # Доступ из облачных чатов (0044): вид клиента OAuth, объём и причина отзыва доступа, решение, вид токена; вход
    # это или ключ доступа (0088).
    ("oauth_client", "kind"),
    ("oauth_grant", "kind"),
    ("oauth_grant", "scope"),
    ("oauth_grant", "revoked_why"),
    ("oauth_request", "decision"),
    ("oauth_request", "approved_scope"),
    # права входа и ключа в своих и облачных кристаллах (0099): те же deny, read, service, что у crystal_right
    ("oauth_grant", "own_mode"), ("oauth_grant", "cloud_mode"),
    ("oauth_request", "approved_own"), ("oauth_request", "approved_cloud"),
    ("oauth_token", "kind"),
    ("link_run", "role"),
    ("link_run", "model_source"),
    # Проверка машинной связи: разрешённое подмножество словаря rel, заявка и решение рецензента.
    ("link_proposal", "rel"),
    ("link_proposal", "origin"),
    ("link_proposal", "proposer_model_source"),
    ("link_proposal", "state"),
    ("link_review", "verdict"),
    ("link_review", "outcome"),
    # Обратимое разбиение и история групп записей.
    ("derived_op", "state"),
    ("molecule", "state"),
    ("molecule_event", "action"),
    # История выбора вида записи и независимая проверка предложений обогащения.
    ("kind_event", "action"),
    ("enrich_proposal", "op"),
    ("enrich_proposal", "proposer_model_source"),
    ("enrich_proposal", "state"),
    ("enrich_review", "reviewer_model_source"),
    ("enrich_review", "verdict"),
    ("enrich_review", "outcome"),
    # Учётные записи хранителя с ключом API: у каких провайдеров они бывают.
    ("keeper_account", "provider"),
    ("own_model", "result"),  # что умеет модель для ответов в панели (0093)
    # Командный кристалл: роль участника и приглашения, действие журнала доступа, роль в подключённом кристалле.
    ("member", "role"),
    ("invitation", "role"),
    # действие журнала доступа с 0062 — по образцу (team.ACTIONS), а не перечнем; заявки на доступ и их отметка
    ("access_ask", "state"), ("access_ask", "role"), ("asked", "state"),
    ("remote", "role"),
    # Каталист разбирает очередь (0043): вид и итог его вердикта, состояние, откуда урок, решение по заметке.
    ("catalyst_verdict", "kind"),
    ("catalyst_verdict", "outcome"),
    ("catalyst_verdict", "recommend"),
    ("catalyst_verdict", "state"),
    ("catalyst_memory", "origin"),
    ("catalyst_note_flag", "decision"),
    # Расходы Каталиста (0091): итог запуска модели, вид окна лимита, ответ на сообщение.
    ("model_run", "state"),
    ("limit_reading", "kind"),
    ("catalyst_notice", "answer"),
}

# поля записей схемы, которых нет в теле ревизии, → где они хранятся
RECORD_COLUMNS = {
    "Atom": {"id": "atom.id", "schema_version": "atom_revision.schema_version", "revision": "atom_revision.n",
             "content_hash": "atom_revision.content_hash", "status": "atom.status", "folder": "atom.folder",
             "review_state": "atom_revision.review_state", "created_at": "atom.created_at",
             "recorded_at": "atom_revision.recorded_at", "changeset": "atom_revision.changeset_id",
             "agent": "changeset.agent", "activity": "changeset.activity"},
    "Link": {"id": "link.id", "rel": "link.rel", "src": "link.src_atom",
             "dst": "link.dst_atom", "note": "link.note", "qualifiers": "link.qualifiers",
             "confidence": "link.confidence", "created_at": "link.created_at", "changeset": "link.changeset_id",
             "agent": "link.agent", "retired_at": "link.retired_at"},
    "Changeset": {"id": "changeset.id", "agent": "changeset.agent", "activity": "changeset.activity",
                  "reason": "changeset.reason", "state": "changeset.state", "check_report": "changeset.check_report",
                  "created_at": "changeset.created_at"},
    "Activity": {"id": "activity.id", "kind": "activity.kind", "label": "activity.label",
                 "started_at": "activity.started_at", "ended_at": "activity.ended_at"},
    "Agent": {"id": "agent.id", "name": "agent.name"},
    "ObjectRecord": {"id": "object.id", "kind": "object.kind", "original_name": "object.original_name",
                     "media_type": "object.media_type", "format_puid": "object.format_puid", "url": "object.url",
                     "retrieved_at": "object.retrieved_at", "logical_paths": "object_path.path",
                     "versions": "object_version.object_id"},
    "ObjectVersion": {"n": "object_version.n", "digest": "object_version.digest", "size": "object_version.size",
                      "recorded_at": "object_version.recorded_at"},
}
PAYLOAD = {"Atom": "AtomPayload", "Link": None, "Changeset": None, "Activity": None,
           "Agent": None, "ObjectRecord": None, "ObjectVersion": None}
# поля источника в теле ревизии → где они хранятся; path бывает только во входных данных
SOURCE_COLUMNS = {"object": "source.object_id", "object_version": "source.object_version",
                  "digest": "object_version.digest", "selectors": "source.selectors", "quote": "source.quote",
                  "edition": "source.edition_id", "role": "source.role",
                  "prefix": "atom_revision.payload", "suffix": "atom_revision.payload",
                  "identifier": "atom_revision.payload"}
LITERAL = r"'([^']+)'::text"


def _check_defs(conn, table: str | None = None) -> list[tuple[str, str]]:
    """Ограничения CHECK текущей схемы: (таблица, текст определения)."""
    sql = ("SELECT t.relname, pg_get_constraintdef(c.oid) FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid "
           "WHERE c.contype = 'c' AND t.relnamespace = current_schema()::regnamespace")
    if table:
        return conn.execute(sql + " AND t.relname = %s", (table,)).fetchall()
    return conn.execute(sql).fetchall()


def _check_values(conn, table: str, column: str) -> set[str]:
    defs = [d for _, d in _check_defs(conn, table) if re.search(rf"\(\(?{column} = ANY", d)]
    assert len(defs) == 1, f"{table}.{column}: ждали одно ограничение-перечень, нашли {defs}"
    return set(re.findall(LITERAL, defs[0]))


@pytest.mark.parametrize("table, column, enum", ENUM_COLUMNS, ids=[f"{t}.{c}" for t, c, _ in ENUM_COLUMNS])
def test_check_lists_match_enums(pg, table, column, enum):
    db.migrate(pg)
    assert _check_values(pg, table, column) == set(schema_yaml()["enums"][enum]["permissible_values"])


def test_every_check_list_is_known(pg):
    """Новый перечень в CHECK (например, в миграции части 2.2) не останется без сверки со схемой."""
    db.migrate(pg)
    found = {(t, m) for t, d in _check_defs(pg) for m in re.findall(r"\(\(?(\w+) = ANY \(ARRAY\[", d)}
    assert found == {(t, c) for t, c, _ in ENUM_COLUMNS} | NOT_ENUM


def _columns(mapping: dict) -> set[str]:
    out = set()
    for where in mapping.values():
        out |= set(where) if isinstance(where, tuple) else {where}
    return out


@pytest.mark.parametrize("class_name", RECORD_COLUMNS)
def test_record_fields_have_columns(pg, class_name):
    """Каждое поле записи вне тела ревизии где-то хранится — новое поле схемы без столбца не пройдёт."""
    db.migrate(pg)
    fields = set(schema_attrs(class_name))
    if PAYLOAD[class_name]:
        fields -= set(schema_attrs(PAYLOAD[class_name]))
    assert fields == set(RECORD_COLUMNS[class_name])
    columns = {f"{t}.{c}" for t, c in pg.execute(
        "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()")}
    assert _columns(RECORD_COLUMNS[class_name]) <= columns


def test_source_fields_have_columns(pg):
    """Каждое сохраняемое поле источника привязано к столбцу, включая поля в sources[position] тела ревизии."""
    db.migrate(pg)
    assert set(schema_attrs("Source")) - {"path"} == set(SOURCE_COLUMNS)
    columns = {f"{t}.{c}" for t, c in pg.execute(
        "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()")}
    assert set(SOURCE_COLUMNS.values()) <= columns


def test_source_payload_fields_round_trip_by_position(pg):
    db.prepare(pg)
    version = objects.web(pg, "https://example.org/study")
    citation = {"object": version.ref, "object_version": version.n}
    pins = [
        {"quote": "One finding", "prefix": "First: ", "suffix": ".", "identifier": "doi:10.1234/first"},
        {"quote": "Another", "prefix": "", "suffix": " follows", "identifier": "https://example.org/second"},
        {"quote": "Older citation"},
    ]
    sources = [{**citation, **pin} for pin in pins]
    revision = records.commit(pg, [records.Item("atom", {"kind": "note", "label": {"en": "Study"},
                                                         "sources": sources})], agent="person:ann").revisions[0]
    fields = {k for k, column in SOURCE_COLUMNS.items() if column == "atom_revision.payload"}
    assert fields == pins[0].keys() - {"quote"}
    (stored,) = pg.execute("SELECT payload->'sources' FROM atom_revision WHERE id=%s", (revision.revision_id,)).fetchone()
    projected = lookup.revision_sources(pg, "atom", revision.revision_id)
    for rows in (stored, projected):
        assert [{k: row[k] for k in fields if k in row} for row in rows] == [
            {k: pin[k] for k in fields if k in pin} for pin in pins
        ]


@pytest.mark.parametrize("table, class_name", [("atom_revision", "Atom")])
def test_content_hash_check_matches_schema(pg, table, class_name):
    """Формат хэша ревизии в базе — тот же шаблон, что в схеме: хэши хранятся навсегда."""
    db.migrate(pg)
    patterns = [m.group(1) for _, d in _check_defs(pg, table)
                for m in [re.search(r"content_hash ~ '([^']+)'::text", d)] if m]
    assert patterns == [schema_attrs(class_name)["content_hash"]["pattern"]]


def test_symmetric_links_in_unique_index_match_vocab(pg):
    """Индекс link_active считает A→B и B→A одной связью ровно для симметричных видов словаря rel —
    в обоих выражениях CASE (least и greatest)."""
    db.migrate(pg)
    row = pg.execute("SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid "
                     "WHERE c.relname = 'link_active' AND c.relnamespace = current_schema()::regnamespace").fetchone()
    assert row, "нет индекса link_active"
    symmetric = {c.code for c in packs.load_pack(packs.CORE_PACK).concepts if c.scheme == "rel" and c.symmetric}
    whens = row[0].split("ELSE")[:-1]
    assert len(whens) == 2, row[0]
    assert [set(re.findall(LITERAL, part)) for part in whens] == [symmetric, symmetric]


def test_trigger_functions_use_amemo_names(pg):
    """Триггерные функции — amemo_*: старых имён atomdb_* в базе не остаётся."""
    db.migrate(pg)
    names = {r[0] for r in pg.execute(
        "SELECT proname FROM pg_proc WHERE pronamespace = current_schema()::regnamespace")}
    assert {n for n in names if n.startswith("atomdb_")} == set()
    assert {"amemo_forbid_change", "amemo_revision_review", "amemo_link_retire", "amemo_source_check"} <= names
