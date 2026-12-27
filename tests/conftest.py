"""Общие фикстуры: тестовые документы и соединения с тестовыми базами схемы v1."""
import contextlib
import hashlib
import os
import re
import shutil
import socket
from pathlib import Path

import pytest

from amemo import cards, db, places
from amemo.cite import citekeys
from amemo.embed import EmbeddingProvider
from samples import make_docs


@pytest.fixture
def migrations_before(tmp_path, monkeypatch):
    """Expose only the historical SQL files while a test populates a vault before an upgrade."""
    @contextlib.contextmanager
    def prefix(first_new_migration):
        migrations = sorted(db.SQL_DIR.glob("*.sql"))
        old = tmp_path / "sql"
        old.mkdir()
        for path in migrations:
            if path.name < first_new_migration:
                shutil.copyfile(path, old / path.name)
        with monkeypatch.context() as patch:
            patch.setattr(db, "SQL_DIR", old)
            if first_new_migration[:4] <= "0071":        # no card_key yet: a release of that time wrote no card keys
                patch.setattr(cards, "refresh_keys", lambda *_args: None)
                patch.setattr(citekeys, "sync", lambda *_args: None)            # nor cite_key
                patch.setattr(citekeys, "fill", lambda _conn, bib, *_args: bib)
            if first_new_migration[:4] <= "0070":        # nor a table of the places of files
                patch.setattr(places, "note", lambda *_args, **_kw: None)
            yield [path.name for path in migrations if path.name >= first_new_migration]

    return prefix


@pytest.fixture
def doctor_port():
    """Reserve a non-listening loopback port so doctor cannot discover a real service."""
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        yield str(sock.getsockname()[1])


class FakeProvider(EmbeddingProvider):
    """Детерминированные 384-мерные вектора без модели, кэша и сети."""

    name = "fake-text"
    version = "1"
    dims = 384
    backend = "fake"

    def __init__(self):
        self.calls = []

    @staticmethod
    def vector(text: str) -> list[float]:
        known = {
            "alpha": 0,
            "near alpha": 0,
            "beta": 1,
        }
        if text in known:
            index = known[text]
            vector = [0.0] * 384
            vector[index] = 1.0
            if text == "near alpha":
                vector[1] = 0.01
            return vector
        # Для произвольного документа отображение тоже фиксировано между запусками.
        index = hashlib.sha256(text.encode("utf-8")).digest()[0] % 384
        vector = [0.0] * 384
        vector[index] = 1.0
        return vector

    def _embed(self, texts):
        self.calls.append(list(texts))
        return [self.vector(text) for text in texts]


@pytest.fixture(autouse=True)
def _hermetic_backend(monkeypatch):
    """AMEMO_BACKEND из окружения разработчика не влияет на тесты: режим none тесты включают сами (monkeypatch).
    Без него выбор — как в CI; fastembed в зависимостях разработки нет, поэтому скрытая загрузка модели упала бы."""
    monkeypatch.delenv("AMEMO_BACKEND", raising=False)


@pytest.fixture(autouse=True)
def _hermetic_packs_home(monkeypatch, tmp_path_factory):
    """Пакеты, которые ставит импорт подборки (packs.installed_root), — в своей пустой папке теста, а не в
    ~/.local/share/amemo/packs разработчика: иначе они попали бы в discover() и в prepare всех баз."""
    monkeypatch.setenv("AMEMO_PACKS_HOME", str(tmp_path_factory.mktemp("packs-home")))


@pytest.fixture(autouse=True)
def _hermetic_ocr(monkeypatch, tmp_path_factory):
    """OCR тестов — по системному tesseract (в CI он есть), а не по данным amemo ocr install разработчика: своя
    пустая папка ocr_data и режим по умолчанию (auto), языки — rus, eng."""
    for var in ("AMEMO_OCR", "AMEMO_OCR_LANGUAGES"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("AMEMO_OCR_DATA", str(tmp_path_factory.mktemp("tessdata")))


@pytest.fixture(autouse=True)
def _hermetic_updates(monkeypatch):
    """Ни один тест не ходит в GitHub и PyPI, ничего не ставит и не перезапускает процесс: служба в тестах проверяет
    релизы при старте (amemo/updates.py) — сеть «выключена», установка и os.execv — ошибка теста. Тесты обновлений
    подставляют свои GitHub, pip и execv явно."""
    from amemo import updates

    def offline(url, headers=None, **kw):
        raise updates.NetworkError("сеть в тестах выключена")

    def no_install(argv, **kw):
        raise AssertionError(f"тест запустил установку: {argv}")

    def no_restart(path, args):
        raise AssertionError("тест перезапустил процесс")

    monkeypatch.setattr(updates, "http_get", offline)
    monkeypatch.setattr(updates, "run_step", no_install)
    monkeypatch.setattr(updates, "restart_process", no_restart)


@pytest.fixture
def docs(tmp_path) -> Path:
    return make_docs(tmp_path / "docs")


# Тестовая база схемы v1 — PostgreSQL 18; в AMEMO_TEST_DSNS — свой адрес (или несколько через запятую).
# Запуск: docker compose --profile test up -d --wait db-test
ADMIN_DSNS = os.environ.get("AMEMO_TEST_DSNS", "postgresql://test:test@localhost:5433/test").split(",")
# Under pytest-xdist (pytest -n N) each worker has a database of its own on the same server, test_gw0 and so on:
# advisory locks (migrations, objects, tags) and extensions belong to a whole database, so tests of two workers in
# schemas of one database would wait for each other's locks, and a pg_try_advisory_lock would see the other worker's
# lock. Without xdist TEST_DSNS are the given databases, as before. The server and the port stay the same, so the
# test ids (pg5433) do not change.
WORKER = os.environ.get("PYTEST_XDIST_WORKER", "")


def _with_database(dsn: str, name: str) -> str:
    """The same address with another database; a URL stays a URL, so the test ids (pg5433) stay the same."""
    from urllib.parse import urlsplit

    from psycopg.conninfo import make_conninfo

    if "://" in dsn:
        return urlsplit(dsn)._replace(path=f"/{name}").geturl()
    return make_conninfo(dsn, dbname=name)


def _database_name(dsn: str) -> str:
    from psycopg.conninfo import conninfo_to_dict

    return conninfo_to_dict(dsn).get("dbname") or "test"


def _worker_dsn(dsn: str) -> str:
    """The same address with the worker's database."""
    return _with_database(dsn, f"{_database_name(dsn)}_{WORKER}")


TEST_DSNS = [_worker_dsn(dsn) for dsn in ADMIN_DSNS] if WORKER else ADMIN_DSNS
_ready: set[str] = set()


def _connect_test_database(dsn: str):
    """An autocommit connection to the test database dsn; a worker's database is created on its first use (it is
    left on the server and used again by the next run of the same worker)."""
    import psycopg
    from psycopg.conninfo import conninfo_to_dict

    try:
        if WORKER and dsn not in _ready:
            admin_dsn = ADMIN_DSNS[TEST_DSNS.index(dsn)]
            name = conninfo_to_dict(dsn)["dbname"]
            with psycopg.connect(admin_dsn, autocommit=True, connect_timeout=3) as admin:
                if not admin.execute("SELECT 1 FROM pg_database WHERE datname = %s", (name,)).fetchone():
                    admin.execute(f'CREATE DATABASE "{name}"')
            _ready.add(dsn)
        return psycopg.connect(dsn, autocommit=True, connect_timeout=3)
    except psycopg.OperationalError as e:
        pytest.fail(f"нет соединения с тестовой базой — запустите: docker compose --profile test up -d --wait "
                    f"db-test ({e})", pytrace=False)


@contextlib.contextmanager
def _schema(dsn: str):
    """Соединение со своей чистой схемой в тестовой базе dsn; схема удаляется на выходе."""
    import uuid

    import psycopg

    admin = _connect_test_database(dsn)
    schema = f"t_{uuid.uuid4().hex[:12]}"
    admin.execute(f'CREATE SCHEMA "{schema}"')
    # расширения ставятся на всю базу, в public; миграция повторяет CREATE EXTENSION IF NOT EXISTS
    admin.execute("CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public")
    admin.execute("CREATE EXTENSION IF NOT EXISTS vector SCHEMA public")
    # autocommit — как у сервера (db.connect): каждый conn.transaction() — настоящая транзакция
    conn = psycopg.connect(dsn, autocommit=True, options=f"-c search_path={schema},public")
    db.configure(conn)                                   # the session settings of a real connection (JIT off)
    try:
        yield conn
    finally:
        conn.close()
        admin.execute(f'DROP SCHEMA "{schema}" CASCADE')
        admin.close()


def app_connect(*args, **kwargs):
    """A further connection opened as the application opens one: psycopg.connect plus db.configure (JIT off; with
    JIT on, the access checks were compiled for every statement and a claim took seconds). Without autocommit the
    SET is committed, so the caller starts outside a transaction as before."""
    import psycopg

    conn = psycopg.connect(*args, **kwargs)
    db.configure(conn)
    if not conn.autocommit:
        conn.commit()
    return conn


# The migrations are applied once per process: a template database holds three schemas with every migration
# (TEMPLATE_SCHEMAS, for pg, pg2 and a third, see third_schema), and each test gets a copy of it (CREATE DATABASE … TEMPLATE), dropped after
# the test. db.prepare on such a schema finds no migration to apply and does the rest as before. The template is made
# anew by each run from the code of that run, never kept between runs. A test that tests the migrations themselves,
# counts the migrations applied or connects to the test database by its address (OWN_ROAD in its own code or in the
# code of a fixture it uses) keeps an empty schema in the test database.
TEMPLATE_SCHEMAS = ("t_a", "t_b", "t_c")
OWN_ROAD = re.compile(r"migrations_before|db\.migrate\b|schema_migrations|SQL_DIR|rehearse\(|_plan\(|TEST_DSNS|"
                      r"migrations_applied|run amemo init")     # the hint of an empty schema
_templates: dict[str, str] = {}
_own_road: dict[object, bool] = {}


_helpers: dict[str, re.Pattern | None] = {}


def _own_road_helpers(path: str) -> re.Pattern | None:
    """The functions of a test module whose code takes the own road, directly or through another such function."""
    import ast

    if path not in _helpers:
        try:
            source = Path(path).read_text(encoding="utf-8")
            bodies = {node.name: ast.get_source_segment(source, node) or "" for node in ast.parse(source).body
                      if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))}
        except (OSError, SyntaxError, ValueError):
            bodies = {}
        marked = {name for name, body in bodies.items() if OWN_ROAD.search(body)}
        while True:
            calls = re.compile(r"\b(" + "|".join(map(re.escape, marked)) + r")\b") if marked else None
            more = {name for name, body in bodies.items() if name not in marked and calls and calls.search(
                body.split("\n", 1)[-1])}
            if not more:
                break
            marked |= more
        _helpers[path] = calls
    return _helpers[path]


def _code_says(func) -> bool:
    import inspect

    if func not in _own_road:
        try:
            source = inspect.getsource(func)
            path = inspect.getsourcefile(func) or ""
            # this file's fixtures: only migrations_before takes the own road, and it is looked for by name
            helpers = None if Path(path).name == "conftest.py" else _own_road_helpers(path)
            body = source.split("\n", 1)[-1] if source.lstrip().startswith(("def ", "async def ")) else source
            _own_road[func] = bool(OWN_ROAD.search(source) or (helpers and helpers.search(body)))
        except (OSError, TypeError):                     # no source to read: the safe road
            _own_road[func] = True
    return _own_road[func]


def _keeps_own_road(request) -> bool:
    """The test, or a fixture it uses (other than pg and the fixtures built on it), migrates or reads the migrations."""
    if "migrations_before" in request.fixturenames or _code_says(request.function):
        return True
    defs = request.node._fixtureinfo.name2fixturedefs
    return any(_code_says(d.func) for name, chain in defs.items() if name not in ("pg", "pg2", "dsn", "serve")
               for d in chain)


def _template(dsn: str) -> str:
    """The name of this process's migrated template database on the server of dsn, made on first use."""
    import psycopg

    if dsn in _templates:
        return _templates[dsn]
    name = f"{_database_name(dsn)}_template"
    admin = _connect_test_database(dsn)
    try:
        _drop(admin, name)
        admin.execute(f'CREATE DATABASE "{name}"')
        with psycopg.connect(_with_database(dsn, name), autocommit=True) as conn:
            conn.execute("CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public")
            conn.execute("CREATE EXTENSION IF NOT EXISTS vector SCHEMA public")
            for schema in TEMPLATE_SCHEMAS:
                conn.execute(f'CREATE SCHEMA "{schema}"')
        for schema in TEMPLATE_SCHEMAS:
            with psycopg.connect(_with_database(dsn, name), autocommit=True,
                                 options=f"-c search_path={schema},public") as conn:
                db.configure(conn)
                db.migrate(conn)
        # nobody connects to it while it is copied (autovacuum only for wraparound)
        admin.execute(f'ALTER DATABASE "{name}" WITH ALLOW_CONNECTIONS false')
    finally:
        admin.close()
    _templates[dsn] = name
    return name


@contextlib.contextmanager
def _copy(dsn: str):
    """The address of a new copy of the template database; the copy is dropped on the way out."""
    import uuid

    template = _template(dsn)
    admin = _connect_test_database(dsn)
    name = f"amemo_c_{uuid.uuid4().hex[:12]}"
    try:
        admin.execute(f'CREATE DATABASE "{name}" TEMPLATE "{template}"')
        yield _with_database(dsn, name)
    finally:
        _drop(admin, name)
        admin.close()


@contextlib.contextmanager
def _template_schema(database: str, schema: str):
    import psycopg

    conn = psycopg.connect(database, autocommit=True, options=f"-c search_path={schema},public")
    db.configure(conn)
    try:
        yield conn
    finally:
        conn.close()


@pytest.fixture(params=TEST_DSNS, ids=lambda dsn: "pg" + dsn.rsplit(":", 1)[-1].split("/")[0])
def pg(request):
    """Соединение со своей схемой в своей копии мигрированной базы; копия удаляется после теста. Файл тестов миграций
    (OWN_ROAD) получает чистую схему в тестовой базе, как раньше.

    Базы недоступны — тест падает с подсказкой, а не пропускается: без них хранилище не проверено."""
    if _keeps_own_road(request):
        with _schema(request.param) as conn:
            yield conn
        return
    with _copy(request.param) as database:
        request.node.amemo_copy = database
        with _template_schema(database, TEMPLATE_SCHEMAS[0]) as conn:
            yield conn


@pytest.fixture
def pg2(request, pg):
    """Вторая схема на том же сервере и в той же базе, что и pg, — «другая база» для подборок."""
    database = getattr(request.node, "amemo_copy", None)
    if database is None:
        with _schema(request.node.callspec.params["pg"]) as conn:
            yield conn
        return
    with _template_schema(database, TEMPLATE_SCHEMAS[1]) as conn:
        yield conn


@contextlib.contextmanager
def third_schema(request):
    """A third schema beside pg and pg2 (a fixture pg3 of a test file): in the same copy, or a clean one in the
    test database when the file keeps its own road."""
    database = getattr(request.node, "amemo_copy", None)
    if database is None:
        with _schema(request.node.callspec.params["pg"]) as conn:
            yield conn
        return
    with _template_schema(database, TEMPLATE_SCHEMAS[2]) as conn:
        yield conn


@pytest.fixture(params=TEST_DSNS, ids=lambda dsn: "pg" + dsn.rsplit(":", 1)[-1].split("/")[0])
def pgdb(request):
    """DSN своей временной базы на тестовом сервере (для pg_dump и pg_restore нужна целая база, а не схема);
    база удаляется после теста, даже если к ней ещё подключены."""
    import uuid

    from psycopg.conninfo import conninfo_to_dict, make_conninfo

    dsn = request.param
    admin = _connect_test_database(dsn)
    created = []

    def new_database() -> str:
        name = f"amemo_t_{uuid.uuid4().hex[:12]}"
        admin.execute(f'CREATE DATABASE "{name}"')
        created.append(name)
        return make_conninfo(**{**conninfo_to_dict(dsn), "dbname": name})

    try:
        yield new_database
    finally:
        for name in created:
            _drop(admin, name)
        admin.close()


def _drop(admin, name: str) -> None:
    """DROP … WITH (FORCE) of a test database. An autovacuum worker of the server may still be in it, and the
    test role may not end a superuser's process: wait for the worker to leave (every 0.5 s, up to 15 s)."""
    import time

    import psycopg

    deadline = time.monotonic() + 15
    while True:
        try:
            admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
            return
        except (psycopg.errors.InsufficientPrivilege, psycopg.errors.ObjectInUse):
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.5)


SERVICE_URL = "http://127.0.0.1:8767"        # адрес службы в тестах: порт не слушается (starlette.testclient)


@pytest.fixture
def dsn(pg) -> str:
    """DSN своей схемы для пула службы: search_path лежит в options, как у соединения pg."""
    from psycopg.conninfo import conninfo_to_dict, make_conninfo

    params = conninfo_to_dict(pg.info.dsn)
    params["password"] = pg.info.password
    return make_conninfo(**params)


@pytest.fixture
def serve(dsn, tmp_path):
    """Запустить службу (lifespan: пул и db.prepare) на своей схеме; клиенты закрываются после теста.

    Хранилище объектов — tmp_path/objects (как у фикстуры store), каталог бэкапов — tmp_path/backups. Клиент —
    программа без имени: ей видно и можно то, что открыл человек (amemo/service/programs.py). page=True — своя
    страница до входа (GET /session даёт ей cookie): агент ещё модель, а пределов программы у неё нет."""
    from starlette.testclient import TestClient

    from amemo import service, settings

    clients = []

    def start(env=None, *, provider=None, routes=(), raise_server_exceptions=True, page=False,
              **explicit) -> TestClient:
        environ = {"AMEMO_DSN": dsn, "HOME": str(tmp_path / "home"), "USER": "ann",
                   "AMEMO_DATA": str(tmp_path / "objects"), "AMEMO_BACKUPS": str(tmp_path / "backups"), **(env or {})}
        app = service.create_app(settings.load(environ, **explicit), provider=provider)
        app.router.routes.extend(routes)
        client = TestClient(app, base_url=SERVICE_URL, raise_server_exceptions=raise_server_exceptions)
        if page:
            client.headers["Sec-Fetch-Site"] = "same-origin"
        client.__enter__()
        clients.append(client)
        return client

    yield start
    for client in reversed(clients):
        client.__exit__(None, None, None)


@pytest.fixture
def store(tmp_path):
    """Хранилище объектов OCFL во временной папке теста (корень создаёт первая копия). Папка документов — та же, что
    у фикстуры docs: личная база файл не копирует, objects.locate читает его там (lit-1)."""
    from amemo.ocfl_store import ObjectStore

    return ObjectStore(tmp_path / "objects", tmp_path / "docs")


@pytest.fixture
def store2(tmp_path):
    """Хранилище объектов второй базы (pg2): другой компьютер, своя папка документов."""
    from amemo.ocfl_store import ObjectStore

    return ObjectStore(tmp_path / "objects2", tmp_path / "docs2")


@pytest.fixture
def schedule_command_recorder(monkeypatch):
    """For tests with an OS command recorder, model successful registration from the managed definitions."""
    from amemo.maintenance import schedule

    def registered(env, platform, name):
        if platform == "windows":
            return schedule._task_file(env, name).is_file()
        return (schedule._systemd_dir(env) / f"{name}.timer").is_file()

    monkeypatch.setattr(schedule, "registration_present", registered)
    monkeypatch.setattr(schedule, "registration_absent", lambda env, platform, name: not registered(env, platform, name))


def pytest_runtest_logreport(report):
    """AMEMO_TEST_RAN=<file>: the id of every test that started (its setup report), one per line, so that CI can
    compare them with the collected ids (tools/check_ran.py). Under pytest-xdist the reports of the workers reach the
    main process, which writes them; the workers do not."""
    path = os.environ.get("AMEMO_TEST_RAN")
    if path and report.when == "setup" and not WORKER:
        with open(path, "a", encoding="utf-8") as ran:
            ran.write(report.nodeid + "\n")
