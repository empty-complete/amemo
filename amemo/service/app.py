"""Приложение Starlette: create_app(settings) — пул соединений, защита и сессия, problem+json, маршруты.

Библиотека синхронная, поэтому обработчики — обычные функции: Starlette зовёт их в пуле потоков, соединение берётся из
psycopg_pool на запрос (autocommit — как db.connect: каждый conn.transaction() — настоящая транзакция). lifespan
открывает пул и готовит базу (db.prepare — миграции, словари, base_id), при остановке закрывает пул. Секрет cookie
человека — новый на каждый запуск службы. Подборки и загрузки старше суток (AMEMO_STATE) и брошенные временные файлы
загрузки (.amemo-upload-*.part в корне AMEMO_DOCS) lifespan удаляет при запуске и затем раз в час фоновой задачей. /mcp — Streamable HTTP сервера MCP (amemo/service/mcp.py): его менеджер сессий
lifespan запускает и останавливает вместе с пулом.

Смысловой поиск включён всегда (embed.keep): фоновая задача через KEEP_START после запуска и затем раз в KEEP_EVERY
досчитывает вектора новых и изменённых записей, а если активной модели нет, а файлы модели на месте, — включает её.
Человеку для этого ничего делать не нужно; AMEMO_BACKEND=none выключает канал, как и раньше.

Обновления (amemo/updates.py): Updater службы — app.state.updates. lifespan завершает переход после перезапуска
(Updater.startup), затем фоновая задача проверяет релизы при старте и раз в CHECK_EVERY (автообновление — там же) и раз
в TICK смотрит, не пора ли перезапуститься: стоит новая версия, нет запросов HTTP IDLE секунд (updates.Activity —
внешний слой приложения) и ни одно соединение пула не занято. Перед os.execv пул закрывается.

Режим команды (amemo/team.py) lifespan узнаёт из базы сразу после её подготовки: app.state.team. В нём файл токенов
не читается (об этом — строка журнала при запуске), служба на адресе не loopback без https в public_url не стартует
(server.team_exposure), а агент человека службы не должен совпадать с агентом участника (иначе права владельца
локальной службы достались бы участнику) — тоже отказ. Без режима команды файл токенов (AMEMO_TOKENS) читается здесь,
при запуске: нет файла или он неверен — служба не стартует.
"""
from __future__ import annotations

import contextlib
import logging
import secrets
import threading
import time

import anyio
from psycopg_pool import ConnectionPool
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import PlainTextResponse
from starlette.routing import Route

from .. import api, db, drafts, embed, identity, lang, speech, team, updates
from ..catalyst import browser as catalyst_browser, dispatch as catalyst_dispatch, recovery as catalyst_recovery
from ..migrate import runs as migrate_runs
from ..ocfl_store import ObjectStore
from ..settings import Settings, SettingsError, load_tokens
from . import access, problems, session, timing
from .capture_work import CaptureWork

API = "/api/v1"
POOL_MIN, POOL_MAX = 1, 8
POOL_TIMEOUT = 5.0        # с; дольше ждать соединения нет смысла — ответ 503
OPEN_TIMEOUT = 10.0       # с; база не ответила при запуске — служба не стартует
SWEEP_EVERY = 3600.0      # с; подборки и загрузки старше суток удаляются при запуске и раз в час
KEEP_START = 15.0         # с после запуска до первого прохода embed.keep: сначала служба открывается и отвечает
KEEP_EVERY = 30.0         # с между проходами, когда всё посчитано: новая запись получает вектор за полминуты
KEEP_IDLE = 600.0         # с, когда считать нечем: канал выключен, нет файлов модели или в базе активна другая модель
log = logging.getLogger("amemo.service")


def create_app(settings: Settings, *, provider: embed.EmbeddingProvider | None = None,
               updater: updates.Updater | None = None, update_loop: bool = True,
               embed_loop: bool = True, catalyst_registry=None) -> Starlette:
    """Служба HTTP по настройкам; provider — эмбеддинги для смыслового канала (None — по AMEMO_BACKEND); updater —
    обновления (None — по виду установки этого процесса), update_loop — фоновая проверка и перезапуск (тесты
    выключают её, чтобы звать шаги сами); embed_loop — фоновое досчитывание векторов (embed.keep)."""
    if not settings.dsn:
        raise SettingsError("the database is not set: set AMEMO_DSN (or dsn in amemo.toml) and run amemo init")

    from . import mcp as mcp_

    endpoint = mcp_.HttpMcp(settings)        # /mcp: менеджер сессий SDK — в lifespan
    updater = updater if updater is not None else updates.Updater(settings)
    activity = updates.Activity()

    @contextlib.asynccontextmanager
    async def lifespan(app: Starlette):
        pool = ConnectionPool(settings.dsn, kwargs={"autocommit": True}, min_size=POOL_MIN, max_size=POOL_MAX,
                              open=False, timeout=POOL_TIMEOUT, check=ConnectionPool.check_connection,
                              name="amemo", configure=db.configure)
        app.state.base_id = await anyio.to_thread.run_sync(_open, pool, settings.agent)
        try:
            await anyio.to_thread.run_sync(_access_mode, app, pool)
        except BaseException:
            await anyio.to_thread.run_sync(pool.close)
            raise
        app.state.catalyst_owner = f"{app.state.base_id}/{settings.agent}"
        app.state.pool = pool
        await anyio.to_thread.run_sync(_cloud, app)
        if app.state.cloud is not None:        # помощник публичного адреса: запускает только нажатие человека
            from .gate import Gate
            app.state.gate = Gate.default(settings.state / "gate")
            app.state.gate_lock = anyio.Lock()
        # фоновые переносы (amemo.migrate.runs): соединение пула на весь перенос, остановка — до закрытия пула
        app.state.migrations = migrate_runs.Runs(settings.state, connect=pool.connection, store=app.state.store,
                                                 docs=lambda: app.state.settings.docs)
        updater.before_restart = pool.close
        updater.idle = lambda: activity.quiet_for(updates.IDLE) and updates.pool_idle(pool)
        updater.free = lambda: activity.inflight == 0 and updates.pool_idle(pool)
        updater.before_install = lambda: _snapshot_ui(app, updater)
        catalyst_recovery.start_session()
        catalyst_browser.start_trial()          # dynamic pages: known before the first research form
        capture_work = CaptureWork(app)
        app.state.capture_work = capture_work
        try:
            await anyio.to_thread.run_sync(_sweep, settings)
            await anyio.to_thread.run_sync(_updates_startup, updater)
            await anyio.to_thread.run_sync(_preload, app)
            if app.state.tokens is None and not app.state.team:   # drafts belong to the person of the local service
                await anyio.to_thread.run_sync(_deliver_drafts, app)
            if not app.state.team:      # Каталист на сервере команды выключен: связыватель после записи не будится
                capture_work.start()
            async with endpoint.run(app), anyio.create_task_group() as tasks:
                tasks.start_soon(_sweeper, app, pool if app.state.team else None)
                # the channel of who edits («Сейчас»): the check of the server's hub, or the readers of the relay
                tasks.start_soon(http_live.watch if app.state.team else http_live.relay_sweeper, app)
                if update_loop:
                    tasks.start_soon(_updates, updater)
                if embed_loop:
                    tasks.start_soon(_embeddings, app)
                if not app.state.team:      # сервер команды не подключает кристаллы: обмен — у участника
                    tasks.start_soon(_sync_loop, app)
                    if app.state.tokens is None:
                        tasks.start_soon(catalyst_recovery.watch_external, app)
                        for _ in range(4):
                            tasks.start_soon(catalyst_recovery.work, app)
                if app.state.cloud is not None:
                    tasks.start_soon(_cloud_sweeper, app)
                    listener = app.state.cloud_listener
                    if listener is not None:
                        listener.task_group = tasks
                        if app.state.cloud.enabled:
                            await listener.ensure()
                    await http_cloud.resume(app)
                    tasks.start_soon(http_cloud.watch, app)
                try:
                    yield
                finally:
                    tasks.cancel_scope.cancel()
        finally:
            app.state.closing = True                  # выход помощника при остановке службы — не отказ: доступ остаётся
            app.state.live.stop()                     # streams end with end: stopped before the pool closes
            await anyio.to_thread.run_sync(app.state.relay.stop)
            if app.state.gate is not None:
                await anyio.to_thread.run_sync(app.state.gate.stop)
            if not app.state.team and app.state.tokens is None:
                await anyio.to_thread.run_sync(catalyst_recovery.close_session, app)
            if capture_work.thread.is_alive():
                await anyio.to_thread.run_sync(capture_work.close)
            await anyio.to_thread.run_sync(app.state.migrations.close)
            await anyio.to_thread.run_sync(pool.close)

    from . import http_add, http_documents, http_research
    from . import http_identity
    from . import http_catalyst_team
    from . import http_catalyst_jobs, http_catalyst_memory, http_catalyst_policy, http_dialogue, http_ontology, http_revision
    from . import http_chat, http_cloud, http_connections, http_derived, http_enrichment, http_speech, http_sync, http_team, http_v1, http_versions, maintenance_http, ui  # маршруты зовут connection() отсюда: импорт — после того, как модуль готов
    from . import http_live, live_relay
    from .. import live as live_

    app = Starlette(
        routes=[Route("/health", health, methods=["GET"]), *http_v1.ROUTES, *http_catalyst_policy.ROUTES, *http_catalyst_memory.ROUTES, *http_chat.ROUTES, *http_catalyst_jobs.ROUTES, *http_dialogue.ROUTES, *http_ontology.ROUTES, *http_derived.ROUTES, *http_enrichment.ROUTES, *http_speech.ROUTES, *http_connections.ROUTES, *maintenance_http.ROUTES, *http_team.ROUTES, *http_sync.ROUTES, *http_versions.ROUTES, *http_cloud.ROUTES,
                *http_add.ROUTES, *http_documents.ROUTES, *http_research.ROUTES, *http_catalyst_team.ROUTES, *http_revision.ROUTES, *http_identity.ROUTES, *http_live.ROUTES,
                Route(session.MCP, endpoint, methods=["GET", "POST", "DELETE"]), *ui.ROUTES],
        middleware=[Middleware(timing.Middleware),
                    Middleware(updates.Track, activity=activity),
                    Middleware(session.Guard, settings=settings, secret=secrets.token_urlsafe(32))],
        exception_handlers=problems.HANDLERS,
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.speech = speech.Speech(settings.state)
    app.state.provider = provider
    app.state.provider_lock = threading.Lock()
    app.state.provider_chosen = provider is not None
    app.state.store = ObjectStore(settings.data, settings.docs)      # только чтение копий: корень создаёт первая запись файла
    app.state.catalyst_registry = catalyst_registry or catalyst_dispatch.default_registry(store=app.state.store)
    app.state.base_id = None
    app.state.ui_root = None                          # lifespan запоминает корень сборки /ui (_preload)
    app.state.mcp = endpoint                          # /mcp: его runtime (задачи клиентов без сессии)
    app.state.updates = updater
    app.state.activity = activity
    app.state.team = False                            # lifespan: режим команды по базе (_access_mode)
    app.state.tokens = None
    app.state.team_probe = None
    app.state.limits = access.Limits()
    app.state.refusals = access.RefusalBook()
    app.state.cloud = None                            # lifespan: настройка доступа из облака у личной службы (_cloud)
    app.state.cloud_limits = http_cloud.limits()
    http_cloud.redact_access_log()                    # ручка страницы ожидания входа — не в журнал обращений
    http_live.quiet_access_log()                      # строки канала /api/v1/live — не в журнал обращений
    app.state.live = live_.Hub()                      # сервер команды: память канала «сейчас» (amemo/live.py)
    app.state.relay = live_relay.Relay(app)           # своя служба: читатели серверов и вкладки канала
    app.state.cloud_listener = None                   # server.listen: облачный порт (CloudListener), в тестах — нет
    app.state.gate = None                             # lifespan: помощник публичного адреса (gate.Gate) у личной службы
    app.state.cloud_failure = None                    # почему доступ из облака не включился или выключился (одна фраза)
    app.state.gate_since = None                       # когда помощник дал адрес (проверка снаружи — до CHECK_WINDOW)
    app.state.gate_checked = 0.0
    app.state.gate_checked_done = False               # проверка адреса помощника снаружи закончена (прошла или время вышло)
    app.state.gate_note = None                        # заметка к включённому адресу: проверка с этого компьютера не прошла
    app.state.closing = False                         # lifespan: служба останавливается (sync() помощника молчит)
    app.state.gate_wanted = False                     # помощник должен работать (нажатие или перезапуск с включённым доступом)
    app.state.gate_attempts = 0                       # подряд неудачных запусков помощника (BACKOFF)
    app.state.gate_retry_at = 0.0                     # не раньше этого времени (anyio) — новая попытка запуска
    app.state.gate_ever_ready = False                 # адрес помощника уже работал (после нажатия или до перезапуска)
    app.state.gate_started = 0.0                      # когда человек нажал кнопку (вход в Tailscale — до PENDING_LIMIT)
    app.state.gate_starting = False                   # start() записывает нажатие: sync() ждёт (ревью R17)
    app.state.gate_problem = None                     # почему помощник сейчас не работает, а доступ включён
    app.state.port_tried = 0.0                        # когда служба последний раз пробовала занять облачный порт
    return app


def _access_mode(app: Starlette, pool: ConnectionPool) -> None:
    """Вход службы по базе: режим команды или файл токенов (AMEMO_TOKENS) или локальная служба."""
    from .server import team_exposure

    settings = app.state.settings
    with pool.connection() as conn:
        on = team.initialised(conn)
        clash = on and team.owner_clash(conn, settings.agent)
    if clash:
        raise SettingsError(f"the person of the service {settings.agent} is also a member of the team: set AMEMO_AGENT "
                            f"to another person:<name> — a member must not get the rights of the local owner")
    app.state.team = on
    if on:
        team_exposure(settings)
        if settings.tokens is not None:
            log.warning("team mode: the tokens file %s is not read — members sign in with their own tokens",
                        settings.tokens)
        log.info("team mode: members sign in with tokens from invitations (amemo team)")
        return
    app.state.tokens = load_tokens(settings.tokens) if settings.tokens is not None else None
    app.state.team_probe = TeamProbe(pool)


def _cloud(app: Starlette) -> None:
    """Доступ из облачных чатов — только у личной службы на этой машине: адрес loopback, без файла токенов, не сервер
    команды (точка входа одна — локальный amemo). Иначе app.state.cloud = None: адреса OAuth и /api/v1/cloud-access
    не отвечают."""
    from .. import oauth
    from .server import loopback

    settings = app.state.settings
    if app.state.team or app.state.tokens is not None or not loopback(settings.host):
        app.state.cloud = None
        return
    with app.state.pool.connection() as conn:
        app.state.cloud = oauth.state(conn)
    if app.state.cloud.enabled:
        log.info("cloud access is on: %s", app.state.cloud.public_url or "no public address yet")


CLOUD_SWEEP = 300.0     # с между чистками доступа из облака: незанятые клиенты живут не дольше oauth.CLIENT_TTL + это


async def _cloud_sweeper(app: Starlette) -> None:
    """Истёкшие токены и запросы входа — раз в SWEEP_EVERY; сбой не роняет службу."""
    from .. import oauth

    def prune() -> None:
        try:
            with app.state.pool.connection() as conn:
                oauth.prune(conn)
        except Exception as e:                            # noqa: BLE001
            log.warning("expired cloud sign-ins are not pruned: %s", type(e).__name__)

    while True:
        await anyio.to_thread.run_sync(prune)
        await anyio.sleep(CLOUD_SWEEP)


class TeamProbe:
    """Не включили ли режим команды, пока служба без него работает: сверка с базой не чаще раза в every с;
    включён — навсегда True (Guard отвечает 503 team_restart)."""

    def __init__(self, pool, every: float = session.TEAM_PROBE, clock=time.monotonic) -> None:
        self.pool, self.every, self.clock = pool, every, clock
        self.on, self.next = False, clock()             # первая сверка — на первом же запросе

    async def __call__(self) -> bool:
        if self.on or self.clock() < self.next:
            return self.on
        self.next = self.clock() + self.every
        self.on = await anyio.to_thread.run_sync(self._check)
        return self.on

    def _check(self) -> bool:
        try:
            with self.pool.connection() as conn:
                return team.initialised(conn)
        except Exception:                       # noqa: BLE001 — база недоступна: ответит сам запрос
            return False


def _open(pool: ConnectionPool, owner: str) -> str | None:
    """Открыть пул и подготовить базу; base_id — для журнала запросов (база не меняет его, пока служба жива)."""
    pool.open(wait=True, timeout=OPEN_TIMEOUT)
    try:
        with pool.connection() as conn:
            db.prepare(conn, owner=owner)
            row = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
    except BaseException:
        pool.close()
        raise
    return row[0] if row else None


def _sweep(settings: Settings) -> None:
    """Подборки и загрузки старше суток — долой (api.bundle_sweep); сбой диска не роняет службу."""
    try:
        removed = api.bundle_sweep(settings.state)
    except OSError as e:
        log.warning("bundles in %s are not cleaned up: %s", settings.state, e)
        removed = 0
    if removed:
        log.info("removed bundles and uploads older than a day: %d", removed)
    try:
        parts = api.object_upload_sweep(settings.docs)
    except OSError as e:
        log.warning("temporary upload files in the documents folder are not cleaned up: %s", e)
        return
    if parts:
        log.info("removed abandoned temporary upload files in the documents folder: %d", parts)


def _deliver_drafts(app: Starlette) -> None:
    """Quick-capture drafts left on the device (a stopped service, a crash, a lost response, the shell's offline
    screen) go to the base once, as the person of the local service (amemo/drafts.py). A failure is logged and the
    files stay for the next start: it never stops the service."""
    settings = app.state.settings
    try:
        with app.state.pool.connection() as conn:
            drafts.bind(settings.state, app.state.base_id)
            report = drafts.deliver(conn, app.state.store, settings.docs, settings.state, agent=settings.agent,
                                    vault=app.state.base_id)
    except Exception as e:                                # noqa: BLE001 — start-up survives a failed delivery
        log.warning("drafts in %s are not delivered: %s: %s", drafts.folder(settings.state), type(e).__name__, e)
        return
    if report["delivered"] or report["held"] or report["failed"]:
        log.info("drafts: delivered %d, kept private %d, failed %d %s", len(report["delivered"]),
                 len(report["held"]), len(report["failed"]), report["failed"] or "")


async def _sweeper(app: Starlette, team_pool=None) -> None:
    while True:
        await anyio.sleep(SWEEP_EVERY)
        # настройки, какие они сейчас: папку документов меняют в настройках без перезапуска (M16)
        await anyio.to_thread.run_sync(_sweep, app.state.settings)
        if team_pool is not None:
            await anyio.to_thread.run_sync(_prune_refusals, team_pool)


def _prune_refusals(pool) -> None:
    """Сервер команды: старые строки отказов журнала доступа — долой (team.prune_refusals); сбой не роняет службу."""
    try:
        with pool.connection() as conn:
            removed = team.prune_refusals(conn)
    except Exception as e:                                # noqa: BLE001
        log.warning("refused sign-ins in the access log are not pruned: %s: %s", type(e).__name__, e)
        return
    if removed:
        log.info("access log: removed old refused sign-ins and joins: %d", removed)


SYNC_EVERY = 30.0          # с: обмен подключённых командных кристаллов (спецификация синхронизации)
SYNC_MAX = 900.0           # с: пауза после сбоев растёт вдвое до этого предела
SYNC_WAKE_GAP = 5.0        # с: своя запись будит обмен (sync.WAKE), но не чаще, чем раз в столько
SYNC_WAKE_STEP = 0.5       # с: как часто пауза смотрит, не разбудили ли её


def sync_delay(failures: int) -> float:
    """Пауза до следующего обмена: 30 с, после сбоев подряд — 60, 120, … до 15 минут."""
    return min(SYNC_EVERY * (2 ** min(failures, 10)), SYNC_MAX)


async def _sync_loop(app: Starlette) -> None:
    """The background exchange («Кристаллы», «Обмен отдельной задачей»): every connection with sync on has a task of
    its own with its own pause (sync_delay after failures), so a silent server holds back no other; at most
    limits.SYNC_AT_ONCE exchange at once (8 connections in the pool). The list of connections is read at start, after
    an own write and every SYNC_EVERY seconds; a task whose connection is gone or waits for the person ends. Stopping
    the service cancels the pauses; a started exchange (in its thread) finishes its own transaction."""
    from .. import limits
    running: set[str] = set()
    limiter = anyio.CapacityLimiter(limits.SYNC_AT_ONCE)
    async with anyio.create_task_group() as tasks:
        while True:
            try:
                names = await anyio.to_thread.run_sync(_sync_names, app)
            except Exception as e:                        # noqa: BLE001 — обмен не роняет службу
                log.warning("team crystal exchange: the list failed: %s: %s", type(e).__name__, e)
                names = []
            for name in names:
                if name not in running:
                    running.add(name)
                    tasks.start_soon(_server_loop, app, name, limiter, running)
            await sync_pause(SYNC_EVERY)
            from .. import sync
            for name in running:                  # an own write without a connection named: every task goes soon
                sync.look(name)


async def _server_loop(app: Starlette, name: str, limiter, running: set) -> None:
    """The exchange of one connection: exchange, pause (shorter when look or an own write wakes it), again."""
    from .. import sync
    failures = 0
    try:
        while True:
            sync.LOOK.setdefault(name, threading.Event()).clear()   # a look during this exchange wakes the next one
            async with limiter:
                ok = await anyio.to_thread.run_sync(_sync_server, app, name)
            if ok is None:
                return
            failures = 0 if ok else failures + 1
            await sync_pause(sync_delay(failures), name)
    finally:
        running.discard(name)


async def sync_pause(delay: float, name: str | None = None) -> None:
    """The pause between exchanges: delay, or less when woken — never before SYNC_WAKE_GAP after the last exchange.
    Without a name (the list of connections) an own write wakes it (sync.WAKE); with one, the look of the channel or
    an own write into that connection (sync.LOOK)."""
    from .. import sync
    waited = 0.0
    look = sync.LOOK.get(name) if name is not None else None
    while waited < delay:
        step = min(SYNC_WAKE_STEP, delay - waited)
        await anyio.sleep(step)
        waited += step
        if waited >= SYNC_WAKE_GAP and (look.is_set() if look is not None else sync.WAKE.is_set()):
            if look is None:
                sync.WAKE.clear()
            return


def _sync_names(app: Starlette) -> list[str]:
    """The connections the background exchange serves now (sync.exchange_all reads the same)."""
    from .. import sync
    with app.state.pool.connection() as conn:
        if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is None:
            return []
        return [r[0] for r in conn.execute(
            "SELECT name FROM remote WHERE sync AND (sync_state IS NULL OR sync_state <> ALL(%s)) ORDER BY name",
            (list(sync.STOPPED),)).fetchall()]


def _sync_server(app: Starlette, name: str) -> bool | None:
    """One exchange of one connection on a connection of its own: True, False after a failure, None when the
    connection is gone or waits for the person (its task ends; the list starts it again when it is back)."""
    from .. import sync
    with app.state.pool.connection() as conn:
        row = conn.execute("SELECT sync, sync_state FROM remote WHERE name = %s", (name,)).fetchone()
        if row is None or not row[0] or row[1] in sync.STOPPED:
            return None
        if name in sync.BUSY:                         # «обменяться сейчас» or the first exchange is running
            return True
        try:
            sync.exchange(conn, name, store=app.state.store)
            return True
        except sync.SyncError as e:
            log.info("sync %s: %s (%s)", name, e, e.state)
            return None if e.state in sync.STOPPED else False
        except Exception as e:                        # noqa: BLE001 — обмен одного кристалла не мешает другим
            log.warning("sync %s: %s: %s", name, type(e).__name__, e)
            try:
                if not conn.autocommit:
                    conn.rollback()
                rid = conn.execute("SELECT id FROM remote WHERE name = %s", (name,)).fetchone()
                if rid:
                    sync.set_state(conn, rid[0], "conflict", f"{type(e).__name__}: {e}")
            except Exception:                         # noqa: BLE001
                pass
            return False


async def _embeddings(app: Starlette) -> None:
    """Смысловой поиск включён всегда: проходы embed.keep, пока служба жива."""
    await anyio.sleep(KEEP_START)
    while True:
        delay = await anyio.to_thread.run_sync(_keep_embeddings, app, abandon_on_cancel=True)
        # «Смысловой поиск» включили в настройках — следующий проход сразу, а не через KEEP_IDLE (M8)
        app.state.embed_wake = anyio.Event()
        with anyio.move_on_after(delay):
            await app.state.embed_wake.wait()


def _keep_embeddings(app) -> float:
    """Один проход embed.keep; ответ — через сколько секунд следующий: сразу, пока остаются документы без вектора,
    KEEP_EVERY, когда всё посчитано, KEEP_IDLE, когда считать нечем. Сбой базы или модели службу не роняет."""
    try:
        with app.state.pool.connection() as conn:
            kept = embed.keep(conn, choose_provider(app.state))
    except Exception as e:                                # noqa: BLE001 — фоновая задача переживает любой сбой прохода
        log.warning("semantic search vectors are not caught up: %s: %s", type(e).__name__, e)
        return KEEP_EVERY
    app.state.embed_kept = kept                         # последний проход — для строки «Смысловой поиск» (doc_settings)
    if kept["embedded"]:
        log.info("semantic search: vectors computed %d, left %d (%s)",
                 kept["embedded"], kept["missing"], kept["state"])
    if kept["state"] in ("off", "unavailable", "foreign"):
        return KEEP_IDLE
    return 0.0 if kept["embedded"] and kept["missing"] else KEEP_EVERY


def _preload(app: Starlette) -> None:
    """Весь код пакета — в память при старте (updates.preload), корень сборки /ui — запомнить: обновление заменит
    файлы на диске, а до перезапуска служба работает на прежнем коде и отдаёт прежнюю сборку."""
    from . import problems as problems_, ui

    for name, why in updates.preload():
        log.warning("the module %s was not imported ahead: %s", name, why)
    try:
        app.state.ui_root = ui.static_root()
    except problems_.Problem:
        app.state.ui_root = None              # веба нет: /ui ответит 404 с подсказкой, как раньше


def _snapshot_ui(app: Starlette, updater: updates.Updater) -> None:
    """Перед установкой на место: копия текущей сборки /ui в AMEMO_STATE/updates/ui-<версия> — её служба и отдаёт
    до перезапуска (файлы пакета заменит новая версия)."""
    from . import ui

    root = app.state.ui_root
    if root is None:
        return
    target = updater.root / updates.VENVS / f"ui-{updater.current}"
    if target.is_symlink():
        return
    app.state.ui_root = ui.snapshot(root, target)


def _updates_startup(updater: updates.Updater) -> None:
    try:
        updater.startup()
    except OSError as e:                         # AMEMO_STATE не пишется — служба работает и без обновлений
        log.warning("the update state in %s is not written: %s", updater.root, e)


async def _updates(updater: updates.Updater) -> None:
    """Проверка релизов при старте и раз в CHECK_EVERY (с автообновлением), раз в TICK — перезапуск в простое.
    Сбой шага не роняет службу: он в журнале, следующий — по расписанию."""
    next_check = 0.0
    while True:
        try:
            if updater.clock() >= next_check:
                next_check = updater.clock() + updates.CHECK_EVERY
                await anyio.to_thread.run_sync(updater.scheduled, abandon_on_cancel=True)
            await anyio.to_thread.run_sync(updater.watch, updater.idle, updater.free, abandon_on_cancel=True)
        except Exception:  # noqa: BLE001
            log.exception("updates: the step failed")
        await anyio.sleep(updates.TICK)


@contextlib.contextmanager
def connection(request: Request):
    """Соединение из пула службы на время запроса: with connection(request) as conn. На то же время — язык вызова
    по Accept-Language (amemo.lang.using): подписи ответов операций api — на нём, с заменой на другой слот, — и
    владелец вызова (amemo.identity.using, owner): для кого пишет модель этого запроса."""
    language = lang.from_header(request.headers.get("accept-language"))
    with contextlib.ExitStack() as stack:
        with timing.phase("pool"):                # ожидание соединения пула — отдельная фаза журнала медленных запросов
            conn = stack.enter_context(request.app.state.pool.connection())
        stack.enter_context(lang.using(language))
        stack.enter_context(identity.using(owner(request)))
        principal = getattr(request.state, "run_principal", None)
        if principal is not None:
            from ..catalyst.scope import run_operation
            stack.enter_context(run_operation(conn, request.app.state.settings.agent, principal.run_id))
        yield conn


def owner(request: Request) -> str | None:
    """Для кого пишет модель запроса (amemo.identity) — его решил session.Guard: в локальной службе — человек службы
    (Settings.agent), на сервере команды — человек участника, по токену общей службы или ключу прогона — никто."""
    return getattr(request.state, "owner", None)


def provider(request: Request) -> embed.EmbeddingProvider | None:
    """provider смыслового канала: явный из create_app или один на запуск службы по AMEMO_BACKEND — выбирается при
    первом поиске под замком, поэтому модель fastembed грузится один раз, а не на каждый запрос. AMEMO_BACKEND=none
    рецепты проверяют сами при каждом вызове; неизвестный AMEMO_BACKEND — None, рецепт назовёт причину."""
    return choose_provider(request.app.state)


def choose_provider(state) -> embed.EmbeddingProvider | None:
    """provider по состоянию приложения (app.state): то же, что provider(request), — для /mcp, у которого запроса
    Starlette в руках нет."""
    if not state.provider_chosen:
        with state.provider_lock:
            if not state.provider_chosen:
                try:
                    state.provider = embed.get_provider(None)
                except embed.EmbeddingError:
                    state.provider = None
                state.provider_chosen = True
    return state.provider


def health(request: Request) -> PlainTextResponse:
    with connection(request) as conn:            # база недоступна — 503, а не «ok»
        conn.execute("SELECT 1")
    return PlainTextResponse("ok")
