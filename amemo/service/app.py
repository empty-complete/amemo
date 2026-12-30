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
from uuid import UUID

import anyio
from psycopg_pool import ConnectionPool
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import PlainTextResponse
from starlette.routing import Route

from .. import api, autobackup, db, drafts, embed, identity, lang, rights, speech, team, updates
from ..catalyst import browser as catalyst_browser, dispatch as catalyst_dispatch, recovery as catalyst_recovery
from ..migrate import runs as migrate_runs
from ..ocfl_store import ObjectStore
from ..settings import Settings, SettingsError, load_tokens
from . import access, problems, session, timing
from .capture_work import CaptureWork
from .notes_work import NotesWork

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
        from ..agents import own_model

        app.state.own_model_checks = own_model.Checks()
        pool = ConnectionPool(settings.dsn, kwargs={"autocommit": True}, min_size=POOL_MIN, max_size=POOL_MAX,
                              open=False, timeout=POOL_TIMEOUT, check=ConnectionPool.check_connection,
                              name="amemo", configure=db.configure, reset=rights.forget)
        app.state.base_id = await anyio.to_thread.run_sync(_open, pool, settings.agent)
        try:
            await anyio.to_thread.run_sync(_access_mode, app, pool)
        except BaseException:
            await anyio.to_thread.run_sync(pool.close)
            raise
        base = str(UUID(str(app.state.base_id)))
        app.state.catalyst_registry.chat_files = settings.state / "chat-files" / base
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
        # автобэкап: копия ждёт установку обновления и перенос заметок, обновление — копию (amemo/autobackup.py)
        backup = autobackup.Autobackup(
            lambda: app.state.settings, app.state.base_id,
            held_back=lambda: updater.status()["state"] in ("installing", "restarting") or app.state.migrations.busy())
        app.state.autobackup = backup

        def before_restart() -> None:             # копия, начатая после последнего взгляда, кончается до os.execv
            backup.close()
            pool.close()

        updater.before_restart = before_restart
        updater.idle = lambda: activity.quiet_for(updates.IDLE) and updates.pool_idle(pool) and not backup.busy()
        updater.free = lambda: activity.inflight == 0 and updates.pool_idle(pool) and not backup.busy()
        updater.before_install = lambda: _snapshot_ui(app, updater)
        catalyst_recovery.start_session()
        catalyst_browser.start_trial()          # dynamic pages: known before the first research form
        capture_work = CaptureWork(app)
        app.state.capture_work = capture_work
        notes_work = NotesWork(app)
        try:
            await anyio.to_thread.run_sync(_sweep, settings)
            await anyio.to_thread.run_sync(_chat_sweep, app)
            if not app.state.team:      # работа со счётом, которую прервал перезапуск, ждёт «Продолжить» (lit-7)
                await anyio.to_thread.run_sync(_jobs_interrupted, pool)
            await anyio.to_thread.run_sync(_updates_startup, updater)
            await anyio.to_thread.run_sync(_preload, app)
            if app.state.tokens is None and not app.state.team:   # drafts belong to the person of the local service
                await anyio.to_thread.run_sync(_deliver_drafts, app)
            if not app.state.team:      # Каталист на сервере команды выключен: связыватель после записи не будится
                capture_work.start()
                if app.state.tokens is None:        # автобэкап и просьбы в записях — только у человека своей службы
                    backup.start()
                    notes_work.start()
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
                    tasks.start_soon(_tidy_counts, app)
                    tasks.start_soon(_doc_jobs, app)
                    tasks.start_soon(anyio.to_thread.run_sync, _copies_noted, app)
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
            await anyio.to_thread.run_sync(backup.close)      # первым: приложение ждёт службу 8 с и убивает её
            app.state.live.stop()                     # streams end with end: stopped before the pool closes
            await anyio.to_thread.run_sync(app.state.relay.stop)
            if app.state.gate is not None:
                await anyio.to_thread.run_sync(app.state.gate.stop)
            if not app.state.team and app.state.tokens is None:
                await anyio.to_thread.run_sync(catalyst_recovery.close_session, app)
            for worker in (capture_work, notes_work):
                if worker.thread.is_alive():
                    await anyio.to_thread.run_sync(worker.close)
            await anyio.to_thread.run_sync(app.state.migrations.close)
            await anyio.to_thread.run_sync(pool.close)

    from . import http_add, http_autobackup, http_card_files, http_cards, http_care, http_copies, http_documents, http_exchange, http_fill, http_find, http_held, http_highlights, http_jobs, http_lookup, http_page_text, http_pictures, http_references, http_requests, http_research, http_styles, http_zotero
    from . import http_find_all, http_identity, http_people
    from . import http_catalyst_team
    from . import http_catalyst_jobs, http_catalyst_memory, http_catalyst_policy, http_catalyst_usage, http_dialogue
    from . import http_notices, http_ontology, http_revision, http_rights, http_spoken
    from . import http_about, http_asks, http_chat, http_far, http_cloud, http_connections, http_derived, http_enrichment, http_speech, http_sync, http_team, http_v1, http_versions, maintenance_http, ui  # маршруты зовут connection() отсюда: импорт — после того, как модуль готов
    from . import http_live, http_needs, http_notes, http_run, live_relay
    from .. import live as live_

    app = Starlette(
        routes=[Route("/health", health, methods=["GET"]), *http_v1.ROUTES, *http_catalyst_policy.ROUTES, *http_catalyst_memory.ROUTES, *http_chat.ROUTES, *http_catalyst_jobs.ROUTES, *http_dialogue.ROUTES, *http_ontology.ROUTES, *http_derived.ROUTES, *http_enrichment.ROUTES, *http_speech.ROUTES, *http_connections.ROUTES, *maintenance_http.ROUTES, *http_team.ROUTES, *http_sync.ROUTES, *http_versions.ROUTES, *http_cloud.ROUTES, *http_about.ROUTES, *http_far.ROUTES, *http_asks.ROUTES,
                *http_add.ROUTES, *http_autobackup.ROUTES, *http_copies.ROUTES, *http_find.ROUTES, *http_find_all.ROUTES, *http_held.ROUTES, *http_jobs.ROUTES, *http_page_text.ROUTES, *http_pictures.ROUTES, *http_documents.ROUTES, *http_research.ROUTES, *http_catalyst_team.ROUTES, *http_revision.ROUTES, *http_identity.ROUTES, *http_people.ROUTES, *http_cards.ROUTES, *http_care.ROUTES, *http_card_files.ROUTES, *http_live.ROUTES, *http_zotero.ROUTES, *http_highlights.ROUTES, *http_references.ROUTES, *http_lookup.ROUTES, *http_styles.ROUTES, *http_requests.ROUTES, *http_exchange.ROUTES, *http_fill.ROUTES, *http_needs.ROUTES, *http_notes.ROUTES,
                *http_run.ROUTES, *http_spoken.ROUTES,
                *http_catalyst_usage.ROUTES, *http_notices.ROUTES, *http_rights.ROUTES, Route(session.MCP, endpoint, methods=["GET", "POST", "DELETE"]), *ui.ROUTES],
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
    from .. import held as held_, places as places_
    held_.configure(settings.state)                   # придержанные байты файлов без пути (lit-8): папка состояния
    from .. import pictures as pictures_, view_cache as view_cache_
    view_cache_.configure(settings.state)             # кэш просмотра файлов облачного кристалла (lit-31)
    pictures_.configure(settings.state)               # картинки по адресу из текста записей
    places_.AMEMO_ROOTS[:] = [p for p in (settings.data, settings.state) if p is not None]
    places_.DOCS_ROOTS[:] = [settings.docs] if settings.docs is not None else []
    app.state.catalyst_registry = catalyst_registry or catalyst_dispatch.default_registry(store=app.state.store)
    app.state.base_id = None
    app.state.ui_root = None                          # lifespan запоминает корень сборки /ui (_preload)
    app.state.mcp = endpoint                          # /mcp: его runtime (задачи клиентов без сессии)
    app.state.updates = updater
    app.state.activity = activity
    app.state.autobackup = None                       # lifespan: часы и копии автобэкапа (amemo/autobackup.py)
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
    app.state.run = http_run.Waiting()                # своя служба: нажатые страницы со скриптами ждут свою рамку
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


def _chat_sweep(app):
    from ..agents import chat_files
    root = app.state.catalyst_registry.chat_files
    if not app.state.team:
        try:
            if not root.is_dir():
                return
            with app.state.pool.connection() as conn:
                chat_files.sweep(conn, root)
        except Exception:
            log.warning("chat attachments could not be cleaned up")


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
    screen) go to the base once, as the person of the local service (amemo/drafts.py); a text still being typed stays a
    draft. A failure is logged and the files stay for the next start: it never stops the service."""
    settings = app.state.settings
    from .. import keyfile, person_keys
    person_keys.set_home(settings.state)                 # ключи уходят серверам только из своей службы (net-6)
    try:
        keyfile.door(settings.state)                     # дверь готова до первого вопроса приложения (N5B-ACC-1)
        keyfile.desktop_word(settings.state)             # и слово: с ним приложение слушает страницу (http_run)
    except keyfile.KeyfileError:
        log.warning("the door of the keys folder cannot be written; key windows answer 403 there")
    try:
        with app.state.pool.connection() as conn:
            drafts.bind(settings.state, app.state.base_id)
            report = drafts.deliver(conn, app.state.store, settings.docs, settings.state, agent=settings.agent,
                                    vault=app.state.base_id)
    except Exception as e:                                # noqa: BLE001 — start-up survives a failed delivery
        log.warning("drafts in %s are not delivered: %s: %s", drafts.folder(settings.state), type(e).__name__, e)
        return
    if report["delivered"] or report["held"] or report["failed"]:
        log.info("drafts: delivered %d, kept %d, failed %d %s", len(report["delivered"]),
                 len(report["held"]), len(report["failed"]), report["failed"] or "")


async def _sweeper(app: Starlette, team_pool=None) -> None:
    while True:
        await anyio.sleep(SWEEP_EVERY)
        # настройки, какие они сейчас: папку документов меняют в настройках без перезапуска (M16)
        await anyio.to_thread.run_sync(_sweep, app.state.settings)
        await anyio.to_thread.run_sync(_chat_sweep, app)
        if team_pool is not None:
            await anyio.to_thread.run_sync(_prune_refusals, team_pool)
            await anyio.to_thread.run_sync(_accept_ids, team_pool)


def _prune_refusals(pool) -> None:
    """Сервер команды: старые строки отказов журнала доступа — долой (team.prune_refusals); сбой не роняет службу."""
    try:
        with pool.connection() as conn:
            removed = team.prune_refusals(conn)
            from .. import asks
            removed += asks.prune(conn)       # requests of 30 days and more (asks-pair-2)
    except Exception as e:                                # noqa: BLE001
        log.warning("refused sign-ins in the access log are not pruned: %s: %s", type(e).__name__, e)
        return
    if removed:
        log.info("access log: removed old refused sign-ins and joins: %d", removed)


_IDS_CHECKED = [0.0]


def _accept_ids(pool) -> None:
    """Сервер команды, раз в час: первые id, ждущие limits.ID_AUTO_DAYS дней, — приняты (person_keys.accept_by_time,
    net-6); сбой не роняет службу."""
    import time

    from .. import limits, person_keys, sync_docs
    if time.monotonic() - _IDS_CHECKED[0] < limits.KEYS_CHECK_EVERY and _IDS_CHECKED[0]:
        return
    _IDS_CHECKED[0] = time.monotonic()
    try:
        with pool.connection() as conn:
            if conn.execute("SELECT to_regclass('person_key')").fetchone()[0] is None:
                return
            done = person_keys.accept_by_time(conn, sync_docs.team_crystal(conn))
    except Exception as e:                                # noqa: BLE001
        log.warning("waiting ids are not checked: %s: %s", type(e).__name__, e)
        return
    if done:
        log.info("ids accepted by time: %d", done)


SYNC_EVERY = 30.0          # с: обмен подключённых командных кристаллов (спецификация синхронизации)
SYNC_MAX = 900.0           # с: пауза после сбоев растёт вдвое до этого предела
SYNC_WAKE_GAP = 5.0        # с: своя запись будит обмен (sync.WAKE), но не чаще, чем раз в столько
SYNC_WAKE_STEP = 0.5       # с: как часто пауза смотрит, не разбудили ли её


def sync_delay(failures: int) -> float:
    """Пауза до следующего обмена: 30 с, после сбоев подряд — 60, 120, … до 15 минут."""
    return min(SYNC_EVERY * (2 ** min(failures, 10)), SYNC_MAX)


JOBS_IDLE = 1.0            # секунд между проверками, пока работ со счётом нет
JOBS_BUDGET = 0.5          # секунд шагов подряд: служба отвечает, пока папка читается (lit-7)


def _copies_noted(app: Starlette) -> None:
    """Прежние копии в хранилище → строки object_copy (origin before, lit-10a): один раз, после запуска. Сбой не
    роняет службу: пока строк нет, objects.had_copies смотрит хранилище, как раньше."""
    from .. import copies
    try:
        with app.state.pool.connection() as conn:
            noted = copies.note_existing(conn, app.state.store)
    except Exception as e:                                # noqa: BLE001
        log.warning("earlier copies are not noted: %s: %s", type(e).__name__, e)
        return
    if noted:
        log.info("earlier copies noted: %d", noted)


def _jobs_interrupted(pool) -> None:
    from .. import doc_jobs
    with pool.connection() as conn:
        doc_jobs.interrupted(conn)


def _jobs_tick(app: Starlette) -> bool:
    from types import SimpleNamespace

    from .. import care_jobs as _care_jobs  # noqa: F401 — registers the works of the care of documents
    from .. import copies as _copies  # noqa: F401 — registers the work copies_remove («Убрать копии», lit-10a)
    from .. import doc_jobs
    from ..zotero import files as _zotero_files  # noqa: F401 — registers the work zotero_files after a restart
    from .http_add import _forbidden
    settings = app.state.settings
    ctx = SimpleNamespace(store=app.state.store, forbidden=_forbidden(settings), state=settings.state,
                          agent=settings.agent if app.state.tokens is None and not app.state.team else None)
    with app.state.pool.connection() as conn:
        return doc_jobs.tick(conn, ctx, budget=JOBS_BUDGET)


async def _doc_jobs(app: Starlette) -> None:
    """Исполнитель работ со счётом (amemo/doc_jobs.py): шаги, пока есть идущая работа, иначе пауза; сбой не
    роняет службу."""
    while True:
        try:
            worked = await anyio.to_thread.run_sync(_jobs_tick, app)
        except Exception as e:                            # noqa: BLE001 — работа не роняет службу
            log.warning("a job of documents failed: %s: %s", type(e).__name__, e)
            worked = False
        await anyio.sleep(0.05 if worked else JOBS_IDLE)


async def _tidy_counts(app: Starlette) -> None:
    """Для «Нового» достаточно одного счётчика на службу. Соединение запроса в фоне не используется."""
    while True:
        try:
            await anyio.to_thread.run_sync(_count_walls, app)
        except Exception as e:                            # noqa: BLE001 — до нового подсчёта строка не появится
            log.warning("cannot count records for tidying: %s", type(e).__name__)
        await anyio.sleep(30)


def _count_walls(app: Starlette) -> None:
    from .. import needs
    agent = app.state.settings.agent
    if not agent.startswith("person:"):
        return
    with app.state.pool.connection() as conn:
        person = api._reader(conn, agent)
        if person is not None:
            needs.warm_tidy(needs.Call(conn, person, agent, owner=app.state.catalyst_owner))


async def _sync_loop(app: Starlette) -> None:
    """Обмен при запуске и затем каждые SYNC_EVERY секунд; сбой — пауза растёт (sync_delay). Остановка службы
    отменяет паузу; начатый обмен (в потоке) доводится до конца своей транзакции. Своя запись (sync.WAKE) и look
    канала «сейчас» (sync.LOOK, «Сейчас») будят паузу раньше."""
    failures = 0
    while True:
        from .. import sync
        sync.WAKE.clear()              # a write during this exchange wakes the next one
        for event in list(sync.LOOK.values()):
            event.clear()              # so does a look of the channel
        try:
            ok = await anyio.to_thread.run_sync(_sync_once, app)
        except Exception as e:                            # noqa: BLE001 — обмен не роняет службу
            log.warning("cloud crystal exchange failed: %s: %s", type(e).__name__, e)
            ok = False
        failures = 0 if ok else failures + 1
        await sync_pause(sync_delay(failures))


async def sync_pause(delay: float) -> None:
    """The pause between exchanges: delay, or less when an own write (sync.WAKE) or a look of the channel of a
    server (sync.LOOK) woke it — never before SYNC_WAKE_GAP after the last exchange."""
    from .. import sync
    waited = 0.0
    while waited < delay:
        step = min(SYNC_WAKE_STEP, delay - waited)
        await anyio.sleep(step)
        waited += step
        if waited >= SYNC_WAKE_GAP and (sync.WAKE.is_set() or any(e.is_set() for e in list(sync.LOOK.values()))):
            return


def _sync_once(app: Starlette) -> bool:
    from .. import sync
    with app.state.pool.connection() as conn:
        if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] is None:
            return True
        sync.after_update(conn)        # what this amemo reads grew: crystals stopped at «update amemo» go on
    # the connection above is back in the pool: the exchange takes its own, one per crystal, and never holds one
    # while it waits for a server
    return sync.exchange_all(None, store=app.state.store, connect=app.state.pool.connection)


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
    владелец вызова (amemo.identity.using, owner): для кого пишет модель этого запроса. Запрос программы — в пределах
    её прав в кристаллах (amemo/service/programs.py)."""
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
        elif getattr(request.state, "program", None) is not None:
            allowed = rights.of(conn, request.app.state.settings.agent, request.state.program)
            stack.enter_context(rights.using(conn, allowed))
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
