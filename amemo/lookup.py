"""Чтение схемы v1: запись с текущей ревизией или «как было на момент», история, редакции на дату, связи;
список записей и подписи для экранов; объекты источников, их статус и источники ревизии.

Запись отдаётся словарём в формате model_v1.Atom: тело ревизии + технические поля. Запись одна — атом; бывший
объект — атом вида семьи object (спецификация objects-as-atoms). Запись можно назвать UUID или ссылкой atm:/ent:
с UUID или ключом (records.resolve; ent: — постоянный псевдоним atm:). Устаревший target «entity» принимается и
читается как atom, в списке — как атомы видов семьи object.
«На момент» (at) — время транзакции: что база знала тогда, включая решения проверки, принятые до этого момента.
at — только время с часовым поясом: время без пояса база прочла бы в поясе сеанса и ошиблась бы на часы.

Для экранов: list_records — страница сводок записей (папка, вид, статус, тег, about — запись или объект-файл),
summary — сводка одной записи, labels — подписи ссылок одним запросом; get отдаёт и папку записи (folder).
Объекты: get_object — объект с версиями, object_status — последняя отметка, object_view — карточка (status,
cited_by, pages, sheets), object_by_path — объект по пути, object_search — поиск по имени и пути с курсором;
revision_sources и revisions_sources — источники ревизий.
"""
from __future__ import annotations

import base64
import posixpath
import unicodedata
import uuid
from collections.abc import Iterable
from datetime import date, datetime

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from . import authorship, folders, lang as lang_, search, visibility
from .catalyst import credits
from .legacy_entities import QUOTE_JOIN, QUOTE_STATE
from .objects import object_uuid
from .records import PREFIX, RecordError, RecordNotFound, Target, as_target, as_uuid, in_use_sql, parse_ref, resolve

from .vocab import OBJECT_CODES_FOR_RECORD

# порядок ревизий «на момент»: 0 — действующая (none или принятая к этому моменту), 1 — ещё ждёт решения
_AS_OF_ORDER = """CASE WHEN r.review_state = 'none'
                       OR (r.review_state = 'accepted' AND r.reviewed_at <= %(at)s) THEN 0 ELSE 1 END"""


def _record(row: dict, target: Target) -> dict:
    payload = row["payload"]
    if "kind" not in payload and row.get("kind"):       # текущая ревизия бывшего объекта ещё amem.entity/1
        payload = {**payload, "kind": row["kind"]}
    return {
        **payload,
        "id": str(row["record_id"]),
        "schema_version": row["schema_version"],
        "revision": row["n"],
        "content_hash": row["content_hash"],
        "status": row["status"],
        "review_state": row["review_state"],
        "folder": row["folder"],
        "created_at": row["created_at"].isoformat(),
        "recorded_at": row["recorded_at"].isoformat(),
        "changeset": str(row["changeset_id"]),
        "agent": row["agent"],
        **({"activity": str(row["activity"])} if row["activity"] else {}),
    }


def _uuid(value: uuid.UUID | str) -> str:
    return str(as_uuid(value))


def _record_id(conn: psycopg.Connection, target: Target, value) -> str | None:
    """UUID записи для get и history: UUID, его строка или ссылка atm:/ent: с UUID или ключом.

    По ключу записи нет — None, как у UUID, которого нет."""
    if not (isinstance(value, str) and ":" in value):
        return _uuid(value)
    _, record_id, _ = parse_ref(value)
    if record_id is not None:
        return str(record_id)
    try:
        return str(resolve(conn, value)[1])
    except RecordNotFound:
        return None


def _moment(at: datetime | None) -> datetime | None:
    if at is not None and (not isinstance(at, datetime) or at.tzinfo is None):
        raise RecordError(f"at {at!r}: a time with a time zone is required (a datetime with tzinfo)")
    return at


def get(conn: psycopg.Connection, target: Target, record_id: uuid.UUID | str, *,
        at: datetime | None = None) -> dict | None:
    """Запись с текущей ревизией; at — как база видела её в этот момент (статус и решение проверки — тоже).

    record_id — UUID или ссылка atm:/ent: с UUID или ключом; записи нет — None. target — atom (entity — устаревшее
    имя той же записи)."""
    target = as_target(target)
    at = _moment(at)
    record_id = _record_id(conn, target, record_id)
    if record_id is None:
        return None
    t = target
    if at is None:
        source, where, order = f"{t}_current", "", ""
        review, status = "r.review_state", "rec.status"
    else:
        source = f"{t}_revision"
        where = "AND r.recorded_at <= %(at)s AND NOT (r.review_state = 'declined' AND r.reviewed_at <= %(at)s)"
        order = f"ORDER BY {_AS_OF_ORDER}, r.n DESC"
        # решение, принятое после этого момента, тогда ещё не было принято
        review = ("CASE WHEN r.review_state IN ('accepted', 'declined') AND r.reviewed_at > %(at)s "
                  "THEN 'pending' ELSE r.review_state END")
        status = (f"(SELECT s.status FROM status_log s WHERE s.record_id = r.{t}_id "
                  "AND s.changed_at <= %(at)s ORDER BY s.changed_at DESC, s.id DESC LIMIT 1)")
    sql = (f"SELECT r.{t}_id AS record_id, r.schema_version, r.n, r.content_hash, r.payload, "
           f"{review} AS review_state, r.recorded_at, r.changeset_id, {status} AS status, rec.folder, rec.created_at, "
           f"rec.kind, "
           f"cs.agent, cs.activity FROM {source} r JOIN {t} rec ON rec.id = r.{t}_id "
           f"JOIN changeset cs ON cs.id = r.changeset_id WHERE r.{t}_id = %(id)s {where} AND {visibility.sql('rec')} AND {visibility.revision_sql('r')} {order} LIMIT 1")
    with conn.cursor(row_factory=dict_row) as cur:
        row = cur.execute(sql, {"id": record_id, "at": at}).fetchone()
    if row is None or row["status"] is None:
        return None
    return visibility.clean(conn, _record(row, target))


def history(conn: psycopg.Connection, target: Target, record_id: uuid.UUID | str) -> list[dict]:
    """Все ревизии записи по порядку: id, n, schema_version, content_hash, payload (каноническое тело),
    review_state, recorded_at, changeset_id, agent — подборка с историей берёт их отсюда как есть.

    record_id — как у get; записи нет — пустой список."""
    target = as_target(target)
    record_id = _record_id(conn, target, record_id)
    if record_id is None:
        return []
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(f"SELECT r.id, r.n, r.schema_version, r.content_hash, r.payload, r.review_state, "
                           f"r.recorded_at, r.changeset_id, cs.agent FROM {target}_revision r "
                           f"JOIN changeset cs ON cs.id = r.changeset_id WHERE r.{target}_id = %s "
                           f"AND {visibility.record_sql(f'r.{target}_id')} AND {visibility.revision_sql('r')} ORDER BY r.n",
                           (record_id,)).fetchall()
    return visibility.clean(conn, rows)


def by_key(conn: psycopg.Connection, target: Target, key: str, crystal=None) -> str | None:
    """Ключ → каноническая ссылка atm:<UUID> или None. Ключ уникален внутри кристалла (0036): сначала crystal,
    затем основной кристалл, затем наименьший id — как records.resolve."""
    target = as_target(target)
    from .records import _team_last
    row = conn.execute(f"SELECT id FROM {target} WHERE key = %s AND {visibility.sql(target)} ORDER BY crystal = %s IS TRUE DESC, "
                       f"crystal = amemo_main_crystal() IS TRUE DESC, {_team_last(conn)}, id LIMIT 1",
                       (key, crystal)).fetchone()
    return f"{PREFIX[target]}:{row[0]}" if row else None


LIST_LIMIT = 200            # записей на страницу списка, не больше; дальше — по курсору


def _shown(t: Target, r: str = "r") -> str:
    """Условие «ревизия r — та, по которой запись показывается в списке и в подписях»: у её записи нет ревизии
    лучше. Лучше — не отклонённая, затем не ждущая проверки, затем с большим n: это текущая ревизия ({t}_current —
    последняя none или accepted, иначе последняя pending), а у записи без текущей (её единственная ревизия
    отклонена) — последняя. Без этого такая запись выпала бы из списка, хотя дерево папок (folders.tree) её считает.

    Условие на одну ревизию, а не подзапрос на запись: страница идёт по индексу {t}_revision_recorded
    (миграция 0009) и проверяет только ревизии, дошедшие до неё; для подсчёта соединение выбирает PostgreSQL."""
    y = f"{r}_y"
    return (f"{visibility.revision_sql(r)} AND NOT EXISTS (SELECT 1 FROM {t}_revision {y} WHERE {y}.{t}_id = {r}.{t}_id "
            f"AND ({y}.review_state <> 'declined', {y}.review_state <> 'pending', {y}.n) > "
            f"({r}.review_state <> 'declined', {r}.review_state <> 'pending', {r}.n))")


def _codes(values, name: str) -> list[str] | None:
    """Набор кодов фильтра; пустой — без фильтра, как None (так приходит параметр запроса, которого нет)."""
    if values is None:
        return None
    if isinstance(values, str) or not isinstance(values, Iterable):
        raise RecordError(f"{name}: a set of codes is required, not {type(values).__name__}")
    items = list(values)
    if not all(isinstance(v, str) for v in items):
        raise RecordError(f"{name}: codes are strings")
    return list(dict.fromkeys(items)) or None


def _lang(value) -> str | None:
    """Язык подписи: ru, en или None (порядок по умолчанию); иное — RecordError."""
    try:
        return lang_.check(value)
    except lang_.LangError as e:
        raise RecordError(str(e)) from None


def _cursor(recorded_at: datetime, record_id: uuid.UUID) -> str:
    raw = f"{recorded_at.isoformat()}|{record_id}".encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _after(cursor) -> tuple[datetime, uuid.UUID] | None:
    """Курсор next_cursor → (recorded_at, id) последней записи прошлой страницы; None или «» — с начала."""
    if cursor is None or cursor == "":
        return None
    try:
        if not isinstance(cursor, str):
            raise ValueError("not a string")
        text = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        moment, _, record_id = text.partition("|")
        at = datetime.fromisoformat(moment)
        if at.tzinfo is None:
            raise ValueError("a time without a zone")
        return at, uuid.UUID(record_id)
    except ValueError as e:            # и binascii.Error, и UnicodeDecodeError — подклассы ValueError
        raise RecordError(f"cursor {cursor!r}: not a cursor of a record list — next_cursor of the previous page is "
                          "required") from e


def _row_filters(rec: str, path: str | None, kinds, statuses, nested: bool, objects_only: bool,
                 cards: bool = False) -> list[str]:
    """Папка, вид и статус на строку записи rec; cards — и карточки документов, когда вид не назван."""
    where = []
    if path == folders.NO_FOLDER:
        where.append(f"{rec}.folder IS NULL")
    elif path and nested:
        where.append(f"({rec}.folder = %(folder)s OR starts_with({rec}.folder, %(folder)s || '/'))")
    elif path:
        where.append(f"{rec}.folder = %(folder)s")
    if kinds:
        where.append(f"{rec}.kind = ANY(%(kinds)s::text[])")
    if not cards and (not kinds or "document" not in kinds):
        # карточка документа — не строка библиотеки (литература 5.7): она живёт в «Документах»; по виду document — да
        where.append(f"({rec}.kind <> 'document' OR NOT EXISTS (SELECT 1 FROM atom_current kc "
                     f"WHERE kc.atom_id = {rec}.id AND kc.payload ? 'bib'))")
    if objects_only:
        where.append(f"{rec}.kind IN {OBJECT_CODES_FOR_RECORD}")
    if statuses:
        where.append(f"{rec}.status = ANY(%(statuses)s::text[])")
    return where


def project_sql(r: str = "r") -> str:
    """Условие «ревизия r — записи проекта»: сам проект и то, что входит в него по part_of, записи с ним в scope.project
    и записи о нём или о его частях. Одно на список записей и на отбор подборки (amemo/bundle.py); параметры —
    project_params. Каждая часть идёт по своему индексу, тела остальных записей не читаются."""
    return (f"{r}.id IN (SELECT pr.id FROM atom_revision pr WHERE pr.atom_id = ANY(%(project_tree)s::uuid[]) "
            "UNION ALL SELECT pr.id FROM atom_revision pr "
            "WHERE pr.payload->'scope'->>'project' = ANY(%(project_refs)s::text[]) "
            "UNION ALL SELECT pa.revision_id FROM atom_about pa WHERE pa.about_id = ANY(%(project_tree)s::uuid[]))")


def project_params(conn: psycopg.Connection, projects: Iterable[uuid.UUID]) -> dict:
    """Параметры project_sql для записей проектов (подходит любой из них); проект в облачном кристалле — тот же
    проект: его записи там тоже (versions.view.versions_of)."""
    from .versions import view as versions_view
    roots = set(projects)
    roots |= set(versions_view.versions_of(conn, roots))
    tree = conn.execute(
        "WITH RECURSIVE down(id) AS (SELECT unnest(%s::uuid[]) UNION SELECT l.src_atom FROM link l JOIN down d "
        "ON l.dst_atom = d.id WHERE l.rel = 'part_of' AND l.retired_at IS NULL "
        f"AND {visibility.edge_sql('l.src_atom', 'l.dst_atom')}) SELECT id FROM down", (list(roots),)).fetchall()
    return {"project_tree": [row[0] for row in tree],
            "project_refs": [f"{prefix}:{root}" for root in roots for prefix in ("atm", "ent")]}


def _roots_sql(roots: str) -> str:
    """Пары (выбранная запись, её версия): сама запись и все видимые версии, даже в списке одного кристалла."""
    from .versions import view as versions_view
    sql = ("SELECT id AS root, id FROM chosen UNION ALL SELECT c.id, other.id FROM chosen c CROSS JOIN LATERAL "
           f"{versions_view.same_record_sql('c.id')} other "
           f"WHERE {versions_view.HAS_VERSIONS_SQL}")
    return f"chosen AS ({roots}), roots AS ({sql})"


def _projects_sql(roots: str) -> str:
    """Как project_sql у подборки, с номером проекта у каждой ревизии для группировки."""
    return (f"WITH RECURSIVE {_roots_sql(roots)}, tree(root, id) AS ("
            "SELECT root, id FROM roots UNION SELECT t.root, l.src_atom FROM tree t JOIN link l ON l.dst_atom = t.id "
            f"WHERE l.rel = 'part_of' AND l.retired_at IS NULL AND {visibility.edge_sql('l.src_atom', 'l.dst_atom')}) "
            "SELECT t.root, pr.id AS revision FROM tree t JOIN atom_revision pr ON pr.atom_id = t.id "
            "UNION ALL SELECT t.root, ab.revision_id FROM tree t JOIN atom_about ab ON ab.about_id = t.id "
            "UNION ALL SELECT p.root, pr.id FROM roots p CROSS JOIN (VALUES ('atm:'), ('ent:')) prefix(code) "
            "JOIN atom_revision pr ON pr.payload->'scope'->>'project' = prefix.code || p.id::text")


def _subjects_sql(roots: str) -> str:
    """О записи — и о записях, объединённых с ней. Номер темы сохраняется для группировки."""
    return (f"WITH {_roots_sql(roots)}, topics AS (SELECT root, id FROM roots "
            "UNION ALL SELECT c.root, m.src_atom FROM roots c JOIN link m ON m.dst_atom = c.id "
            f"WHERE m.rel = 'merged_into' AND m.retired_at IS NULL AND {visibility.record_sql('m.src_atom')}) "
            "SELECT t.root, ab.revision_id AS revision FROM topics t JOIN atom_about ab ON ab.about_id = t.id")


def _revision_filters(r: str, params: dict, lang: str | None) -> list[str]:
    """Условия на показанную ревизию, одинаковые для строки списка и её версии в другом кристалле."""
    where = []
    if params["tag"] is not None:
        where.append(f"{r}.payload->'tags' @> %(tag)s")
    for key in ("about", "subjects"):
        if params[key] is not None:
            topics = _subjects_sql(f"SELECT unnest(%({key})s::uuid[]) AS id")
            where.append(f"{r}.id IN (SELECT revision FROM ({topics}) mentions)")
    if params["object"]:
        where.append(f"EXISTS (SELECT 1 FROM source so WHERE so.atom_revision_id = {r}.id "
                     "AND so.object_id = %(object)s)")
    if params.get("projects") is not None:
        projects = _projects_sql("SELECT unnest(%(projects)s::uuid[]) AS id")
        where.append(f"{r}.id IN (SELECT revision FROM ({projects}) members)")
    if params["since"]:
        where.append(f"{r}.recorded_at >= %(since)s::timestamptz")
    if params["until"]:
        where.append(f"{r}.recorded_at < %(until)s::timestamptz")
    if params["words"]:
        label = lang_.sql(f"{r}.payload->'label'", lang)
        where.append(f"strpos({lang_.unicode_lower(label)}, {lang_.unicode_lower('%(words)s')}) > 0")
    return where


_IN_CRYSTALS = "vpo.crystal = ANY(%(crystal)s::uuid[])"


def _list_conditions(conn, params: dict, *, nested: bool, objects_only: bool, author, owner, lang,
                     cards: bool = False, fold: bool = True) -> tuple[list[str], list[str]]:
    """Условия списка, его размера и чисел в меню. Если фильтр не требует ревизии, размер считаем по atom."""
    from .versions import view as versions_view

    def row(alias: str) -> list[str]:
        conditions = _row_filters(alias, params["folder"], params["kinds"], params["statuses"], nested,
                                  objects_only, cards)
        authorship.scope_condition(conn, "atom", f"{alias}.id", author, owner, conditions, params)
        if params["writers"]:
            writer = credits.writer_sql(f"{alias}.id")
            conditions.append(f"(SELECT {authorship.named_writer_sql('writers')} "
                              f"FROM (SELECT coalesce({writer}, 'unknown') AS writer OFFSET 0) w)")
        if params["ids"] is not None:
            conditions.append(f"{alias}.id = ANY(%(ids)s::uuid[])")
        return conditions

    where = [visibility.sql("rec"), *row("rec")]
    if params["crystal"]:
        where.append("rec.crystal = ANY(%(crystal)s::uuid[])")
    if fold and len(params["crystal"] or []) != 1:
        # Облачная строка уступает своей, только если та проходит те же фильтры.
        own = row("vpo")
        if params["crystal"]:
            own.append(_IN_CRYSTALS)
        revision = _revision_filters("vpr", params, lang)
        if revision:
            own.append(f"EXISTS (SELECT 1 FROM atom_revision vpr WHERE vpr.atom_id = vpo.id "
                       f"AND {_shown('atom', 'vpr')} AND {' AND '.join(revision)})")
        where.append(versions_view.folded_sql("rec", " AND ".join(own) or "TRUE"))
    return where, _revision_filters("r", params, lang)


# человек пакета cs (amemo.identity) — {uid, name} или NULL: человек показанной ревизии в сводке
_PERSON = "(SELECT jsonb_build_object('uid', pp.uid, 'name', pp.name) FROM person pp WHERE pp.uid = cs.person)"
# кристалл записи rec (amemo.crystals) — {id, name}
_CRYSTAL = "(SELECT jsonb_build_object('id', cc.id, 'name', cc.name) FROM crystal cc WHERE cc.id = rec.crystal)"


# первая величина тела показанной ревизии r; _value берёт из неё то, чем пишут само значение
_VALUE = "r.payload #> '{content,values,0}'"
_VALUE_PIECES = ("value_text", "amount", "lower_bound", "upper_bound", "unit")


def _value(value) -> dict:
    """{"value": …} — первая величина записи частями, как их читает formatValue страницы; «нет» и «не относится»
    (value_state) — без поля: значения у них нет."""
    pieces = {key: value[key] for key in _VALUE_PIECES if value.get(key) is not None} if isinstance(value, dict) else {}
    return {"value": pieces} if pieces.keys() - {"unit"} else {}


def first_value(payload: dict) -> dict:
    """_value тела, прочитанного целиком."""
    values = (payload.get("content") or {}).get("values")
    return _value(values[0]) if isinstance(values, list) and values else {}


def _list_page(t: Target, where: list[str], after, lang: str | None = None) -> str:
    """Страница записей вида t: показанные ревизии под фильтром, по индексу (recorded_at, id записи) с конца;
    подпись — на языке lang с заменой (amemo.lang.sql)."""
    kind = "kind"
    lists = "coalesce(r.payload->'about', '[]') AS about, coalesce(r.payload->'tags', '[]') AS tags"
    if after:
        where = [*where, f"(r.recorded_at, r.{t}_id) < (%(after_at)s::timestamptz, %(after_id)s::uuid)"]
    label = lang_.sql("r.payload->'label'", lang)
    return (f"(SELECT '{t}' AS target, r.{t}_id AS id, rec.{kind} AS kind_or_class, rec.status, rec.folder, "
            f"{label} AS label, {lists}, {_VALUE} AS value, r.recorded_at, cs.agent, {_PERSON} AS person, "
            f"{_CRYSTAL} AS crystal, rec.status = 'superseded' AND EXISTS (SELECT 1 FROM link m "
            f"WHERE m.src_atom = rec.id AND m.rel = 'merged_into' AND m.retired_at IS NULL "
            f"AND {visibility.record_sql('m.dst_atom')}) AS merged "
            f"FROM {t}_revision r JOIN {t} rec ON rec.id = r.{t}_id JOIN changeset cs ON cs.id = r.changeset_id "
            f"WHERE {' AND '.join([_shown(t), *where])} "
            f"ORDER BY r.recorded_at DESC, r.{t}_id DESC LIMIT %(take)s)")


def _list_from(where: list[str], revision: list[str], *, need_revision: bool = False) -> str:
    if revision or need_revision or visibility.current() is not None:
        return ("FROM atom_revision r JOIN atom rec ON rec.id = r.atom_id "
                f"WHERE {' AND '.join([_shown('atom'), *where, *revision])}")
    return f"FROM atom rec WHERE {' AND '.join(where)}"


COUNT_FIELDS = {"kind": "kinds", "tag": "tag", "author": "writers", "crystal": "crystal",
                "status": "statuses", "project": "projects", "subject": "subjects"}


def _count_field(conn, field: str, params: dict, scope: dict) -> dict:
    """Одно поле — один запрос. Версии складываются внутри значения: тег одной только облачной версии тоже виден."""
    from .versions import view as versions_view

    statuses = params["statuses"]
    if field != "tag":  # Теги нужны все сразу: у следующего тега число уже с выбранными.
        params[COUNT_FIELDS[field]] = params["count_kinds"] if field == "kind" else None
    if field == "status":
        # Убранные видны лишь по явно названным статусам; обычные статусы не сужают своё меню.
        params["statuses"] = list(dict.fromkeys([*search._DEFAULT_STATUSES, *(statuses or [])]))
    elif not statuses:
        params["statuses"] = list(search._DEFAULT_STATUSES)
    where, revision = _list_conditions(conn, params, **scope, cards=field == "kind", fold=False)
    source = _list_from(where, revision, need_revision=field in ("author", "tag", "project", "subject"))
    record = "rec.id"
    if len(params["crystal"] or []) != 1 and field != "crystal":
        passes = _IN_CRYSTALS if params["crystal"] else "TRUE"
        record = versions_view.shown_as_sql("rec", passes)
    if field == "author":
        writers = credits.shown_writers_sql(
            f"SELECT {record} AS record, r.id, r.atom_id, r.n, r.changeset_id, r.review_state {source}")
        values = (f"SELECT w.record, coalesce({authorship.PROGRAM_SQL}, w.writer, 'unknown') AS id, "
                  f"CASE WHEN left(w.writer, 7) = 'person:' THEN w.name END AS name FROM ({writers}) w")
    elif field == "tag":
        values = (f"SELECT {record} AS record, jsonb_array_elements_text(r.payload->'tags') AS id, "
                  f"NULL::text AS name {source}")
    elif field in ("project", "subject"):
        label = lang_.sql("label_row.payload->'label'", scope["lang"])

        def eligible(alias: str) -> str:
            if field == "project":
                return f"{in_use_sql(alias)} AND {alias}.kind = 'project'"
            # Упоминания убранной записи остаются у неё, а объединённой — у той, которая осталась.
            return (f"NOT EXISTS (SELECT 1 FROM link m WHERE m.src_atom = {alias}.id AND m.rel = 'merged_into' "
                    f"AND m.retired_at IS NULL AND {visibility.record_sql('m.dst_atom')})")

        # Кристалл ограничивает список, но не выбор имени и ссылки для общей темы.
        roots = (f"SELECT a.id FROM atom a WHERE {visibility.sql('a')} AND {eligible('a')} "
                 f"AND {versions_view.folded_sql('a', eligible('vpo'))}")
        members = _projects_sql(roots) if field == "project" else _subjects_sql(roots)
        values = (f"SELECT f.record, 'atm:' || m.root::text AS id, {label} AS name "
                  f"FROM (SELECT {record} AS record, r.id AS revision {source}) f "
                  f"JOIN ({members}) m ON m.revision = f.revision "
                  f"JOIN atom_revision label_row ON label_row.atom_id = m.root AND {_shown('atom', 'label_row')}")
    elif field == "crystal":
        values = (f"SELECT f.record, c.id::text AS id, c.name FROM (SELECT rec.id AS record, rec.crystal {source}) f "
                  "JOIN crystal c ON c.id = f.crystal")
    else:
        values = f"SELECT {record} AS record, rec.{field} AS id, NULL::text AS name {source}"
    having = ""
    if params["count_query"]:
        name = lang_.unicode_lower("coalesce(nullif(max(name), ''), id)")
        having = f"HAVING strpos({name}, {lang_.unicode_lower('%(count_query)s')}) > 0"
    rows = conn.execute(f"SELECT id, max(name), count(DISTINCT record) AS n FROM ({values}) grouped "
                        f"WHERE id IS NOT NULL AND id <> '' GROUP BY id {having} ORDER BY n DESC, id LIMIT %(top)s",
                        {**params, "top": LIST_LIMIT + 1}, prepare=False).fetchall()
    return {"items": [{"id": key, **({"name": name} if name else {}), "n": n}
                      for key, name, n in rows[:LIST_LIMIT]], "more": len(rows) > LIST_LIMIT}


KIND_WORDS = 3                      # слов после счёта в закрытой строке упоминаний


def _about_kinds(conn, about_id: uuid.UUID, where: list[str], params: dict) -> list[dict]:
    """The closed lines of mentions on the page of a record, in one query: for each kind how many records under the
    filter are about it, and up to KIND_WORDS tags most of them share (each on two records at least, without the tags
    of the record itself). A record that a link ties to it already stands in the line of that link (links) and is
    not counted here, in none of its versions.

    The plan: the revisions that name the record come from the index of atom_about (about_id), a few for each
    mention; each is looked up by its id with its record; nothing else of the crystal is read."""
    from .versions import view as versions_view
    own = f"atm:{about_id}"
    linked = {uuid.UUID((one["dst"] if one["src"] == own else one["src"])[4:]) for one in links(conn, about_id)}
    linked |= set(versions_view.versions_of(conn, linked))
    tags = conn.execute(f"SELECT r.payload->'tags' FROM atom_revision r WHERE r.atom_id = %s AND {_shown('atom')}",
                        (about_id,)).fetchone()
    params = {**params, "linked": list(linked), "word_limit": KIND_WORDS, "own_tags": (tags and tags[0]) or []}
    rows = conn.execute(
        "WITH found AS (SELECT rec.id, rec.kind, r.payload->'tags' AS tags FROM atom_revision r "
        f"JOIN atom rec ON rec.id = r.atom_id WHERE {' AND '.join([_shown('atom'), *where])} "
        "AND rec.id <> ALL(%(linked)s::uuid[])), "
        "said AS (SELECT f.kind, x.tag, count(DISTINCT f.id) AS n FROM found f CROSS JOIN LATERAL "
        "jsonb_array_elements_text(coalesce(f.tags, '[]')) x(tag) WHERE x.tag <> ALL(%(own_tags)s::text[]) "
        "GROUP BY f.kind, x.tag HAVING count(DISTINCT f.id) > 1) "
        "SELECT f.kind, count(*), ARRAY(SELECT s.tag FROM said s WHERE s.kind = f.kind ORDER BY s.n DESC, s.tag "
        "LIMIT %(word_limit)s) FROM found f GROUP BY f.kind ORDER BY count(*) DESC, f.kind", params, prepare=False)
    return [{"kind": kind, "count": count, "tags": words} for kind, count, words in rows]


def _object_ref(about: str) -> uuid.UUID | None:
    """obj:<UUID> или голый UUID → UUID объекта-файла; иначе None (это ссылка на запись или неверная строка)."""
    if not isinstance(about, str):
        raise RecordError(f"about {about!r}: a string is required")
    try:
        return uuid.UUID(about[4:] if about.startswith("obj:") else about)
    except ValueError:
        if about.startswith("obj:"):
            raise RecordError(f"about {about!r}: the UUID of an object is required after obj:") from None
        return None


def list_records(conn: psycopg.Connection, *, folder: str | None = None, kinds: Iterable[str] | None = None,
                 statuses: Iterable[str] | None = None, tag: str | Iterable[str] | None = None,
                 about: str | None = None, nested: bool = True, target: Target | None = None,
                 limit: int = 50, cursor: str | None = None, lang: str | None = None, author: str | None = None,
                 owner: str | None = None, crystal: uuid.UUID | list[uuid.UUID] | None = None,
                 with_credit: bool = False, ids: Iterable[uuid.UUID] | None = None,
                 projects: Iterable[str] | None = None, count_by: list[str] | None = None,
                 count_kinds: list[str] | None = None, count_query: str | None = None,
                 with_kinds: bool = False, subjects: Iterable[str] | None = None, writers: Iterable[str] | None = None,
                 since: datetime | None = None, until: datetime | None = None, words: str | None = None) -> dict:
    """ids — only these records (the rows of a summary of versions, api._version_list); the other filters add up.

    Сводки записей для списка (панель папок, «Все записи»): новые сверху, страницами по курсору.

    author — one or several authors relative to owner (amemo.authorship): writer of the current text, in the query
    itself, so the page and total count only the records of that scope. writers narrows that scope to named writers
    or unknown. crystal — один или несколько кристаллов, None — все. subjects — любая из прямых тем (как about).
    since включительно, until не включительно — по времени показанной ревизии. words — часть подписи.

    Фильтры складываются (И):
    - folder — папка вместе с вложенными (nested=False — только сама папка: дерево в боковой панели);
      «-» — записи без папки; None или «» — все;
    - target — устаревший фильтр (до 0.3.0): atom — все записи, entity — атомы видов семьи object;
    - kinds — коды вида атома (kind_or_class);
    - statuses — статусы; по умолчанию все, и убранные записи тоже: дерево папок считает только записи в обороте
      (records.in_use_sql), и список, который с ним сверяют, спрашивают со статусами таких записей;
    - tag — тег атома или несколько тегов (у записи должны быть все); about — запись (atm:/ent: с UUID или ключом),
      о которой текущая ревизия атома, либо объект-файл (obj:<UUID> или голый UUID объекта): записи, у чьей текущей
      ревизии есть источник на него. Неизвестные запись или объект — пустой список, не RecordNotFound;
    - projects — записи проектов (atm:/ent: с UUID или ключом), любого из них: project_sql, как у отбора подборки.
    Пустой набор kinds, statuses или projects — без фильтра, как None.

    Порядок — recorded_at показанной ревизии по убыванию, затем id; cursor — next_cursor прошлой страницы
    (непрозрачная строка). Пока записи не меняются, страницы идут без пропусков и повторов. Курсор держится за
    recorded_at показанной ревизии, поэтому запись, у которой она сменилась, при листании переезжает: новая
    ревизия поднимает запись наверх — ещё не пролистанная, она пропадёт из оставшихся страниц, — а отклонение
    ревизии, ждущей проверки, может вернуть запись к прежней, более старой ревизии, и тогда она повторится.

    Ответ: items, next_cursor (None — страница последняя), total — сколько записей под фильтром; kinds — с
    with_kinds на первой странице записей о записи, когда вид не назван (_about_kinds). Всё читается в одной
    транзакции REPEATABLE READ — из одного снимка базы.
    Сводка: ref, target, label (на языке lang, иначе из другого слота — amemo.lang.order), kind_or_class, status,
    folder, about (ссылки тела как есть: atm:, у старых ревизий — ent:), tags, value (первая величина, если есть),
    recorded_at, agent, person, crystal ({id, name} — кристалл записи)."""
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LIST_LIMIT:
        raise RecordError(f"limit {limit!r}: an integer from 1 to {LIST_LIMIT} is required")
    if not isinstance(nested, bool):
        raise RecordError(f"nested {nested!r}: true or false is required")
    objects_only = target == "entity"
    if target is not None:
        as_target(target)
    kinds = _codes(kinds, "kinds")
    statuses = _codes(statuses, "statuses")
    projects = _codes(projects, "projects")
    subjects = _codes(subjects, "subjects")
    writers = _codes(writers, "writers")
    lang = _lang(lang)
    unknown = set(statuses or ()) - set(search._STATUSES)
    if unknown:
        raise RecordError(f"statuses: unknown statuses {', '.join(sorted(unknown))}")
    tags = [tag] if isinstance(tag, str) or tag is None else list(tag) if isinstance(tag, (list, tuple, set)) else [tag]
    if not all(t is None or isinstance(t, str) for t in tags):
        raise RecordError(f"tag {tag!r}: a string or a list of strings is required")
    # теги в теле ревизии — в NFC (canon); пустые — без фильтра
    tags = sorted({unicodedata.normalize("NFC", t) for t in tags if t})
    after = _after(cursor)
    path = folder if folder in (None, "", folders.NO_FOLDER) else folders.check(folder)
    params = {"folder": path, "kinds": kinds, "statuses": statuses, "tag": Jsonb(tags) if tags else None,
              "take": limit + 1, "after_at": after[0] if after else None, "after_id": after[1] if after else None,
              "crystal": list(dict.fromkeys(crystal)) if isinstance(crystal, list) else [crystal] if crystal else None,
              "count_kinds": count_kinds, "count_query": count_query,
              "writers": writers, "since": _moment(since), "until": _moment(until), "words": words,
              "ids": [str(i) for i in ids] if ids is not None else None}

    # своя транзакция — REPEATABLE READ: страница и total из одного снимка; внутри чужой — её снимок
    own = conn.info.transaction_status == psycopg.pq.TransactionStatus.IDLE
    with conn.transaction():
        if own:
            conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")

        def resolved(refs):
            if not refs:
                return None
            found = []
            for ref in refs:
                try:
                    found.append(resolve(conn, ref)[1])
                except RecordNotFound:
                    continue
            return found

        params["object"] = _object_ref(about) if about else None
        params["about"] = resolved([about]) if about and not params["object"] else None
        params["subjects"] = resolved(subjects)
        params["projects"] = resolved(projects)
        scope = dict(nested=nested, objects_only=objects_only, author=author, owner=owner, lang=lang)
        if count_by:
            result = {field: _count_field(conn, field, params.copy(), scope) for field in count_by}
            return visibility.clean(conn, result)
        where, revision = _list_conditions(conn, params, **scope)
        # prepare=False: план под значения фильтров. Редкому тегу нужен другой путь, чем частому.
        with conn.cursor(row_factory=dict_row) as cur:
            sql = _list_page("atom", [*where, *revision], after, lang)
            rows = cur.execute(sql, params, prepare=False).fetchall()
        total = conn.execute("SELECT count(*) " + _list_from(where, revision), params, prepare=False).fetchone()[0]
        by_kind = {}
        if with_kinds and params["about"] and not subjects and not kinds and target is None and after is None:
            # карточки документов о ней — тоже строка страницы («Документы»), хотя сам список их не показывает
            where, revision = _list_conditions(conn, params, cards=True, **scope)
            by_kind = {"kinds": _about_kinds(conn, params["about"][0], [*where, *revision], params)}
        page = rows[:limit]
        items = [_summary(r) for r in page]
        if with_credit:
            signatures = credits.current(conn, [item["ref"] for item in items])
            for item in items:
                item["credit"] = signatures[item["ref"]]
    more = len(rows) > limit
    return {"items": visibility.clean(conn, items),
            "next_cursor": _cursor(page[-1]["recorded_at"], page[-1]["id"]) if more else None, "total": total,
            **by_kind}


def _summary(r: dict) -> dict:
    return {"ref": f"{PREFIX[r['target']]}:{r['id']}", "target": r["target"], "label": r["label"],
            "kind_or_class": r["kind_or_class"], "status": r["status"], "folder": r["folder"], "about": r["about"],
            "tags": r["tags"], **_value(r["value"]), "recorded_at": r["recorded_at"].isoformat(), "agent": r["agent"],
            "person": r["person"], "crystal": r["crystal"], **({"merged": True} if r["merged"] else {})}


def summary(conn: psycopg.Connection, ref: str, *, lang: str | None = None) -> dict:
    """Сводка одной записи — как строка list_records (по показанной ревизии): ответ службы после переноса записи
    в папку и других действий над одной записью. ref — atm:/ent: с UUID или ключом; нет записи — RecordNotFound."""
    lang = _lang(lang)
    target, record_id = resolve(conn, ref)
    with conn.cursor(row_factory=dict_row) as cur:
        row = cur.execute(_list_page(target, [f"r.{target}_id = %(id)s"], None, lang),
                          {"id": record_id, "take": 1}).fetchone()
    if row is None:                      # запись без ревизий не бывает (records.commit) — разве что удалена сейчас
        raise RecordNotFound(f"{ref}: no such record")
    return visibility.clean(conn, _summary(row))


def labels(conn: psycopg.Connection, refs: Iterable[str], *, lang: str | None = None,
           more: bool = False) -> dict[str, dict]:
    """Подписи записей одним запросом: {ref: {label, kind, status}} — подпись показанной ревизии
    на языке lang с заменой (как в list_records), вид атома, статус; more — и tags, и value, как в сводке.

    Ссылки — atm:/ent: с UUID или ключом; ключ ответа — ссылка как в запросе. Неизвестной или неверной ссылки
    в ответе нет: подписи нужны экрану, и одна битая ссылка не должна ронять весь ответ."""
    if isinstance(refs, str) or not isinstance(refs, Iterable):
        raise RecordError(f"refs: a set of references is required, not {type(refs).__name__}")
    label = lang_.sql("r.payload->'label'", _lang(lang))
    by_id: dict[tuple[str, uuid.UUID], list[str]] = {}       # (вид, id) → ссылки запроса
    by_key: dict[tuple[str, str], list[str]] = {}            # (вид, ключ) → ссылки запроса
    for ref in refs:
        try:
            target, record_id, key = parse_ref(ref)
        except RecordError:
            continue
        found = by_id.setdefault((target, record_id), []) if record_id else by_key.setdefault((target, key), [])
        if ref not in found:
            found.append(ref)
    if not by_id and not by_key:
        return {}
    params = {"atom_ids": [record_id for _, record_id in by_id], "atom_keys": [key for _, key in by_key]}
    body = f"r.payload->'tags', {_VALUE}" if more else "NULL, NULL"
    sql = (f"SELECT 'atom', rec.id, rec.key, rec.kind, rec.status, {label}, {body} "
           f"FROM atom rec JOIN atom_revision r ON r.atom_id = rec.id AND {_shown('atom')} "
           f"WHERE {visibility.sql('rec')} AND (rec.id = ANY(%(atom_ids)s::uuid[]) OR rec.key = ANY(%(atom_keys)s::text[]))")
    out: dict[str, dict] = {}
    rows = conn.execute(sql, params).fetchall()
    merged = _merged_targets(conn, [row[1] for row in rows if row[4] == "superseded"], label)
    for target, record_id, key, code, status, text, tags, value in rows:
        info = {"label": text, "kind": code, "status": status}
        if more:
            info |= {"tags": tags or [], **_value(value)}
        if record_id in merged:                 # упоминание объединённой записи ведёт на остающуюся
            info["merged_into"] = merged[record_id]
        for ref in by_id.get((target, record_id), []) + by_key.get((target, key), []):
            out[ref] = dict(info)
    return out


def _merged_targets(conn, ids: list, label_sql: str) -> dict:
    """Объединённые записи из ids → {ref, label} остающейся (действующая merged_into)."""
    if not ids:
        return {}
    rows = conn.execute(
        f"SELECT m.src_atom, rec.id, {label_sql} FROM link m JOIN atom rec ON rec.id = m.dst_atom "
        f"JOIN atom_revision r ON r.atom_id = rec.id AND {_shown('atom')} "
        f"WHERE {visibility.sql('rec')} AND m.rel = 'merged_into' AND m.retired_at IS NULL AND m.src_atom = ANY(%s::uuid[])", (ids,)).fetchall()
    return {src: {"ref": f"atm:{dst}", "label": text} for src, dst, text in rows}


def merged_family(conn: psycopg.Connection, record_id) -> list[uuid.UUID]:
    """Запись и записи, объединённые с ней (действующие merged_into на неё): «о чём A» — это и «о чём B»."""
    rid = as_uuid(record_id)
    return [rid] + [r[0] for r in conn.execute(
        f"SELECT src_atom FROM link WHERE {visibility.edge_sql('link.src_atom', 'link.dst_atom')} AND rel = 'merged_into' AND dst_atom = %s AND retired_at IS NULL ORDER BY src_atom",
        (rid,))]


def editions_in_force(conn: psycopg.Connection, edition_of: uuid.UUID | str, on: date) -> list[uuid.UUID]:
    """Редакции документа, действующие на дату. Редакции без даты начала не учитываются."""
    rows = conn.execute(f"SELECT atom_id FROM edition WHERE {visibility.edge_sql('edition.atom_id', 'edition.edition_of')} AND edition_of = %s AND valid @> %s::date ORDER BY atom_id",
                        (_uuid(edition_of), on)).fetchall()
    return [r[0] for r in rows]


def links(conn: psycopg.Connection, node: uuid.UUID | str, *, at: datetime | None = None) -> list[dict]:
    """Связи, у которых запись — один из концов. at — действовавшие в тот момент; иначе — действующие сейчас, без
    проверенных связей Каталиста с записью, убранной из оборота (link_review.shown_sql).

    У связи — её происхождение: пакет, автор и время записи."""
    from . import link_review
    from .versions import view as versions_view
    at = _moment(at)
    when = ("l.created_at <= %(at)s AND (l.retired_at IS NULL OR l.retired_at > %(at)s)" if at
            else f"l.retired_at IS NULL AND {link_review.shown_sql()}")
    # the links of its versions in cloud crystals are its links too (amemo/versions): drawn from this record, as on
    # the map; a link that both versions have is listed once, the own one first
    record_id = as_uuid(node)
    family = {record_id} | {r[0] for r in conn.execute(versions_view.same_record_sql("%(id)s::uuid")[1:-1],
                                                     {"id": record_id})}
    sql = ("SELECT l.id, l.rel, l.src_atom AS src, l.dst_atom AS dst, l.note, l.qualifiers, l.confidence, "
           "l.changeset_id, l.agent, l.created_at "
           f"FROM link l WHERE (l.src_atom = ANY(%(ids)s::uuid[]) OR l.dst_atom = ANY(%(ids)s::uuid[])) AND {when} "
           f"AND {visibility.edge_sql('l.src_atom', 'l.dst_atom')} ORDER BY (l.src_atom = ANY(%(own)s::uuid[]) "
           "OR l.dst_atom = ANY(%(own)s::uuid[])) DESC, l.id")
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(sql, {"ids": list(family), "own": [record_id], "at": at}).fetchall()
    # the far end goes through its own fold too: B' of a link A' -> B' is B when B stands for it (view-r4-links-twice)
    far = versions_view.shown_as(conn, {e for r in rows for e in (r["src"], r["dst"])} - family)
    seen: set = set()
    kept = []
    for r in rows:
        src = record_id if r["src"] in family else far.get(r["src"], r["src"])
        dst = record_id if r["dst"] in family else far.get(r["dst"], r["dst"])
        if src == dst or (src, dst, r["rel"]) in seen:
            continue
        seen.add((src, dst, r["rel"]))
        kept.append({**r, "src": src, "dst": dst})
    rows = sorted(kept, key=lambda r: r["id"])
    return [{"id": str(r["id"]), "rel": r["rel"], "src": f"atm:{r['src']}",
             "dst": f"atm:{r['dst']}", **({"note": r["note"]} if r["note"] else {}),
             **({"qualifiers": r["qualifiers"]} if r["qualifiers"] else {}),
             **({"confidence": r["confidence"]} if r["confidence"] is not None else {}),
             "changeset": str(r["changeset_id"]), "agent": r["agent"], "created_at": r["created_at"].isoformat()}
            for r in rows]


def revision_sources(conn: psycopg.Connection, target: Target, revision_id: uuid.UUID | str) -> list[dict]:
    """Источники ревизии в порядке тела: id строки source, объект и версия, место, роль; итог сверки — если был."""
    rid = as_uuid(revision_id, "revision_id")
    return revisions_sources(conn, target, [rid])[rid]


def revisions_sources(conn: psycopg.Connection, target: Target,
                      revision_ids: Iterable[uuid.UUID | str]) -> dict[uuid.UUID, list[dict]]:
    """Источники нескольких ревизий одним запросом, как у revision_sources.

    На входе — UUID или строки; ключи ответа — uuid.UUID, по ключу на каждую запрошенную ревизию (без источников —
    пустой список)."""
    target = as_target(target)
    out: dict[uuid.UUID, list[dict]] = {as_uuid(r, "revision_id"): [] for r in revision_ids}
    if not out:
        return out
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(
            f"SELECT s.{target}_revision_id AS revision_id, s.id, s.position, s.object_id, s.object_version, "
            f"s.selectors, s.quote, s.edition_id, s.role, {QUOTE_STATE}, "
            f"(SELECT r.payload->'sources'->s.position FROM atom_revision r WHERE r.id=s.atom_revision_id) "
            f"AS citation FROM source s {QUOTE_JOIN}"
            f"WHERE s.{target}_revision_id = ANY(%s) AND EXISTS (SELECT 1 FROM atom_revision ar "
            f"WHERE ar.id=s.atom_revision_id AND {visibility.record_sql('ar.atom_id')} "
            f"AND {visibility.revision_sql('ar')}) "
            f"AND (s.edition_id IS NULL OR {visibility.record_sql('s.edition_id')}) "
            f"ORDER BY s.{target}_revision_id, s.position",
            (list(out),)).fetchall()
    for r in rows:
        item = {"id": str(r["id"]), "position": r["position"], "object": f"obj:{r['object_id']}",
                "object_version": r["object_version"]}
        item |= {k: r[k] for k in ("selectors", "quote", "role", "verdict", "page", "anchor") if r[k] is not None}
        citation = r["citation"] or {}
        item.update({k: citation[k] for k in ("prefix", "suffix", "identifier") if k in citation})
        if r["edition_id"] is not None:
            item["edition"] = f"atm:{r['edition_id']}"
        if r["checked_at"] is not None:
            item["checked_at"] = r["checked_at"].isoformat()
        out[r["revision_id"]].append(item)
    return out


def get_object(conn: psycopg.Connection, object_id: uuid.UUID | str) -> dict | None:
    """Объект в формате model_v1.ObjectRecord: пути в папке документов и версии. id — UUID или obj:<UUID>."""
    oid = str(object_uuid(object_id))
    with conn.cursor(row_factory=dict_row) as cur:
        row = cur.execute("SELECT id, kind, original_name, media_type, format_puid, url, retrieved_at FROM object "
                          f"WHERE id = %s AND {visibility.object_sql('object.id')}", (oid,)).fetchone()
        if row is None:
            return None
        # Path aliases and free-form status notes are device metadata, with no revision or crystal provenance.
        paths = []
        if visibility.current() is None:
            paths = [r["path"] for r in cur.execute("SELECT path FROM object_path WHERE object_id=%s ORDER BY path",
                                                    (oid,))]
        versions = cur.execute("SELECT n, digest, size, recorded_at FROM object_version v WHERE object_id = %s "
                               f"AND {visibility.object_sql('v.object_id', 'v.n')} ORDER BY n", (oid,)).fetchall()
    out = {"id": str(row["id"]), "kind": row["kind"]}
    out |= {k: row[k] for k in ("original_name", "media_type", "format_puid", "url") if row[k] is not None}
    if row["retrieved_at"] is not None:
        out["retrieved_at"] = row["retrieved_at"].isoformat()
    if paths:
        out["logical_paths"] = paths
    out["versions"] = [{"n": v["n"], **({"digest": v["digest"], "size": v["size"]} if v["digest"] else {}),
                        "recorded_at": v["recorded_at"].isoformat()} for v in versions]
    return out


def object_by_path(conn: psycopg.Connection, path: str) -> str | None:
    """Путь в папке документов → ссылка obj:<UUID> или None; путь — как у objects.ingest («\\» — это «/»)."""
    key = posixpath.normpath(path.strip().replace("\\", "/"))
    # Ingest writes the original path and the document with the same timestamp.
    # Later aliases on this device are not part of a delegated citation.
    origin = ""
    if visibility.current() is not None:
        origin = (" AND EXISTS (SELECT 1 FROM object o WHERE o.id=p.object_id AND o.created_at=p.added_at "
                  "AND o.original_name=regexp_replace(p.path, '^.*/', ''))")
    row = conn.execute("SELECT p.object_id FROM object_path p WHERE p.path = normalize(%s, NFC) AND "
                       + visibility.object_sql("p.object_id") + origin, (key,)).fetchone()
    return f"obj:{row[0]}" if row else None


def object_status(conn: psycopg.Connection, object_id: uuid.UUID | str) -> dict | None:
    """Последняя отметка, что из объекта атомизировано: status, note, agent, changed_at; None — отметок нет."""
    if visibility.current() is not None:
        return None
    with conn.cursor(row_factory=dict_row) as cur:
        row = cur.execute("SELECT status, note, agent, changed_at FROM object_status WHERE object_id = %s "
                          "ORDER BY changed_at DESC, id DESC LIMIT 1", (str(object_uuid(object_id)),)).fetchone()
    if row is None:
        return None
    return {"status": row["status"], **({"note": row["note"]} if row["note"] else {}), "agent": row["agent"],
            "changed_at": row["changed_at"].isoformat()}


_SHEET_SUFFIXES = (".xlsx", ".xlsm")


def _citations(conn: psycopg.Connection, object_id: str) -> list[dict]:
    """Источники текущих ревизий, ссылающиеся на объект: запись, версия объекта, селекторы, цитата, итог сверки.

    Идём от источников объекта (индекс source_object) и проверяем только их ревизии условием _shown, как список
    записей: соединение с {t}_current сортировало бы все ревизии базы. Отклонённая ревизия текущей не бывает."""
    out = []
    with conn.cursor(row_factory=dict_row) as cur:
        for target in ("atom",):
            rows = cur.execute(
                f"SELECT r.{target}_id AS record_id, s.object_version, s.selectors, s.quote, "
                f"coalesce(s.verdict, was.verdict) AS verdict "
                f"FROM source s JOIN {target}_revision r ON r.id = s.{target}_revision_id {QUOTE_JOIN}"
                f"WHERE s.object_id = %s AND r.review_state <> 'declined' AND {_shown(target)} "
                f"AND {visibility.record_sql('r.atom_id')} ORDER BY r.{target}_id, s.object_version, s.position", (object_id,), prepare=False)
            for r in rows:
                item = {"record": f"{PREFIX[target]}:{r['record_id']}", "version": r["object_version"],
                        "selectors": r["selectors"] or []}
                item |= {k: r[k] for k in ("quote", "verdict") if r[k] is not None}
                out.append(item)
    return out


def object_view(conn: psycopg.Connection, object_id: uuid.UUID | str) -> dict | None:
    """Карточка объекта для сайта: get_object и поля status, cited_by, pages, sheets; None — объекта нет.

    status — строка последней отметки или None; cited_by — источники текущих ревизий; pages — число страниц
    из кэша текста последней версии или None, если текст не извлекали или его нет (на чтении не извлекаем);
    sheets — имена листов xlsx/xlsm (первая строка страницы извлечённого текста), у остальных None."""
    view = get_object(conn, object_id)
    if view is None:
        return None
    mark = object_status(conn, view["id"])
    view["status"] = mark["status"] if mark else None
    view["cited_by"] = _citations(conn, view["id"])
    pages = None
    digest = next((v["digest"] for v in reversed(view["versions"]) if "digest" in v), None)
    if digest:
        cached = conn.execute("SELECT page, text FROM object_text WHERE digest = %s ORDER BY page",
                              (digest,)).fetchall()
        if cached and cached[0][0] != 0:
            pages = [t for _, t in cached]
    count = None
    if pages is not None:
        # the number of a page comes from its row (lit-7: a folder reads only some pages); the file's own count wins
        count = max(page for page, _ in cached)
        if conn.execute("SELECT to_regclass('object_facts')").fetchone()[0] is not None:
            known = conn.execute("SELECT pages FROM object_facts WHERE digest = %s", (digest,)).fetchone()
            if known and known[0]:
                count = max(count, known[0])
    view["pages"] = count
    names = [view.get("original_name", ""), *view.get("logical_paths", [])]
    is_book = any(n.lower().endswith(_SHEET_SUFFIXES) for n in names)
    view["sheets"] = [p.split("\n", 1)[0] for p in pages] if is_book and pages is not None else None
    return view


OBJECT_LIMIT = 100          # объектов на страницу поиска, не больше; дальше — по курсору


def _object_cursor(object_id: uuid.UUID) -> str:
    return base64.urlsafe_b64encode(f"obj|{object_id}".encode()).decode().rstrip("=")


def _object_after(cursor) -> uuid.UUID | None:
    """Курсор next_cursor поиска объектов → id последнего объекта прошлой страницы; None или «» — с начала."""
    if cursor is None or cursor == "":
        return None
    try:
        if not isinstance(cursor, str):
            raise ValueError("not a string")
        text = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        tag, _, object_id = text.partition("|")
        if tag != "obj":
            raise ValueError("not a cursor of objects")
        return uuid.UUID(object_id)
    except ValueError as e:            # и binascii.Error, и UnicodeDecodeError — подклассы ValueError
        raise RecordError(f"cursor {cursor!r}: not a cursor of an object search — next_cursor of the previous page is "
                          "required") from e


# род файла для отбора в «+ Источник»: типы содержимого и расширения имени (тип не всегда определён при загрузке)
FILE_TYPES = {
    "pdf": (("application/pdf",), ("pdf",)),
    "sheet": (("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
               "application/vnd.ms-excel.sheet.macroenabled.12", "application/vnd.ms-excel",
               "application/vnd.oasis.opendocument.spreadsheet", "text/csv"), ("xlsx", "xlsm", "xls", "ods", "csv")),
    "doc": (("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/msword",
             "application/vnd.oasis.opendocument.text", "application/rtf", "text/rtf", "text/markdown", "text/plain"),
            ("docx", "doc", "odt", "rtf", "md", "txt")),
    "slides": (("application/vnd.openxmlformats-officedocument.presentationml.presentation",
                "application/vnd.ms-powerpoint", "application/vnd.oasis.opendocument.presentation"),
               ("pptx", "ppt", "odp")),
    "image": ((), ("png", "jpg", "jpeg", "gif", "webp", "tif", "tiff", "bmp")),
}


CARD_WORDS = 8                         # words of a query matched against a card; the rest are ignored


def _card_match(words: list[str]) -> tuple[str, dict]:
    """lit-17b: a file is found by its card too: every word of the query is in the title, label, authors, year or a
    cite key of a live card whose own file (a source without a quote) it is. Only cards the call may see."""
    text = lang_.unicode_lower("concat_ws(' ', cr.payload->'bib'->>'title', cr.payload->>'label', "
                               "cr.payload->'bib'->>'author', cr.payload->'bib'->>'issued', "
                               "(SELECT string_agg(k.key, ' ') FROM cite_key k WHERE k.atom_id = ca.id))")
    args = {f"w{n}": w for n, w in enumerate(words[:CARD_WORDS])}
    every = " AND ".join(f"strpos({text}, {lang_.unicode_lower(f'%({name})s')}) > 0" for name in args)
    return ("EXISTS (SELECT 1 FROM source cs JOIN atom_current cr ON cr.id = cs.atom_revision_id "
            "JOIN atom ca ON ca.id = cr.atom_id WHERE cs.object_id = o.id AND cs.quote IS NULL "
            f"AND ca.kind = 'document' AND cr.payload ? 'bib' AND {visibility.sql('ca')} AND {every})", args)


def object_search(conn: psycopg.Connection, q: str | None = None, *, limit: int = 20, cursor=None,
                  file_type: str | None = None) -> dict:
    """Объекты по части имени файла, адреса страницы, пути в папке документов или карточки (_card_match), без учёта
    регистра:
    {items: [object_view], next_cursor}. Пустой q — все объекты; порядок — от новых к старым (id — UUIDv7),
    курсор — id последнего объекта страницы. Регистр сравнивается по правилам Unicode;
    запрос — в NFC, «\\» в нём — «/», как у путей объектов.
    file_type — только файлы одного рода (FILE_TYPES: по типу содержимого или расширению имени); неизвестный —
    RecordError."""
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= OBJECT_LIMIT:
        raise RecordError(f"limit {limit!r}: an integer from 1 to {OBJECT_LIMIT} is required")
    if q is not None and not isinstance(q, str):
        raise RecordError(f"q {q!r}: a string is required")
    text = unicodedata.normalize("NFC", (q or "").strip().replace("\\", "/")) or None
    after = _object_after(cursor)
    where = [visibility.object_sql("o.id")]
    card_args: dict = {}
    if text is not None:
        # strpos, а не LIKE: «%» и «_» в запросе — обычные знаки
        query = lang_.unicode_lower("%(q)s")
        matches = [f"strpos({lang_.unicode_lower(column)}, {query}) > 0" for column in ("o.original_name", "o.url")]
        if visibility.current() is None:
            matches.append("EXISTS (SELECT 1 FROM object_path p WHERE p.object_id=o.id "
                           f"AND strpos({lang_.unicode_lower('p.path')}, {query}) > 0)")
        card, card_args = _card_match(text.split())
        matches.append(card)
        where.append("(" + " OR ".join(matches) + ")")
    if after is not None:
        where.append("o.id < %(after)s")
    media, exts = [], ""
    if file_type is not None:
        if file_type not in FILE_TYPES:
            raise RecordError(f"type {file_type!r}: one of {', '.join(FILE_TYPES)} is required")
        media, ext = FILE_TYPES[file_type]
        exts = r"\.(" + "|".join(ext) + ")$"
        where.append("(lower(coalesce(o.media_type, '')) = ANY(%(media)s) "
                     + ("OR lower(coalesce(o.media_type, '')) LIKE 'image/%%' " if file_type == "image" else "")
                     + "OR lower(coalesce(o.original_name, '')) ~ %(exts)s)")
    rows = conn.execute(f"SELECT o.id FROM object o WHERE {' AND '.join(where) or 'TRUE'} "
                        "ORDER BY o.id DESC LIMIT %(take)s",
                        {"q": text, "after": after, "take": limit + 1, "media": list(media), "exts": exts,
                         **card_args}).fetchall()
    page = [r[0] for r in rows[:limit]]
    items = [view for view in (object_view(conn, oid) for oid in page) if view is not None]
    return {"items": items, "next_cursor": _object_cursor(page[-1]) if len(rows) > limit else None}
