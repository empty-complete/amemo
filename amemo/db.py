"""Подключение к PostgreSQL схемы v1, миграции SQL, загрузка словарей и шаблонов.

  prepare(conn) — то, что делает сервер при старте: миграции → словари и шаблоны → base_id, четыре папки и основной
  кристалл новой базы → поисковая проекция, если её версия в базе старее кода (search.ensure_projection) → счётчик id → люди, которые уже писали,
  и человек их пакетов (identity.upgrade).
  set_base_name(conn, name), base_name(conn) — имя базы для людей (ключ base_name в meta); base_id от него
  не зависит. Это и имя основного кристалла (amemo.crystals): set_base_name переименовывает и его.
  rehearse(conn) — пробный прогон новых миграций в одной транзакции с откатом под замком миграций: проверка новой
  версии перед обновлением (amemo/updates.py), в базе ничего не остаётся.

Соединение — в режиме autocommit: тогда каждый `with conn.transaction()` — настоящая транзакция и фиксируется
при выходе из блока. Без autocommit первое же чтение открывает неявную транзакцию, все дальнейшие блоки становятся
точками сохранения внутри неё, и ничего не фиксируется до conn.commit() — поэтому функции записи такое
соединение не принимают.

Миграции — amemo/sql/NNNN_*.sql, применяются по порядку, каждая в своей транзакции; учёт — schema_migrations
(имя и sha256 файла). Применённый файл менять нельзя: изменения пишутся новой миграцией. Несколько процессов,
стартующих разом, применяют миграции по очереди — под общей рекомендательной блокировкой. База — только в кодировке
UTF8: миграции и данные в UTF-8, имена и пути объектов сравниваются в NFC.
"""
from __future__ import annotations

import dataclasses
import hashlib
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb

from . import canon, crystals, folders, identity, ids, packs, search
from .localpg import PG_MIN

SQL_DIR = Path(__file__).with_name("sql")
MIGRATION_LOCK = 0x616D656D00000001          # ключ pg_advisory_lock для миграций: «amemo» + 1
MINE_LOCK = 0x616D656D00000004               # ключ pg_advisory_xact_lock пакета «Мои виды» (amemo/mine.py): «amemo» + 4
MINE = "mine"                                # пакет своих видов в базе: понятия origin = 'mine'
REHEARSE_LOCK_TIMEOUT_MS = 5000              # rehearse: ждать замков таблиц под живой службой не дольше
REHEARSE_STATEMENT_TIMEOUT_MS = 60_000       # rehearse: один оператор миграции — не дольше


BASE_NAME_MAX = crystals.NAME_MAX    # имя базы — имя основного кристалла: одно правило (0032)


class MigrationError(RuntimeError):
    pass


class RehearsalBusy(MigrationError):
    """Пробный прогон миграций не состоялся сейчас (замок миграций занят, замок таблицы, таймаут) — повторить позже."""


class RehearsalLimited(MigrationError):
    """Миграции не прогнать одной транзакцией, хотя migrate (транзакция на файл) их применил бы."""


# ошибки, которые даёт одна общая транзакция, а не сама миграция: новое значение перечисления в той же транзакции
# (55P04), команда вне транзакции (25001: CREATE INDEX CONCURRENTLY), отложенные события триггеров (55006)
ONE_TRANSACTION_LIMITS = (psycopg.errors.UnsafeNewEnumValueUsage, psycopg.errors.ActiveSqlTransaction,
                          psycopg.errors.ObjectInUse)


class BaseNameError(ValueError):
    """Неверное имя базы: не строка, пустое, длиннее BASE_NAME_MAX или с невидимыми и управляющими знаками."""


def connect(dsn: str, **kwargs) -> psycopg.Connection:
    kwargs.setdefault("autocommit", True)
    conn = psycopg.connect(dsn, **kwargs)
    if conn.autocommit:
        configure(conn)
    return conn


def configure(conn: psycopg.Connection) -> None:
    """Session settings of every amemo connection (also the pools' configure=). JIT off: the access checks make
    short queries whose estimated cost passes jit_above_cost, and compiling them took 0.5 s of a 0.7 s status query
    (EXPLAIN, PR fix/slow-status); amemo's queries are short and gain nothing from JIT."""
    conn.execute("SET jit = off")


def require_autocommit(conn: psycopg.Connection) -> None:
    if not conn.autocommit:
        raise MigrationError("a connection with autocommit=True is required (db.connect): otherwise writes are not committed")


def _check_encoding(conn: psycopg.Connection) -> None:
    require_autocommit(conn)
    encoding = conn.info.parameter_status("server_encoding")       # без запроса: сервер сообщает её при входе
    if encoding != "UTF8":
        raise MigrationError(f"a database in UTF8 encoding is required, not {encoding}: names and paths of objects are kept in NFC")


def _check_version(conn: psycopg.Connection) -> None:
    major = conn.info.server_version // 10000                      # без запроса: сервер сообщает её при входе
    if major < PG_MIN:
        raise MigrationError(f"PostgreSQL {PG_MIN} or newer is required, but the server is {major}: move the base to a new "
                             "server (pg_upgrade, or pg_dump and pg_restore)")


def _plan(conn: psycopg.Connection) -> list[tuple[Path, str, str]]:
    """Миграции кода, которых нет в базе: (файл, текст, sha256) по порядку. Код старее базы или применённый файл
    изменён — MigrationError. Таблицу учёта создаёт, если её нет (у rehearse — внутри откатываемой транзакции)."""
    conn.execute("CREATE TABLE IF NOT EXISTS schema_migrations ("
                 "name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())")
    applied = dict(conn.execute("SELECT name, sha256 FROM schema_migrations").fetchall())
    files = sorted(SQL_DIR.glob("[0-9][0-9][0-9][0-9]_*.sql"))
    missing = sorted(set(applied) - {p.name for p in files})
    if missing:
        raise MigrationError(f"the base has migrations applied that the code does not have: {', '.join(missing)} — the code is older than the base")
    plan = []
    for path in files:
        sql = path.read_text(encoding="utf-8")
        digest = hashlib.sha256(sql.encode("utf-8")).hexdigest()
        if path.name in applied:
            if applied[path.name] != digest:
                raise MigrationError(f"{path.name}: the file was changed after it was applied — changes go into a new migration")
            continue
        plan.append((path, sql, digest))
    return plan


def migrate(conn: psycopg.Connection) -> list[str]:
    """Применить новые миграции; вернуть их имена."""
    _check_encoding(conn)
    _check_version(conn)
    conn.execute("SELECT pg_advisory_lock(%s)", (MIGRATION_LOCK,))
    try:
        done = []
        for path, sql, digest in _plan(conn):
            with conn.transaction():
                conn.execute(sql)
                conn.execute("INSERT INTO schema_migrations (name, sha256) VALUES (%s, %s)", (path.name, digest))
            done.append(path.name)
        return done
    finally:
        conn.execute("SELECT pg_advisory_unlock(%s)", (MIGRATION_LOCK,))


def rehearse(conn: psycopg.Connection, *, lock_timeout_ms: int = REHEARSE_LOCK_TIMEOUT_MS,
             statement_timeout_ms: int = REHEARSE_STATEMENT_TIMEOUT_MS) -> list[str]:
    """Пробный прогон миграций кода на рабочей базе (проверка новой версии перед обновлением, amemo/updates.py):
    те же файлы и тот же замок, что у migrate, но всё — в одной транзакции, которая откатывается, каждый файл — под
    своей точкой сохранения (ошибка называет файл). В базе не остаётся ничего, даже таблицы учёта. Вернуть имена
    миграций, которые применил бы migrate (пусто — новых нет).

    Замок миграций — pg_try_advisory_lock: занят (кто-то мигрирует) — RehearsalBusy, проверку повторят позже.
    lock_timeout и statement_timeout — до любого DDL: пока миграция ждёт ACCESS EXCLUSIVE, за ней в очереди стоят
    чтения службы. Не дождалась замка или не уложилась — RehearsalBusy. Ошибка, которой бы не было у migrate (у него
    каждый файл — своя транзакция: ALTER TYPE … ADD VALUE и новое значение в следующем файле, команды вне транзакции),
    — RehearsalLimited: это не отказ версии, а предел проверки."""
    _check_encoding(conn)
    _check_version(conn)
    if not conn.execute("SELECT pg_try_advisory_lock(%s)", (MIGRATION_LOCK,)).fetchone()[0]:
        raise RehearsalBusy("the migration lock is taken — another process is migrating the base now")
    try:
        names = []
        with conn.transaction():
            conn.execute(f"SET LOCAL lock_timeout = {int(lock_timeout_ms)}")
            conn.execute(f"SET LOCAL statement_timeout = {int(statement_timeout_ms)}")
            for path, sql, digest in _plan(conn):
                try:
                    with conn.transaction():          # точка сохранения на файл
                        conn.execute(sql)
                        conn.execute("INSERT INTO schema_migrations (name, sha256) VALUES (%s, %s)",
                                     (path.name, digest))
                except (psycopg.errors.LockNotAvailable, psycopg.errors.QueryCanceled) as e:
                    raise RehearsalBusy(f"{path.name}: {type(e).__name__}: {e}") from e
                except ONE_TRANSACTION_LIMITS as e:
                    raise RehearsalLimited(f"the check could not run the migrations in one transaction: {path.name}: "
                                           f"{type(e).__name__}: {e}") from e
                except psycopg.Error as e:
                    raise MigrationError(f"{path.name}: {type(e).__name__}: {e}") from e
                names.append(path.name)
            raise psycopg.Rollback()
        return names
    finally:
        conn.execute("SELECT pg_advisory_unlock(%s)", (MIGRATION_LOCK,))


def _upsert_concept(conn, c, origin: str, now: datetime) -> None:
    data = c.model_dump(mode="json", exclude_none=True)
    conn.execute(
        "INSERT INTO concept (scheme, code, data, origin, updated_at) VALUES (%s, %s, %s, %s, %s) "
        "ON CONFLICT (scheme, code) DO UPDATE SET data = EXCLUDED.data, origin = EXCLUDED.origin, "
        "updated_at = EXCLUDED.updated_at "
        "WHERE concept.data IS DISTINCT FROM EXCLUDED.data OR concept.origin IS DISTINCT FROM EXCLUDED.origin",
        (c.scheme, c.code, Jsonb(data), origin, now))


def _check_mine(conn: psycopg.Connection, loaded: list[packs.Pack]) -> None:
    """Свои виды — вместе с новыми пакетами-файлами, той же проверкой, что при правке вида (mine._check): из пакета
    исчезла величина или класс, на которые ссылается свой вид, — MigrationError с кодом вида, а не тихий пропуск.
    Каждый вид проверяется отдельно (шаблоны mine не наследуют друг друга), чтобы назвать именно его."""
    from . import mine                          # mine импортирует db: локальный импорт

    pack = mine.as_pack(conn)
    for t in pack.templates:
        try:
            packs._check_templates([*loaded, dataclasses.replace(pack, templates=[t])])
        except packs.PackError as e:
            raise MigrationError(f"the own kind {t.code} (packs/mine) does not agree with the packs: {e} — return the code to the pack "
                                 f"or fix the own kind {t.code}") from e


def load_vocab(conn: psycopg.Connection) -> None:
    """Пакеты домена — в таблицы pack, concept и template; служебные перечни схемы — в concept.

    Понятия из пакетов главнее: обновляют запись, даже если её добавил агент (так величина из словаря
    становится постоянной). Ошибки загрузки (всё откатывается):
    - пакет с тем же именем и версией уже загружен с другим содержимым (pack.yaml, vocab/, templates/) — поднимите
      версию; дайджест прежнего вида того же содержимого (с текстами skills/, до 0.1.0a17) переписывается новым;
    - шаблон с той же code и version, но другим содержимым — поднимите version;
    - из пакета исчез код, которым пользуются записи, — внешний ключ не даёт удалить понятие;
    - пакет из файла принёс код своего вида («Мои виды», amemo/mine.py) — переименуйте одно из двух;
    - пакет из файла потерял код (величину, вид), на который ссылается свой вид, — ошибка с кодом вида;
    - пакет из файла называется mine — имя занято пакетом своих видов в базе.

    Свои виды переживают пересборку: понятия origin = 'mine' не считаются осиротевшими, а их шаблоны (последняя
    версия каждого кода) возвращаются в template_active.
    """
    require_autocommit(conn)
    now = datetime.now(timezone.utc)
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (MINE_LOCK,))
        for c in packs.service_concepts():
            _upsert_concept(conn, c, "schema", now)
        # свои виды базы: поставляемый пакет team с тем же кодом уступает им (packs.load_packs), а не валит подготовку
        own = frozenset(code for (code,) in conn.execute(
            "SELECT code FROM concept WHERE origin = %s AND scheme = 'kind'", (MINE,)))
        loaded = packs.load_packs(reserved=own) if own else packs.load_packs()
        if any(p.name == MINE for p in loaded):
            raise MigrationError(f"a pack from a file named {MINE}: the name is taken by the pack of own kinds in the base (packs/mine) — "
                                 f"remove it from AMEMO_PACKS (own kinds of a bundle come in through import)")
        mine = {code: scheme for scheme, code in conn.execute(
            "SELECT scheme, code FROM concept WHERE origin = %s AND scheme = 'kind'", (MINE,))}
        for p in loaded:
            clash = sorted({c.code for c in p.concepts if mine.get(c.code) == c.scheme}
                           | {t.code for t in p.templates if t.code in mine})
            if clash:
                raise MigrationError(f"pack {p.name}: the code {', '.join(clash)} is already taken by an own kind (packs/mine) — "
                                     f"rename the kind of the pack or delete the own kind")
        # свойства, которые завели свои виды: пакет из файла с тем же кодом property — отказ, как у кода вида
        mine_props = {code for (code,) in conn.execute(
            "SELECT code FROM concept WHERE origin = %s AND scheme = 'property'", (MINE,))}
        for p in loaded:
            clash = sorted(c.code for c in p.concepts if c.scheme == "property" and c.code in mine_props)
            if clash:
                raise MigrationError(f"pack {p.name}: the property {', '.join(clash)} is already defined by an own kind "
                                     f"(packs/mine) — rename the property of the pack or the property of the own kind")
        if mine or mine_props:
            _check_mine(conn, loaded)
        for p in loaded:
            row = conn.execute("SELECT digest FROM pack WHERE name = %s AND version = %s",
                               (p.name, p.version)).fetchone()
            # дайджест прежнего вида (с текстами skills/, до 0.1.0a17) того же содержимого принимается и переписывается
            # новым: отказ — только когда в базу пошло бы другое (packs.same_content)
            if row is not None and not packs.same_content(p, row[0]):
                raise MigrationError(f"pack {p.name} {p.version}: already loaded with other content — raise the version")
            # requires обновляется и у уже загруженного пакета: базы до 0007 получили столбец пустым
            conn.execute("INSERT INTO pack (name, version, digest, requires, loaded_at) VALUES (%s, %s, %s, %s, %s) "
                         "ON CONFLICT (name, version) DO UPDATE SET requires = EXCLUDED.requires, digest = EXCLUDED.digest",
                         (p.name, p.version, p.digest, Jsonb(p.requires), now))
            for c in p.concepts:
                _upsert_concept(conn, c, p.name, now)
            for t in p.templates:
                body = t.model_dump(mode="json", exclude_none=True)
                body_hash = canon.content_hash(body)      # хэш JSON по RFC 8785, как у тела ревизии
                row = conn.execute("SELECT body_hash FROM template WHERE code = %s AND version = %s",
                                   (t.code, t.version)).fetchone()
                if row is None:
                    conn.execute(
                        "INSERT INTO template (code, version, target, applies_to, body, body_hash, loaded_at) "
                        "VALUES (%s, %s, %s, %s, %s, %s, %s)",
                        (t.code, t.version, t.target, t.applies_to, Jsonb(body), body_hash, now))
                elif row[0] != body_hash:
                    raise MigrationError(f"template {t.code} {t.version}: already loaded with other content — raise version")
        # действующие версии шаблонов — те, что принесли загруженные сейчас пакеты; старые версии остаются в template
        conn.execute("DELETE FROM template_active")
        for p in loaded:
            for t in p.templates:
                conn.execute("INSERT INTO template_active (code, version) VALUES (%s, %s)", (t.code, t.version))
        # свои виды: последняя версия шаблона каждого кода (версии mine — 1.0.N, сравниваются по числам)
        for code in sorted(mine):
            versions = [v for (v,) in conn.execute("SELECT version FROM template WHERE code = %s", (code,))]
            if versions:
                latest = max(versions, key=lambda v: tuple(int(x) if x.isdigit() else -1 for x in v.split(".")))
                conn.execute("INSERT INTO template_active (code, version) VALUES (%s, %s)", (code, latest))
        # осиротевшие понятия: код исчез из пакета или пакет больше не загружается;
        # используемые записями удалить нельзя — внешний ключ, ошибка называет пакет и код
        keep = {(c.scheme, c.code) for p in loaded for c in p.concepts}
        names = {p.name for p in loaded}
        gone = conn.execute("SELECT scheme, code, origin FROM concept WHERE origin NOT IN ('schema', 'agent', 'mine', '@snapshot') "
                            "ORDER BY scheme, code").fetchall()
        for scheme, code, origin in gone:
            if origin in names and (scheme, code) in keep:
                continue
            if scheme in ("kind", "rel") and conn.execute("SELECT to_regclass('ontology_code')").fetchone()[0]:
                table, column = ("atom", "kind_definition") if scheme == "kind" else ("link", "rel_definition")
                if conn.execute(f"SELECT 1 FROM {table} r JOIN ontology_code c ON c.internal=r.{column} "
                                "WHERE c.scheme=%s AND c.code=%s AND c.origin=%s LIMIT 1", (scheme, code, origin)).fetchone():
                    raise MigrationError(f"pack {origin}: {scheme}.{code} — a code that records use has disappeared; "
                                         "return it to the vocabulary")
            try:
                conn.execute("DELETE FROM concept WHERE scheme = %s AND code = %s", (scheme, code))
            except psycopg.errors.ForeignKeyViolation as e:
                raise MigrationError(f"pack {origin}: {scheme}.{code} — a code that records use has disappeared; "
                                     f"return it to the vocabulary ({e.diag.constraint_name})") from e



def seed_ids(conn: psycopg.Connection) -> None:
    """Продолжить счётчик UUIDv7 после самого позднего id в базе: новые id будут больше уже выданных.

    Таблицы с id берутся из схемы базы (столбец id типа uuid), чтобы новые таблицы не выпали из списка."""
    tables = [r[0] for r in conn.execute(
        "SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t "
        "ON t.table_schema = c.table_schema AND t.table_name = c.table_name "
        "WHERE c.table_schema = current_schema() AND c.column_name = 'id' AND c.data_type = 'uuid' "
        "AND t.table_type = 'BASE TABLE' ORDER BY c.table_name")]
    if not tables:
        return
    # первый id по убыванию в каждой таблице — по её индексу
    union = " UNION ALL ".join(f"(SELECT id FROM {t} ORDER BY id DESC LIMIT 1)" for t in tables)
    row = conn.execute(f"SELECT id FROM ({union}) AS ids ORDER BY id DESC LIMIT 1").fetchone()
    if row is not None:
        ids.seed(row[0])


def prepare(conn: psycopg.Connection, *, owner: str | None = None) -> list[str]:
    applied = migrate(conn)
    load_vocab(conn)
    # идентичность базы — один раз и навсегда: дамп и экспорт несут её с собой (задел под хаб).
    # Четыре папки новой базы — в той же транзакции: база с base_id их больше не получает — ни после миграции 0008,
    # ни после того, как пользователь удалил папку
    with conn.transaction():
        born = conn.execute("INSERT INTO meta (key, value) VALUES ('base_id', %s) ON CONFLICT (key) DO NOTHING "
                            "RETURNING key", (Jsonb(str(ids.uuid7())),)).fetchone()
        if born is not None:
            folders.seed_defaults(conn)
            # a new base keeps files in place (lit-1): until it makes a store root, it has no copies to lose
            conn.execute("INSERT INTO meta (key, value) VALUES ('files_in_place', 'true'::jsonb) "
                         "ON CONFLICT (key) DO NOTHING")
        from .ontology import registry
        registry.prepare(conn)
        crystals.ensure_main(conn)             # 0032: основной кристалл новой базы — id = base_id
    if owner and conn.execute("SELECT to_regclass('catalyst_destination')").fetchone()[0]:
        from .catalyst import destinations
        destinations.ensure(conn, owner)
    search.ensure_projection(conn)
    seed_ids(conn)
    identity.upgrade(conn)                     # 0031: люди, которые уже писали, и человек их пакетов
    from . import legacy_entities              # records импортирует db: локальный импорт
    legacy_entities.upgrade(conn)              # 0029: текущие тела бывших объектов — в форме атома
    return applied


def set_base_name(conn: psycopg.Connection, name: str) -> str:
    """Задать имя базы — ключ base_name в meta — и то же имя основному кристаллу (crystals.set_main_name: у них одно
    имя); вернуть сохранённое имя. Правило — общее с именем кристалла (crystals.clean_name): NFC, без пробелов по
    краям, 1–BASE_NAME_MAX знаков, без управляющих и невидимых знаков. Неверное — BaseNameError; имя другого
    действующего кристалла — CrystalError exists."""
    require_autocommit(conn)
    try:
        value = crystals.clean_name(name, "crystal name")
    except ValueError as e:
        raise BaseNameError(str(e)) from None
    with conn.transaction():
        crystals.set_main_name(conn, value)
    return value


def base_name(conn: psycopg.Connection) -> str | None:
    """Имя базы или None, если его не задавали."""
    row = conn.execute("SELECT value FROM meta WHERE key = 'base_name'").fetchone()
    return row[0] if row is not None else None
