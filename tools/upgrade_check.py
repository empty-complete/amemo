"""Обновление базы, которую создал выпущенный amemo, нынешним кодом (задание upgrade в .github/workflows/ci.yml).

  python tools/upgrade_check.py releases VERSION   — выпуски, базы которых могут быть у пользователей: метки v* от FIRST
                                                     до VERSION, кроме метки на HEAD (её колеса ещё нет на PyPI)
  python -I upgrade_check.py create DSN            — интерпретатором выпуска: db.prepare и одна запись (atom вида note)
  python -I upgrade_check.py upgrade DSN           — интерпретатором этого кода: порядки миграций частей (ниже),
                                                     db.prepare и проверка состояния

Порядки миграций частей (П4.1, П4.10, П4.11 спецификации литературы). Номера 0061–0069 у частей «ключи, люди,
сеть», 0070–0079 у литературы; ветки сливаются в любом порядке, а db._plan применяет недостающие файлы по имени. У
одного пользователя 0070 встанет раньше 0063, у другого позже. Поэтому upgrade сначала доводит базу выпуска до 0060
и снимает строки object, object_version, object_path, source и ревизий, затем применяет файлы 0061–0079, какие есть,
в нескольких порядках, каждый на своей копии базы (CREATE DATABASE … TEMPLATE): семьи друг за другом в обе стороны и
через одну, внутри семьи — по возрастанию. Каждый порядок обязан примениться, дать ту же схему, оставить прежние
столбцы этих строк побайтно теми же и не завести ни одного внешнего ключа между таблицами двух семей. Файлы с 0080 идут
в конце, по имени.

Запуск — с -I и не из корня репозитория: иначе import amemo взял бы рабочую копию, а не поставленный выпуск. Ошибка —
код выхода 1 и причина в stderr. Скрипт не зависит от рабочей копии: выпуск запускает его как есть.
"""
from __future__ import annotations

import subprocess
import sys
import tempfile
import time
from pathlib import Path

FIRST = "0.1.0a14"          # раньше — ядро 1.x и другие правила; пользователи этих версий уже обновились
AGENT = "person:upgrade-check"
LABEL = "Запись выпуска, переживающая обновление"
FILE = "upgrade-check.txt"
PEOPLE = range(61, 70)      # «ключи, люди, сеть»
LITERATURE = range(70, 80)  # литература
FAMILIES = {"people": PEOPLE, "literature": LITERATURE}
SAME_ROWS = ("object", "object_version", "object_path", "source", "atom_revision", "entity_revision")


def releases(current: str) -> list[str]:
    """Метки v* от FIRST до версии этого кода включительно, кроме метки на самом HEAD: её прогон — выпуск этой версии,
    колеса на PyPI ещё нет, а база той же версии — это тот же код."""
    from packaging.version import InvalidVersion, Version

    def git(*args) -> str:
        return subprocess.run(["git", *args], check=True, capture_output=True, text=True).stdout

    head = git("rev-parse", "HEAD").strip()
    out = []
    for tag in git("tag", "--list", "v*").split():
        try:
            version = Version(tag[1:])
        except InvalidVersion:
            continue
        if Version(FIRST) <= version <= Version(current) and git("rev-list", "-n", "1", tag).strip() != head:
            out.append(str(version))
    return sorted(out, key=Version)


def create(dsn: str) -> None:
    import psycopg

    from amemo import __version__, db, records

    from amemo import objects
    from amemo.ocfl_store import ObjectStore

    work = Path(tempfile.mkdtemp(prefix="amemo-upgrade-"))
    docs = work / "docs"
    docs.mkdir()
    (docs / FILE).write_text("Файл выпуска: его объект, версия, путь и источник переживают обновление.\n",
                             encoding="utf-8")
    with psycopg.connect(dsn, autocommit=True) as conn:
        db.prepare(conn)
        records.commit(conn, [records.Item("atom", {"kind": "note", "label": {"ru": LABEL}, "sources": []})],
                       agent=AGENT)
        # строки object, object_version, object_path и source — для проверки порядков (upgrade): файл и адрес
        body = objects.resolve_sources(conn, ObjectStore(work / "objects"), docs, {
            "kind": "note", "label": {"ru": LABEL + ", с источниками"},
            "sources": [{"path": FILE}, {"path": "https://example.org/upgrade-check"}]}, agent=AGENT)
        records.commit(conn, [records.Item("atom", body)], agent=AGENT)
        packs = conn.execute("SELECT name, version, digest FROM pack ORDER BY name, version").fetchall()
    print(f"amemo {__version__}: the base is prepared; packs {packs}")


def upgrade(dsn: str) -> None:
    import psycopg

    from amemo import __version__, db, packs

    print(check_orders(dsn))
    with psycopg.connect(dsn, autocommit=True) as conn:
        db.prepare(conn)
        db.prepare(conn)                         # второй раз — без ошибок и перемен
        loaded = {p.name: p for p in packs.load_packs()}
        rows = conn.execute("SELECT name, version, digest FROM pack ORDER BY name, version").fetchall()
        current = [(n, v, d) for n, v, d in rows if n in loaded and v == loaded[n].version]
        assert sorted(current) == sorted((p.name, p.version, p.digest) for p in loaded.values()), rows
        core = loaded["core"]
        concepts = {tuple(r) for r in conn.execute("SELECT scheme, code FROM concept WHERE origin = 'core'")}
        assert concepts == {(c.scheme, c.code) for c in core.concepts}, "the core concepts differ from the pack"
        active = conn.execute("SELECT code, version FROM template_active ORDER BY code").fetchall()
        expected = sorted((t.code, t.version) for p in loaded.values() for t in p.templates)
        assert [tuple(r) for r in active] == expected, (active, expected)
        found = conn.execute("SELECT count(*) FROM atom WHERE kind = 'note'").fetchone()[0]
        assert found >= 1, "the record made by the release is gone"
        paths = conn.execute("SELECT count(*) FROM object_path WHERE path = %s", (FILE,)).fetchone()[0]
        assert paths == 1, "the path of the file added by the release is gone"
    print(f"amemo {__version__}: the base is upgraded; packs {rows}")

def family(name: str) -> str | None:
    """Семья файла миграции по номеру: people, literature или None (до 0061 и с 0080)."""
    number = int(name[:4])
    return next((f for f, numbers in FAMILIES.items() if number in numbers), None)


def orders(people: list, literature: list) -> list[list]:
    """Порядки слияния двух семей: внутри семьи — по возрастанию (файл может опираться на прежний той же части),
    семьи — друг за другом в обе стороны и через одну. Без повторов: у одной семьи порядок один."""
    def alternate(a, b):
        return [x for i in range(max(len(a), len(b))) for x in (*a[i:i + 1], *b[i:i + 1])]

    out = []
    for order in (people + literature, literature + people, alternate(people, literature),
                  alternate(literature, people)):
        if order not in out:
            out.append(order)
    return out


def _apply(conn, path: Path) -> None:
    """Один файл — как db.migrate: своя транзакция и строка в schema_migrations."""
    import hashlib

    text = path.read_text(encoding="utf-8")
    with conn.transaction():
        conn.execute(text)
        conn.execute("INSERT INTO schema_migrations (name, sha256) VALUES (%s, %s)",
                     (path.name, hashlib.sha256(text.encode("utf-8")).hexdigest()))


_USER = ("n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%%' "
         "AND n.nspname NOT LIKE 'pg_temp%%'")
_NOT_EXTENSION = "NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.objid = {}.oid AND e.deptype = 'e')"


def _tables(conn) -> set[str]:
    return {r[0] for r in conn.execute(
        f"SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
        f"WHERE c.relkind IN ('r', 'p') AND {_USER}")}


def _columns(conn) -> dict[str, list[str]]:
    """Столбцы таблиц SAME_ROWS, какие есть, по порядку."""
    out = {}
    for table in SAME_ROWS:
        if conn.execute("SELECT to_regclass(%s)", (table,)).fetchone()[0] is None:
            continue
        out[table] = [r[0] for r in conn.execute(
            "SELECT attname FROM pg_attribute WHERE attrelid = %s::regclass AND attnum > 0 AND NOT attisdropped "
            "ORDER BY attnum", (table,))]
    return out


def _rows(conn, columns: dict[str, list[str]]) -> dict[str, tuple]:
    """Число строк и md5 их текста по прежним столбцам: новые столбцы не в счёт, прежние — побайтно."""
    from psycopg import sql

    out = {}
    for table, cols in columns.items():
        query = sql.SQL("SELECT count(*), md5(coalesce(string_agg(r, E'\\n' ORDER BY r), '')) "
                        "FROM (SELECT ROW({})::text AS r FROM {}) s").format(
            sql.SQL(", ").join(map(sql.Identifier, cols)), sql.Identifier(table))
        out[table] = tuple(conn.execute(query).fetchone())
    return out


def _schema(conn) -> dict[str, list[tuple]]:
    """Схема базы без данных и без порядка столбцов (ALTER … ADD COLUMN из двух семей встаёт в порядке слияния)."""
    def rows(query: str) -> list[tuple]:
        return sorted(tuple(map(str, r)) for r in conn.execute(query))

    return {
        "columns": rows(f"SELECT c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, "
                        f"pg_get_expr(d.adbin, d.adrelid), a.attgenerated, a.attidentity, a.attcollation "
                        f"FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid "
                        f"JOIN pg_namespace n ON n.oid = c.relnamespace "
                        f"LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum "
                        f"WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p', 'v', 'm', 'f') "
                        f"AND {_USER} AND {_NOT_EXTENSION.format('c')}"),
        "constraints": rows(f"SELECT c.relname, k.conname, pg_get_constraintdef(k.oid) FROM pg_constraint k "
                            f"JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace "
                            f"WHERE {_USER}"),
        "indexes": rows("SELECT tablename, indexname, indexdef FROM pg_indexes "
                        "WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"),
        "triggers": rows(f"SELECT c.relname, t.tgname, pg_get_triggerdef(t.oid) FROM pg_trigger t "
                         f"JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace "
                         f"WHERE NOT t.tgisinternal AND {_USER}"),
        "functions": rows(f"SELECT p.proname, pg_get_function_identity_arguments(p.oid), "
                          f"md5(pg_get_functiondef(p.oid)) FROM pg_proc p "
                          f"JOIN pg_namespace n ON n.oid = p.pronamespace "
                          f"WHERE p.prokind IN ('f', 'p') AND {_USER} AND {_NOT_EXTENSION.format('p')}"),
        "views": rows("SELECT viewname, definition FROM pg_views "
                      "WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"),
        # порядок значений перечисления — часть схемы: ADD VALUE без BEFORE и AFTER встаёт в порядке слияния
        "enums": rows(f"SELECT t.typname, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_type t "
                      f"JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace "
                      f"WHERE {_USER} AND {_NOT_EXTENSION.format('t')} GROUP BY t.typname"),
        "policies": rows("SELECT tablename, policyname, permissive, roles, cmd, qual, with_check FROM pg_policies "
                         "WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"),
        "sequences": rows("SELECT sequencename, data_type, increment_by, cycle FROM pg_sequences "
                          "WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"),
        "extensions": rows("SELECT extname, extversion FROM pg_extension"),
    }


def _crossing(conn, created: dict[str, set[str]]) -> list[str]:
    """Внешние ключи между таблицами, которые создали файлы двух разных семей (П4.11)."""
    owner = {table: family(name) for name, tables in created.items() for table in tables if family(name)}
    out = []
    for name, source, target in conn.execute(
            "SELECT k.conname, s.relname, t.relname FROM pg_constraint k JOIN pg_class s ON s.oid = k.conrelid "
            "JOIN pg_class t ON t.oid = k.confrelid WHERE k.contype = 'f'"):
        if owner.get(source) and owner.get(target) and owner[source] != owner[target]:
            out.append(f"{source}.{name} → {target} ({owner[source]} → {owner[target]})")
    return sorted(out)


def _database(admin, name: str, *, template: str | None = None) -> None:
    """CREATE DATABASE (из шаблона) или DROP DATABASE (template=None, если есть). Процесс autovacuum может ещё
    сидеть в шаблоне: ждать до 15 с."""
    import psycopg
    from psycopg import sql

    query = (sql.SQL("CREATE DATABASE {} TEMPLATE {}").format(sql.Identifier(name), sql.Identifier(template))
             if template else sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name)))
    deadline = time.monotonic() + 15
    while True:
        try:
            admin.execute(query)
            return
        except psycopg.errors.ObjectInUse:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.5)


def _differ(a: dict[str, list], b: dict[str, list]) -> list[str]:
    out = []
    for part in a:
        left, right = set(a[part]), set(b[part])
        if left != right:
            out.append(f"{part}: only in the first {sorted(left - right)[:5]}, only here {sorted(right - left)[:5]}")
    return out


def check_orders(dsn: str, *, admin_dsn: str | None = None, sql_dir: Path | None = None) -> str:
    """Порядки миграций частей на копиях базы dsn (описание модуля). Сама база доводится только до 0060, как
    сделал бы db.migrate. admin_dsn — соединение для CREATE DATABASE (по умолчанию — база postgres того же
    сервера); sql_dir — папка миграций (по умолчанию — кода). Нарушение — AssertionError с порядком и причиной."""
    import psycopg
    from psycopg.conninfo import conninfo_to_dict, make_conninfo

    from amemo import db

    files = sorted(Path(sql_dir or db.SQL_DIR).glob("[0-9][0-9][0-9][0-9]_*.sql"))
    with psycopg.connect(dsn, autocommit=True) as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS schema_migrations ("
                     "name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())")
        applied = {r[0] for r in conn.execute("SELECT name FROM schema_migrations")}
        pending = [p for p in files if p.name not in applied]
        for path in pending:
            if int(path.name[:4]) < PEOPLE.start:
                _apply(conn, path)
        columns = _columns(conn)
        before = _rows(conn, columns)
    parts = [p for p in pending if int(p.name[:4]) >= PEOPLE.start]
    people = [p for p in parts if family(p.name) == "people"]
    literature = [p for p in parts if family(p.name) == "literature"]
    later = [p for p in parts if family(p.name) is None]
    base = conninfo_to_dict(dsn)["dbname"]
    schemas = []
    with psycopg.connect(admin_dsn or make_conninfo(dsn, dbname="postgres"), autocommit=True) as admin:
        for i, order in enumerate(orders(people, literature), 1):
            names = " ".join(p.name[:4] for p in order) or "none"
            clone = f"{base}_order{i}"
            _database(admin, clone)
            _database(admin, clone, template=base)
            try:
                with psycopg.connect(make_conninfo(dsn, dbname=clone), autocommit=True) as conn:
                    created = {}
                    for path in order + later:
                        known = _tables(conn)
                        try:
                            _apply(conn, path)
                        except psycopg.Error as e:
                            raise AssertionError(f"order {names}: {path.name} does not apply: "
                                                 f"{type(e).__name__}: {e}") from None
                        created[path.name] = _tables(conn) - known
                    try:
                        after = _rows(conn, columns)
                    except psycopg.Error as e:
                        raise AssertionError(f"order {names}: the rows of {', '.join(columns)} cannot be read "
                                             f"with their old columns: {type(e).__name__}: {e}") from None
                    changed = sorted(t for t in columns if after[t] != before[t])
                    assert not changed, f"order {names}: the rows of {', '.join(changed)} changed (П4.1)"
                    crossing = _crossing(conn, created)
                    assert not crossing, f"order {names}: foreign keys between the families (П4.11): {crossing}"
                    schemas.append((names, _schema(conn)))
            finally:
                _database(admin, clone)
    first_names, first = schemas[0]
    for names, schema in schemas[1:]:
        differ = _differ(first, schema)
        assert not differ, f"order {names} gives another schema than {first_names} (П4.10): {differ}"
    counts = {t: before[t][0] for t in columns}
    return (f"migrations of the parts: {len(people)} of people, {len(literature)} of literature, "
            f"{len(schemas)} orders give one schema; rows kept {counts}")


def main(argv: list[str]) -> int:
    command, *rest = argv
    try:
        if command == "releases":
            print(" ".join(releases(rest[0])))
        elif command == "create":
            create(rest[0])
        elif command == "upgrade":
            upgrade(rest[0])
        else:
            raise SystemExit(f"unknown command {command}")
    except Exception as e:  # noqa: BLE001 — причина в stderr, код 1
        print(f"{command}: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
