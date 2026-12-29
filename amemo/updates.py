"""Обновления amemo (спецификация docs/superpowers/specs/2026-11-10-amemo-updates-design.md, разд. 2, 3, 6).

Источник правды — релизы GitHub нашего репозитория (REPO зашит в код: из настроек его не взять). Проверка — при старте
службы и раз в CHECK_EVERY, с If-None-Match (ETag): без токена это укладывается в лимит API. Ошибка сети или API —
тихо: итог и время последней проверки — в статусе, следующая попытка — по расписанию.

Выбор релиза: черновики пропускаются; канал — по текущей версии (предварительная a/b/rc/dev — канал pre: и стабильные,
и предварительные; стабильная — stable: только стабильные); порядок — packaging.version, а не дата; берётся
наибольшая версия новее текущей, у которой на PyPI есть колесо (и колесо amemo-web, если веб стоит); версия, которая
однажды не встала, больше не пробуется.

Вид установки (detect) определяется при старте: pipx, uv (uv tool install), pip в venv, docker, source (editable или
поставлен не с PyPI — локальное колесо, git). Ставят только pipx, uv и pip; docker и source — только сообщают, чем
обновиться. Временное окружение pipx run не обновляется.

Установка (Updater.install) — под файловым замком AMEMO_STATE/updates.install.lock (служба и amemo update из CLI
не ставят одновременно). Ставится ровно тот артефакт, что проверен: sha256 колёс amemo и amemo-web берутся из JSON
PyPI, и оба колеса ставятся с --require-hashes --no-deps (pip сам сверяет хэш скачанного файла), затем тем же
установщиком — их зависимости (--only-binary для amemo и amemo-web: сборки из исходников нет). Шаги:
  1. временный venv AMEMO_STATE/updates/<X>/venv (папка updates — 0700, символическая ссылка — отказ) с теми же
     extras, что стоят сейчас;
  2. дождаться простоя службы (тот же признак, что у перезапуска) и там же python -I -m amemo.service --check
     (self_check): импорт всего пакета, сборка приложения и /ui, миграции новой версии — в транзакции с откатом на
     рабочей базе под замком миграций (db.rehearse; замок занят — «отложено»). Не прошла — failed, версия больше
     не пробуется; не смогла прогнать миграции из-за правил одной транзакции — available и «проверка не смогла
     прогнать миграции»; рабочая установка не тронута;
  3. у новой версии есть новые миграции, а бэкап невозможен (нет клиента PostgreSQL 18, папки, базы) — версия
     не ставится: available и «нужен бэкап: …»;
  4. установка на место тем же установщиком, что ставил amemo: pip той же среды, pipx runpip (venv pipx и его
     интерпретатор остаются на месте) или uv pip install --python <интерпретатор окружения uv>; точная версия ==X,
     без --index-url (зеркало и настройки пользователя работают); упала — запасной откат на прежнюю == тем же путём;
  5. сверка importlib.metadata.version у amemo и amemo-web в новом процессе; не сошлось — failed (и откат).
Временный venv удаляется в любом исходе. Затем ready: служба перезапускается сама в простое (watch: нет запросов HTTP
IDLE секунд и ни одного занятого соединения пула; через READY_CEILING в ready — как только нет запросов в работе
и пул свободен). Прямо перед перезапуском, когда простой уже наступил, — бэкап базы, если у версии новые миграции
(или неизвестно, есть ли они); не удался — перезапуска нет, failed и команда. Затем os.execv того же процесса с теми
же аргументами; при старте db.prepare применит миграции. Установку из CLI служба тоже замечает: версия на диске
сменилась — ready и перезапуск в простое. Код всего пакета служба импортирует при старте (preload): до перезапуска
она работает на коде из памяти, а /ui отдаёт из копии прежней сборки.

Не встало (rolled_back в статусе): версия и причина — ошибка, с которой упал шаг обновления. Ставит службу
приложение для Windows — метки пишет оно: skipped_runtime, skipped_reason и skipped_retry (попробует само при
следующем запуске) в своём state.json (desktop/src-tauri/src/upgrade.rs; папка — AMEMO_APP_HOME или AMEMO_LAUNCHER).
Ставит сама служба — rolled_back в updates.json. «Повторить» (retry) снимает метки: версия пробуется снова; у
приложения служба затем завершается, и приложение поднимает её заново — с переходом на свой комплект. Следующая версия
пробуется и без этого: метка держит только ту версию, что не встала.

Состояние — AMEMO_STATE/updates.json (замок updates.json.lock, запись — временный файл и переименование): переключатель
auto из веба, ETag и список релизов, итог проверки, последняя доступная версия, не вставшие версии, журнал (что,
когда, каким способом ставилось). checking и installing не пишутся в файл: их показывает сам процесс (и замок
установки — для другого процесса), поэтому оборванная проверка или установка не оставляет вечного «installing».
"""
from __future__ import annotations

import contextlib
import errno
import importlib
import importlib.metadata
import importlib.util
import json
import logging
import os
import pkgutil
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from packaging.version import InvalidVersion, Version

from . import __version__, portable

REPO = "empty-complete/amemo"                    # только этот репозиторий: адрес не настраивается
RELEASES = f"https://api.github.com/repos/{REPO}/releases?per_page=100"
PYPI = "https://pypi.org/pypi/{name}/{version}/json"
PACKAGE, WEB = "amemo", "amemo-web"
CHECK_EVERY = 6 * 3600         # с между проверками релизов
IDLE = 120.0                   # с без запросов HTTP — служба свободна для перезапуска
TICK = 15.0                    # с между взглядами службы на простой и версию на диске
HTTP_TIMEOUT = 15.0            # с на запрос к GitHub и PyPI
HTTP_MAX = 4 << 20             # байт ответа API — больше не читаем
PYPI_TRIES = 5                 # кандидатов, которых сверяем с PyPI за одну проверку
STEP_TIMEOUT = 1800            # с на шаг установки (venv, pip, pipx, uv)
CHECK_TIMEOUT = 600            # с на --check новой версии
JOURNAL_KEPT = 200             # записей журнала в updates.json
OUTPUT_KEPT = 2000             # знаков вывода упавшей команды в сообщении и журнале
CHECK_TEMPORARY = 3            # код выхода --check: проверка не состоялась (база недоступна или занята) — позже
CHECK_LIMITED = 4              # код выхода --check: миграции не прогнать в одной транзакции — не отказ версии
MANUAL_EVERY = 60.0            # с: ручная проверка чаще — ответ из кэша
IDLE_WAIT = 1800.0             # с: сколько ждать простоя перед --check, дальше — «отложено»
READY_CEILING = 24 * 3600.0    # с в ready, после которых перезапуск — без IDLE секунд тишины
RELEASE_PREFIX = f"https://github.com/{REPO}/"     # html_url релиза — только такой, иначе null
ONLY_BINARY = ("--only-binary=amemo", "--only-binary=amemo-web")
STATES = ("idle", "checking", "available", "installing", "ready", "restarting", "failed")
KINDS = ("pipx", "pip", "uv", "docker", "source")
INSTALLERS = frozenset({"pipx", "pip", "uv"})
STATE_FILE, STATE_LOCK, INSTALL_LOCK, VENVS = "updates.json", "updates.json.lock", "updates.install.lock", "updates"
# строка для нового процесса: версии на диске после установки (importlib.metadata внутри процесса может помнить старое)
VERSIONS_SCRIPT = ("import importlib.metadata as m, json\n"
                   "def v(n):\n"
                   "    try:\n        return m.version(n)\n"
                   "    except m.PackageNotFoundError:\n        return None\n"
                   f"print(json.dumps({{'amemo': v({PACKAGE!r}), 'amemo-web': v({WEB!r})}}))")
log = logging.getLogger("amemo.updates")


class UpdateError(ValueError):
    """Отказ обновления, который служба отдаёт как 409 с кодом: update_unsupported, backup_required, no_update,
    update_busy, auto_update_off."""

    def __init__(self, code: str, message: str, **extra):
        super().__init__(message)
        self.code = code
        self.extra = extra


@dataclass(frozen=True)
class BackupProblem:
    """Причина для окна и подробность для журнала и командной строки."""
    code: str
    detail: str


class NetworkError(Exception):
    """GitHub или PyPI не ответили как надо: сеть, таймаут, статус, не JSON."""


# --- версии и релизы ---

def channel(current: str) -> str:
    """pre — стоит предварительная версия (a, b, rc, dev), иначе stable."""
    try:
        return "pre" if Version(current).is_prerelease else "stable"
    except InvalidVersion:
        return "stable"


@dataclass(frozen=True)
class Release:
    version: str
    url: str | None
    prerelease: bool

    def view(self) -> dict:
        return {"version": self.version, "url": self.url}


def parse_releases(data) -> list[Release]:
    """Релизы из ответа GitHub: черновики и метки, которые не версия (v0.1.0, 0.1.0), пропускаются."""
    if not isinstance(data, list):
        raise NetworkError("GitHub: expected a list of releases")
    out = []
    for item in data:
        if not isinstance(item, dict) or item.get("draft") or not isinstance(item.get("tag_name"), str):
            continue
        tag = item["tag_name"].strip()
        try:
            version = Version(tag[1:] if tag[:1] in ("v", "V") else tag)
        except InvalidVersion:
            continue
        url = item.get("html_url")
        url = url if isinstance(url, str) and url.startswith(RELEASE_PREFIX) else None
        out.append(Release(str(version), url, bool(item.get("prerelease")) or version.is_prerelease))
    return out


def candidates(releases: Sequence[Release], current: str, *, skip: Sequence[str] = ()) -> list[Release]:
    """Релизы новее текущей версии в её канале, от наибольшей; skip — версии, которые не встали."""
    now = Version(current)
    pre = channel(current) == "pre"
    skipped = set()
    for value in skip:
        with contextlib.suppress(InvalidVersion):
            skipped.add(Version(value))
    found = [r for r in releases if Version(r.version) > now and (pre or not r.prerelease)
             and Version(r.version) not in skipped]
    return sorted(found, key=lambda r: Version(r.version), reverse=True)


def http_get(url: str, headers: Mapping[str, str] | None = None, *, timeout: float = HTTP_TIMEOUT) \
        -> tuple[int, dict[str, str], bytes]:
    """GET без токенов: статус, заголовки (имена строчными) и тело. Ошибка сети — NetworkError."""
    request = urllib.request.Request(url, headers={"User-Agent": f"amemo/{__version__}",
                                                   "Accept": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, {k.lower(): v for k, v in response.headers.items()}, response.read(HTTP_MAX)
    except urllib.error.HTTPError as e:                  # 304, 404, 403 лимита — ответ, а не сбой сети
        return e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, b""
    except (OSError, ValueError) as e:                   # URLError, таймаут, обрыв
        raise NetworkError(f"{url.split('/')[2]}: {getattr(e, 'reason', None) or e}") from None


def _json(body: bytes, where: str):
    try:
        return json.loads(body)
    except ValueError:
        raise NetworkError(f"{where}: response is not valid JSON") from None


def wheel_hashes(get: Callable, name: str, version: str) -> list[str]:
    """sha256 не отозванных колёс name==version на PyPI (пусто — колёс нет)."""
    status, _, body = get(PYPI.format(name=name, version=version))
    if status == 404:
        return []
    if status != 200:
        raise NetworkError(f"PyPI {name} {version}: HTTP {status}")
    files = _json(body, "PyPI").get("urls") or []
    found = []
    for f in files:
        digest = (f.get("digests") or {}).get("sha256") if isinstance(f, dict) else None
        if f.get("packagetype") == "bdist_wheel" and not f.get("yanked") and isinstance(digest, str) \
                and len(digest) == 64 and all(c in "0123456789abcdef" for c in digest):
            found.append(digest)
    return found


def has_wheel(get: Callable, name: str, version: str) -> bool:
    """Есть ли на PyPI колесо name==version (не отозванное, с sha256)."""
    return bool(wheel_hashes(get, name, version))


def requirements(version: str, hashes: Mapping[str, Sequence[str]]) -> str:
    """Файл требований с --hash: только сами колёса amemo и amemo-web (ставятся с --no-deps --require-hashes)."""
    return "".join(f"{name}=={version} " + " ".join(f"--hash=sha256:{h}" for h in found) + "\n"
                   for name, found in hashes.items())


# --- вид установки ---

@dataclass(frozen=True)
class Install:
    kind: str                       # pipx | pip | uv | docker | source
    extras: tuple[str, ...] = ()    # extras amemo, которые стоят сейчас (web, embed): ставятся и в новую версию
    reason: str | None = None       # почему этот вид не ставит сам (None — ставит)
    tool: str | None = None         # pipx или uv: путь к команде
    venv: str | None = None         # pipx: имя venv (pipx runpip <имя>)
    direct_install: bool = False    # non-editable installation from a direct URL

    @property
    def can_install(self) -> bool:
        return self.kind in INSTALLERS and self.reason is None

    def spec(self, version: str) -> str:
        return f"{PACKAGE}[{','.join(self.extras)}]=={version}" if self.extras else f"{PACKAGE}=={version}"

    def installer(self, python: str = sys.executable) -> list[str]:
        """Начало команды установки в это окружение — без --index-url и без shell. pipx и uv ставят в своё окружение
        тем же pip или uv pip, не пересоздавая его и не закрепляя ==X в своих метаданных."""
        if self.kind == "pipx":
            return [self.tool or "pipx", "runpip", self.venv or PACKAGE, "install", "--disable-pip-version-check"]
        if self.kind == "uv":
            return [self.tool or "uv", "pip", "install", "--python", python]
        return [python, "-m", "pip", "install", "--disable-pip-version-check"]

    def steps(self, version: str, requirements_file: str, python: str = sys.executable,
              base: Sequence[str] | None = None) -> list[list[str]]:
        """Две команды установки version: колёса amemo и amemo-web по хэшам, затем их зависимости."""
        base = list(self.installer(python) if base is None else base)
        return [[*base, "--no-deps", "--require-hashes", *ONLY_BINARY, "-r", requirements_file],
                [*base, *ONLY_BINARY, self.spec(version)]]

    def command(self, version: str, python: str = sys.executable) -> list[str]:
        """Команда для человека и журнала."""
        return [*self.installer(python), self.spec(version)]

    def advice(self, version: str | None) -> str:
        """Как обновиться человеку — для docker, source и случаев, когда ставить самой нельзя."""
        if self.kind == "docker":
            if _truthy(os.environ.get("AMEMO_TEAM_SERVER")):   # docker-compose.team.yml: the guide's commands
                tag = f"v{version}" if version else "<the new release tag>"
                team = "docker compose -f docker-compose.team.yml --env-file .env.team"
                return (f"Update the team server as docs/team-server.md, Updating, says: git fetch --depth 1 origin "
                        f"tag {tag} && git checkout {tag}; {team} --progress plain build; {team} exec amemo amemo "
                        f"backup create; {team} up -d --wait")
            return "Update the image: git pull, then docker compose up -d --build"
        if self.kind == "source":
            if self.direct_install:
                return "Install the new version using the same method as the current version."
            return "Update the working copy: git pull, then pip install -e ."
        if version is None:
            return "No updates available."
        return " ".join(f'"{part}"' if "[" in part or "=" in part else part for part in self.command(version))


def _truthy(value: str | None) -> bool:
    return (value or "").strip().lower() not in ("", "0", "false", "no", "off")


def _dist(name: str):
    try:
        return importlib.metadata.distribution(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def detect(env: Mapping[str, str] | None = None, *, prefix: str | None = None, base_prefix: str | None = None,
           dist=None, extras: tuple[str, ...] | None = None, which: Callable = shutil.which,
           dockerenv: str = "/.dockerenv", has_pip: bool | None = None) -> Install:
    """Вид установки текущего процесса. Аргументы — для тестов; по умолчанию — sys и importlib.metadata."""
    env = os.environ if env is None else env
    prefix = Path(sys.prefix if prefix is None else prefix)
    base_prefix = Path(sys.base_prefix if base_prefix is None else base_prefix)
    if _truthy(env.get("AMEMO_IN_CONTAINER")) or os.path.exists(dockerenv):
        return Install("docker", reason="Docker image")
    dist = _dist(PACKAGE) if dist is None else dist
    if dist is None:
        return Install("source", reason="amemo is running from source without an installed package")
    if extras is None:
        extras = tuple(name for name, package in (("web", WEB), ("embed", "fastembed")) if _dist(package))
    direct = None
    with contextlib.suppress(ValueError, TypeError):
        direct = json.loads(dist.read_text("direct_url.json") or "null")
    if isinstance(direct, dict):
        if (direct.get("dir_info") or {}).get("editable"):
            return Install("source", extras, reason="editable installation from a working copy")
        return Install("source", extras, reason=f"installed from outside PyPI ({direct.get('url') or 'direct URL'})",
                       direct_install=True)
    with contextlib.suppress(ValueError, OSError):
        where = Path(dist.locate_file("")).resolve()
        if not where.is_relative_to(prefix.resolve()):
            return Install("source", extras, reason=f"amemo is outside the environment {prefix} (PYTHONPATH)")
    parts = [part.lower() for part in prefix.parts]
    if (prefix / "pipx_metadata.json").exists() or "pipx" in parts:
        if any(part in (".cache", "cache") for part in parts):
            return Install("pipx", extras, reason="temporary pipx run environment. "
                                                  "The next run will fetch the latest version")
        tool = which("pipx")
        return Install("pipx", extras, reason=None if tool else "pipx was not found in PATH", tool=tool,
                       venv=prefix.name)
    if (prefix / "uv-receipt.toml").exists():
        tool = which("uv")
        return Install("uv", extras, reason=None if tool else "uv was not found in PATH", tool=tool)
    if prefix.resolve() == base_prefix.resolve():
        return Install("pip", extras, reason="amemo cannot update the system Python outside a virtual environment")
    if not os.access(prefix, os.W_OK):
        return Install("pip", extras, reason=f"venv {prefix} is not writable by the current user")
    if not (importlib.util.find_spec("pip") is not None if has_pip is None else has_pip):
        return Install("pip", extras, reason="pip is missing from this environment")
    return Install("pip", extras)


def disk_version(name: str = PACKAGE) -> str | None:
    """Версия пакета на диске сейчас (а не та, что в памяти процесса)."""
    importlib.invalidate_caches()
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def preload(package: str = PACKAGE) -> list[tuple[str, str]]:
    """Импортировать все модули пакета заранее: после замены файлов на диске процесс доживает на коде из памяти,
    а не смешивает старое с новым. Вернуть модули, которые не импортировались, и причину."""
    root = importlib.import_module(package)
    failed = []
    for info in pkgutil.walk_packages(root.__path__, f"{package}."):
        if info.name.rsplit(".", 1)[-1] == "__main__":        # __main__ запускает команду, а не модуль
            continue
        try:
            importlib.import_module(info.name)
        except Exception as e:  # noqa: BLE001 — причина уходит в отчёт --check
            failed.append((info.name, f"{type(e).__name__}: {e}"))
    return failed


# --- проверка новой версии: python -m amemo.service --check ---

def self_check(settings) -> dict:
    """Проверка этой версии кода на рабочей базе без записи: импорт всего пакета, сборка приложения и /ui, миграции
    в транзакции с откатом (db.rehearse), образец подписи RFC 10073 (keys.self_check: подпись на этом компьютере не
    работает — версия не ставится). Ответ: version, migrations (новые для базы), ui (есть ли сборка веба), keys,
    keys_folder_open (папка личного ключа, открытая другим пользователям, или null)."""
    failed = preload()
    if failed:
        raise RuntimeError("Could not import: " + "; ".join(f"{name} ({why})" for name, why in failed))
    from . import db, keyfile, keys
    from .service import app as app_
    from .service import problems, ui

    signing = keys.self_check()

    app_.create_app(settings)                      # маршруты, защита, MCP — без lifespan: пул не открывается
    try:
        ui.static_root()
        has_ui = True
    except problems.Problem:
        has_ui = False
    conn = db.connect(settings.dsn, connect_timeout=10)
    try:
        migrations = db.rehearse(conn)
    finally:
        conn.close()
    return {"version": __version__, "migrations": migrations, "ui": has_ui, "keys": signing["result"],
            "keys_folder_open": keyfile.open_to_others(settings.state)}


def run_check(settings, out=None, err=None) -> int:
    """--check: JSON self_check в stdout и код 0; база недоступна, замок миграций занят, таймаут — CHECK_TEMPORARY;
    миграции не прогнать в одной транзакции — CHECK_LIMITED; прочее — 1 (версия не годится)."""
    import psycopg

    from . import db

    out, err = out or sys.stdout, err or sys.stderr
    try:
        result = self_check(settings)
    except db.RehearsalBusy as e:
        print(f"amemo --check: postponed: {e}", file=err)
        return CHECK_TEMPORARY
    except db.RehearsalLimited as e:
        print(f"amemo --check: {e}", file=err)
        return CHECK_LIMITED
    except psycopg.OperationalError as e:
        print(f"amemo --check: database unavailable or busy: {type(e).__name__}: {e}", file=err)
        return CHECK_TEMPORARY
    except Exception as e:  # noqa: BLE001 — любой сбой проверки — отказ этой версии
        print(f"amemo --check: {type(e).__name__}: {e}", file=err)
        return 1
    print(json.dumps(result, ensure_ascii=False), file=out)
    return 0


# --- состояние ---

def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _tail(text: str | bytes | None) -> str:
    if isinstance(text, bytes):
        text = text.decode("utf-8", "replace")
    text = (text or "").strip()
    return text if len(text) <= OUTPUT_KEPT else "…" + text[-OUTPUT_KEPT:]


@dataclass
class Step:
    returncode: int
    output: str                     # stdout и stderr вместе (хвост) — для сообщения и журнала
    stdout: str = ""                # stdout целиком — ответ команды (JSON у --check)


def run_step(argv: Sequence[str], *, timeout: float = STEP_TIMEOUT, cwd: str | None = None) -> Step:
    """Шаг установки: процесс без shell, окружение — как у службы, но без PYTHONPATH и PYTHONHOME (новая версия
    не должна видеть старый код); вывод — stdout и stderr вместе."""
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP")}
    env["PIP_DISABLE_PIP_VERSION_CHECK"] = "1"
    try:
        done = subprocess.run(list(argv), env=env, cwd=cwd, capture_output=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired as e:
        return Step(124, f"{Path(argv[0]).name}: timed out after {timeout:g} s\n{_tail(e.output)}")
    except OSError as e:
        return Step(127, f"Could not start {argv[0]}: {e}")
    stdout = done.stdout.decode("utf-8", "replace")
    return Step(done.returncode, _tail(stdout) + ("\n" + _tail(done.stderr) if done.stderr else ""), stdout)


def restart_process(path: str, args: Sequence[str]) -> None:
    """Заменить процесс службы новым с теми же аргументами (os.execv): сокеты и соединения закрываются (CLOEXEC)."""
    os.execv(path, list(args))


def _leave_soon(delay: float = 1.0) -> None:
    """Завершить процесс службы через delay секунд (ответ на запрос успевает уйти): приложение для Windows следит
    за службой и поднимает её заново (desktop/src-tauri/src/service.rs, watch)."""
    def go():
        time.sleep(delay)
        log.info("update: the service exits so that the app tries the update again")
        os._exit(0)

    threading.Thread(target=go, name="amemo-update-retry", daemon=True).start()


APP_REASON_KEPT = 1500         # знаков причины отката из state.json приложения


def app_state_file(env: Mapping[str, str] | None = None) -> Path | None:
    """state.json приложения для Windows, которое запустило эту службу: AMEMO_APP_HOME или папка над bin\\amemo.exe
    (AMEMO_LAUNCHER); не из приложения — None."""
    env = os.environ if env is None else env
    home = env.get("AMEMO_APP_HOME", "").strip()
    if home:
        return Path(home) / "state.json"
    launcher = env.get("AMEMO_LAUNCHER", "").strip()
    if launcher and Path(launcher).name.lower() == "amemo.exe" and Path(launcher).parent.name.lower() == "bin":
        return Path(launcher).parent.parent / "state.json"
    return None


def _newer(version, current: str) -> bool:
    try:
        return isinstance(version, str) and Version(version) > Version(current)
    except InvalidVersion:
        return False


class Updater:
    """Обновления одного процесса (служба или CLI) над AMEMO_STATE. Всё внешнее подставляется: get — HTTP GET,
    run — шаги установки, backup — бэкап (dsn, папка) → манифест, clock — монотонные часы, now — время UTC,
    execv — перезапуск, versions — версии на диске новым процессом, disk — версия на диске в этом процессе."""

    def __init__(self, settings, *, install: Install | None = None, current: str = __version__,
                 get: Callable | None = None, run: Callable | None = None, backup: Callable | None = None,
                 clock: Callable[[], float] = time.monotonic, now: Callable[[], datetime] = _utcnow,
                 execv: Callable | None = None, python: str = sys.executable, argv: Sequence[str] | None = None,
                 versions: Callable[[], dict] | None = None, disk: Callable[[], str | None] | None = None,
                 windows: bool = portable.WINDOWS, sleep: Callable[[float], None] = time.sleep,
                 app_state: Path | None | bool = True, leave: Callable[[], None] | None = None) -> None:
        self.settings = settings
        self.root = Path(settings.state)
        self.kind = install if install is not None else detect()
        self.current = current
        # по умолчанию — функции модуля, взятые в момент вызова: тесты подменяют их у модуля (tests/conftest.py)
        self.get = get or (lambda url, headers=None: http_get(url, headers))
        self.run = run or (lambda argv, **kw: run_step(argv, **kw))
        self.execv = execv or (lambda path, args: restart_process(path, args))
        self.clock, self.now = clock, now
        self._backup = backup
        self.python = python
        self.argv = list(sys.orig_argv[1:] if argv is None else argv)
        self._versions = versions
        self.disk = disk or (lambda: disk_version())
        self.windows = windows
        self.baseline = self.disk()            # версия на диске при старте: сменилась — поставил кто-то другой
        self.sleep = sleep
        # state.json приложения для Windows (True — найти по окружению); leave — завершить службу, чтобы приложение
        # подняло её заново (retry): по умолчанию — выход процесса чуть позже ответа
        self.app_state = app_state_file() if app_state is True else (app_state or None)
        self.leave = leave or _leave_soon
        self.before_restart: Callable[[], None] = lambda: None
        self.before_install: Callable[[], None] = lambda: None    # служба: копия /ui прежней сборки
        # служба задаёт: idle — простой (IDLE секунд без запросов и пул свободен), free — нет запросов в работе
        # и пул свободен (для перезапуска после READY_CEILING); у CLI их нет — он не служба
        self.idle: Callable[[], bool] | None = None
        self.free: Callable[[], bool] | None = None
        self._ready_since: float | None = None
        self._restart_asked = False
        self._lock = threading.Lock()          # проверки и смены состояния одного процесса — по очереди
        self._checking = False
        self._installing: str | None = None   # версия, которую ставит этот процесс
        self._thread: threading.Thread | None = None

    # --- файл состояния ---

    @property
    def path(self) -> Path:
        return self.root / STATE_FILE

    def _ensure_root(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True)

    def read(self) -> dict:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {}
        except (OSError, ValueError) as e:
            log.warning("%s is not readable (%s): the update state starts from scratch", self.path, e)
            return {}
        return data if isinstance(data, dict) else {}

    def _write(self, data: dict) -> None:
        tmp = self.path.with_name(f".{STATE_FILE}.{os.getpid()}.tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | portable.O_BINARY, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(json.dumps(data, ensure_ascii=False, indent=1).encode("utf-8"))
            f.flush()
            os.fsync(f.fileno())
        portable.shared(os.replace, tmp, self.path)      # GET /updates reads it without the lock
        with contextlib.suppress(OSError):
            portable.fsync_dir(self.root)

    @contextlib.contextmanager
    def _changing(self):
        """Прочитать, изменить и записать updates.json под замком файла (другой процесс ждёт)."""
        self._ensure_root()
        with portable.file_lock(self.root / STATE_LOCK):
            data = self.read()
            yield data
            self._write(data)

    def _journal(self, data: dict, event: str, version: str | None = None, detail: str | None = None) -> None:
        entry = {"at": _iso(self.now()), "event": event, "version": version, "method": self.kind.kind,
                 "from": self.current}
        if detail:
            entry["detail"] = detail
        data["journal"] = [*(data.get("journal") or []), entry][-JOURNAL_KEPT:]
        log.info("update: %s %s (%s, from %s)%s", event, version or "", self.kind.kind, self.current,
                 f": {detail}" if detail else "")

    # --- статус ---

    def auto(self, data: dict | None = None) -> bool:
        """Автообновление: auto_update настроек выключает его совсем; иначе — переключатель (по умолчанию вкл.)."""
        data = self.read() if data is None else data
        return bool(self.settings.auto_update) and data.get("auto") is not False

    def _install_busy(self) -> bool:
        if self._installing:
            return True
        self._ensure_root()
        with portable.try_file_lock(self.root / INSTALL_LOCK) as taken:
            return not taken

    def _latest(self, data: dict) -> dict | None:
        latest = data.get("latest")
        if not isinstance(latest, dict):
            return None
        try:
            return latest if Version(latest["version"]) > Version(self.current) else None
        except (InvalidVersion, KeyError, TypeError):
            return None

    def status(self, data: dict | None = None) -> dict:
        """UpdateStatus контракта: current, latest, channel, install, auto, state, checked_at, message."""
        data = self.read() if data is None else data
        latest = self._latest(data)
        state = data.get("state") if data.get("state") in STATES else "idle"
        message = data.get("message") if isinstance(data.get("message"), str) else None
        if state in ("idle", "available"):
            plain = "available" if latest else "idle"
            if plain != state:
                message = None             # без своего сообщения «доступна …» — по виду установки и переключателю
            state = plain
        if self._install_busy():
            state = "installing"
            message = f"Installing {self._installing}." if self._installing else \
                "Another amemo process is installing the update."
        elif self._checking:
            state = "checking"
        own = message is not None         # причина последней попытки важнее прежней нехватки бэкапа
        if message is None:
            message = self._describe(state, latest, data)
        rolled = self.rolled_back(data)
        if rolled is not None and rolled["by"] == "app":     # у службы причина уже в её сообщении «Update to X failed»
            line = f"The update to {rolled['version']} failed: {' '.join(rolled['reason'].split())}"
            message = f"{line}\n{message}"
        need = data.get("backup_needed") or {}
        issue = need.get("issue") if latest and not own and need.get("version") == latest["version"] else None
        return {"current": self.current, "latest": {"version": latest["version"], "url": latest.get("url")}
                if latest else None, "channel": channel(self.current), "install": self.kind.kind,
                "auto": self.auto(data), "auto_locked": not self.settings.auto_update, "state": state,
                "checked_at": data.get("checked_at"), "message": message, "rolled_back": rolled,
                **({"backup_issue": issue} if state == "available" and issue else {}),
                "can_restart": state == "ready" and self.kind.can_install and not self.windows
                and self.free is not None and not self._restart_asked}

    def _app_state(self) -> dict:
        if self.app_state is None:
            return {}
        try:
            data = json.loads(self.app_state.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}

    def rolled_back(self, data: dict | None = None) -> dict | None:
        """Версия новее текущей, которая не встала, и причина: {version, reason, by} (by — app или service); нет — None.
        Метку приложения для Windows (skipped_runtime: переход откатился или не дошёл до миграций) читает из его
        state.json."""
        app = self._app_state()
        version = app.get("skipped_runtime")
        if _newer(version, self.current):
            reason = app.get("skipped_reason")
            reason = reason.strip()[-APP_REASON_KEPT:] if isinstance(reason, str) and reason.strip() else \
                "the reason was not recorded (see logs\\app.log of the app)"
            return {"version": version, "reason": reason, "by": "app"}
        data = self.read() if data is None else data
        mine = data.get("rolled_back")
        if isinstance(mine, dict) and _newer(mine.get("version"), self.current) \
                and mine.get("version") in (data.get("failed") or []):
            return {"version": mine["version"], "reason": str(mine.get("reason") or "unknown"), "by": "service"}
        return None

    def retry(self) -> dict:
        """Снять метку версии, которая не встала: она пробуется снова. Метка приложения — в его state.json, и служба
        завершается (приложение поднимет её заново и перейдёт на свой комплект); метка службы — из списка failed,
        затем проверка."""
        rolled = self.rolled_back()
        if rolled is None:
            raise UpdateError("no_update", "No rolled back update to try again.")
        if rolled["by"] == "app":
            app = self._app_state()
            for mark in ("skipped_runtime", "skipped_reason", "skipped_retry"):
                app.pop(mark, None)
            tmp = self.app_state.with_name(f".{self.app_state.name}.{os.getpid()}.tmp")
            tmp.write_text(json.dumps(app, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, self.app_state)
            with self._lock, self._changing() as data:
                self._journal(data, "retry", rolled["version"], "the app will try the update again")
                status = self.status(data)
            self.leave()
            return status
        with self._lock, self._changing() as data:
            data["failed"] = [v for v in data.get("failed") or [] if v != rolled["version"]]
            data["rolled_back"] = None
            data["state"], data["message"] = "idle", None
            self._journal(data, "retry", rolled["version"])
        return self.check()

    def _describe(self, state: str, latest: dict | None, data: dict) -> str:
        summaries = {"checking": "Checking for releases.", "installing": "Installing the update.",
                     "ready": "Update installed.", "restarting": "Restarting the service.", "failed": "Update failed."}
        if state in summaries:
            return summaries[state]
        check_error = data.get("check_error")
        check = f"Update check failed: {check_error}. Will retry at the next scheduled check." if check_error else ""
        if latest is None:
            return check or ("No updates available." if data.get("checked_at") else "Updates have not been checked yet.")
        version = latest["version"]
        need = data.get("backup_needed") or {}
        if need.get("version") == version:
            reason = f": {' '.join(need['reason'].split())}" if need.get("reason") else "."
            message = f"Version {version} is available, but a backup is required{reason}"
        elif not self.kind.can_install:
            reason = f"{self.kind.reason}. " if self.kind.kind in INSTALLERS else ""
            message = f"Version {version} is available. {reason}{self.kind.advice(version)}"
        elif self.auto(data):
            message = f"Version {version} is available and the service will install it automatically."
        else:
            message = f"Version {version} is available. Select Update or run amemo update install."
        return f"{message}\n{check}" if check else message

    # --- проверка ---

    def _fetch(self, data: dict) -> list[Release]:
        headers = {"If-None-Match": data["etag"]} if isinstance(data.get("etag"), str) and data.get("releases") \
            is not None else {}
        status, response_headers, body = self.get(RELEASES, headers)
        if status == 304:
            return [Release(r["version"], r["url"], bool(r.get("prerelease"))) for r in data.get("releases") or []
                    if isinstance(r, dict) and isinstance(r.get("version"), str)]
        if status != 200:
            raise NetworkError(f"GitHub: HTTP {status}" + (" (rate limit)" if status in (403, 429) else ""))
        releases = parse_releases(_json(body, "GitHub"))
        data["etag"] = response_headers.get("etag")
        data["releases"] = [{"version": r.version, "url": r.url, "prerelease": r.prerelease} for r in releases]
        return releases

    def _choose(self, releases: list[Release], data: dict) -> Release | None:
        for release in candidates(releases, self.current, skip=data.get("failed") or [])[:PYPI_TRIES]:
            names = [PACKAGE, *([WEB] if "web" in self.kind.extras else [])]
            if all(has_wheel(self.get, name, release.version) for name in names):
                return release
        return None

    def _recent(self) -> bool:
        """Последняя проверка была меньше MANUAL_EVERY назад (часы, ушедшие назад, — не «недавно»)."""
        checked = self.read().get("checked_at")
        try:
            age = (self.now() - datetime.fromisoformat(str(checked).replace("Z", "+00:00"))).total_seconds()
        except (TypeError, ValueError):
            return False
        return 0 <= age < MANUAL_EVERY

    def check(self, *, manual: bool = False) -> dict:
        """Проверить релизы сейчас. Ошибка сети или API — тихо: итог в check_error, статус прежний. Ручная проверка
        (кнопка, amemo update) чаще раза в MANUAL_EVERY отвечает статусом из кэша, не трогая GitHub."""
        if manual and self._recent():
            return self.status()
        with self._lock:
            self._checking = True
            try:
                snapshot = self.read()
                error = None
                try:
                    found = self._choose(self._fetch(snapshot), snapshot)
                except NetworkError as e:
                    error, found = str(e), None
                    log.info("the update check failed: %s", e)
                with self._changing() as data:
                    data["checked_at"] = _iso(self.now())
                    data["check_error"] = error
                    if error is None:
                        data["etag"], data["releases"] = snapshot.get("etag"), snapshot.get("releases")
                        data["latest"] = found.view() if found else None
                        if data.get("state") in (None, "idle", "available"):
                            data["state"], data["message"] = ("available" if found else "idle"), None
                        elif data.get("state") == "failed" and found:
                            data["state"], data["message"] = "available", None     # новее той, что не встала
            finally:
                self._checking = False
        return self.status()

    def set_auto(self, auto: bool) -> dict:
        if not isinstance(auto, bool):
            raise UpdateError("bad_request", "auto must be true or false")
        if auto and not self.settings.auto_update:
            raise UpdateError("auto_update_off", "Enable auto_update in amemo.toml or set AMEMO_AUTO_UPDATE to true "
                                                 "to allow automatic updates.")
        with self._lock, self._changing() as data:
            data["auto"] = auto
            self._journal(data, "auto on" if auto else "auto off")
            status = self.status(data)
        return status

    # --- установка ---

    def backup_problem(self) -> BackupProblem | None:
        """Почему бэкап сейчас невозможен (нет клиента PostgreSQL 18, папка бэкапов не создаётся) или None."""
        from . import backup

        try:
            backup._tool("pg_dump")
            Path(self.settings.backups).mkdir(parents=True, exist_ok=True)
        except backup.BackupError as e:
            return BackupProblem("pg_dump", str(e))
        except OSError as e:
            code = {errno.ENOSPC: "no_space", errno.EACCES: "no_rights", errno.EPERM: "no_rights",
                    errno.EROFS: "no_rights"}.get(e.errno or 0, "no_folder")
            return BackupProblem(code, str(e))
        if not self.settings.dsn:
            return BackupProblem("no_database", "no database configured (AMEMO_DSN)")
        return None

    def _make_backup(self) -> dict:
        if self._backup is not None:
            return self._backup(self.settings.dsn, Path(self.settings.backups))
        from . import backup

        return backup.create(self.settings.dsn, Path(self.settings.backups), keep=None)

    def ready_to_install(self) -> str:
        """Версия, которую можно ставить сейчас; иначе UpdateError с кодом и словами (для 409 и CLI)."""
        data = self.read()
        latest = self._latest(data)
        if not self.kind.can_install:
            version = latest["version"] if latest else None
            reason = self.kind.reason or "This installation does not update automatically"
            method = "manual"
            if self.kind.kind == "docker":
                method = "team" if _truthy(os.environ.get("AMEMO_TEAM_SERVER")) else "docker"
            elif self.kind.kind == "source" and not self.kind.direct_install:
                method = "source"
            raise UpdateError("update_unsupported", f"{reason}: {self.kind.advice(version)}", update_method=method)
        if latest is None:
            raise UpdateError("no_update", "No updates available. Run amemo update check to check again.")
        if data.get("state") in ("ready", "restarting"):
            installed = (data.get("installed") or {}).get("version")
            raise UpdateError("no_update", f"{installed or 'The new version'} is already installed. "
                                           "The service will restart when idle.")
        if latest["version"] in (data.get("failed") or []):
            raise UpdateError("no_update", f"Version {latest['version']} previously failed to install. "
                                           "Wait for the next release.")
        if self._install_busy():
            raise UpdateError("update_busy", "An update is already being installed.")
        need = data.get("backup_needed") or {}
        if need.get("version") == latest["version"]:
            problem = self.backup_problem()
            if problem is not None:
                raise UpdateError("backup_required", f"Version {latest['version']} has new migrations, "
                                                     f"but the database cannot be backed up: {problem.detail}",
                                  backup_issue=problem.code)
        return latest["version"]

    def start_install(self) -> dict:
        """Поставить доступную версию в фоне (POST /updates/install): отказы, известные заранее, — UpdateError."""
        version = self.ready_to_install()
        self._installing = version
        thread = threading.Thread(target=self._install_in_background, args=(version,), name="amemo-update",
                                  daemon=True)
        self._thread = thread
        thread.start()
        return self.status()

    def _install_in_background(self, version: str) -> None:
        try:
            self.install(version)
        except UpdateError as e:
            log.info("the update to %s did not start: %s", version, e)
        except Exception:  # noqa: BLE001 — фоновая установка не роняет службу
            log.exception("update to %s: unhandled error", version)
            with self._changing() as data:
                data["state"], data["message"] = "failed", f"Update to {version} failed: internal error."
        finally:
            self._installing = None

    def install(self, version: str | None = None) -> dict:
        """Поставить version (по умолчанию доступную) по шагам разд. 2 п. 6 под замком установки; вернуть статус."""
        version = version or self.ready_to_install()
        self._ensure_root()
        with portable.try_file_lock(self.root / INSTALL_LOCK) as taken:
            if not taken:
                raise UpdateError("update_busy", "Another amemo process is already installing an update.")
            self._installing = version
            try:
                self._install(version)
            finally:
                self._installing = None
                shutil.rmtree(self.root / VENVS / version, ignore_errors=True)
        return self.status()

    def _set(self, state: str | None, message: str | None, event: str, version: str, detail: str | None = None,
             **fields) -> None:
        """Записать переход (state None — состояние прежнее, только журнал); failed — версия больше не пробуется."""
        with self._changing() as data:
            if state is not None:
                data["state"], data["message"] = state, message
            for key, value in fields.items():
                data[key] = value
            if state == "failed":
                data["failed"] = sorted({*(data.get("failed") or []), version}, key=Version)
                # причина отката — для статуса (rolled_back): сообщение без «Update to X failed»
                reason = message or ""
                for prefix in (f"Update to {version} failed: ", f"Update to {version} failed. "):
                    reason = reason.removeprefix(prefix)
                data["rolled_back"] = {"version": version, "reason": reason[-OUTPUT_KEPT:]}
            elif state == "ready":
                data["rolled_back"] = None
            self._journal(data, event, version, detail)

    def _folder(self, version: str) -> Path:
        """Свежая папка AMEMO_STATE/updates/<X> (0700): символическая ссылка вместо updates или <X> — отказ."""
        top = self.root / VENVS
        if top.is_symlink():
            raise UpdateError("update_unsafe", f"{top} is a symbolic link. Cannot create a temporary environment here.")
        top.mkdir(mode=0o700, parents=True, exist_ok=True)
        with contextlib.suppress(OSError):
            top.chmod(0o700)
        folder = top / version
        if folder.is_symlink():
            raise UpdateError("update_unsafe", f"{folder} is a symbolic link. Cannot create a temporary "
                                               "environment here.")
        shutil.rmtree(folder, ignore_errors=True)
        folder.mkdir(mode=0o700)
        return folder

    def _hashes(self, version: str) -> dict[str, list[str]]:
        names = [PACKAGE, *([WEB] if "web" in self.kind.extras else [])]
        found = {name: wheel_hashes(self.get, name, version) for name in names}
        missing = [name for name, hashes in found.items() if not hashes]
        if missing:
            raise NetworkError(f"PyPI has no wheel for {', '.join(missing)} {version}")
        return found

    def _venv_python(self, venv: Path) -> str:
        return str(venv / ("Scripts" if self.windows else "bin") / ("python.exe" if self.windows else "python"))

    def _wait_idle(self) -> bool:
        """Служба: ждать простоя (не дольше IDLE_WAIT) — пробный прогон миграций берёт замки таблиц. CLI — сразу."""
        if self.idle is None:
            return True
        waited = 0.0
        while not self.idle():
            if waited >= IDLE_WAIT:
                return False
            self.sleep(TICK)
            waited += TICK
        return True

    def _run_all(self, commands: Sequence[Sequence[str]]) -> Step:
        step = Step(0, "")
        for argv in commands:
            step = self.run(list(argv))
            if step.returncode != 0:
                return step
        return step

    def _install(self, version: str) -> None:
        kind = self.kind
        try:
            folder = self._folder(version)
        except UpdateError as e:
            return self._set("available", f"Update to {version} postponed: {e}", "unsafe folder", version)
        try:
            hashes = self._hashes(version)
        except NetworkError as e:
            return self._set("available", f"Update to {version} postponed: {e}", "pypi unavailable", version)
        wanted = folder / "requirements.txt"
        wanted.write_text(requirements(version, hashes), encoding="utf-8")
        self._set(None, None, "install start", version, detail=" ".join(kind.command(version, self.python))
                  + " (sha256: " + ", ".join(f"{n} {' '.join(h)}" for n, h in hashes.items()) + ")")
        venv = folder / "venv"
        python = self._venv_python(venv)
        trial = self._run_all([[self.python, "-m", "venv", str(venv)],
                               *kind.steps(version, str(wanted), base=[python, "-m", "pip", "install",
                                                                       "--disable-pip-version-check"])])
        if trial.returncode != 0:
            return self._set("available", f"Update to {version} postponed: could not build the temporary environment: "
                             f"{trial.output[-300:]}", "trial failed", version, detail=trial.output)
        if not self._wait_idle():
            return self._set("available", f"Check of {version} postponed: the service did not become idle within "
                             f"{IDLE_WAIT / 60:g} min", "check postponed", version)
        step = self.run([python, "-I", "-m", "amemo.service", "--check"], timeout=CHECK_TIMEOUT, cwd=str(folder))
        if step.returncode == CHECK_TEMPORARY:
            return self._set("available", f"Check of {version} postponed: {step.output[-300:]}", "check postponed",
                             version, detail=step.output)
        if step.returncode == CHECK_LIMITED:
            return self._set("available", f"Update to {version} was not installed: {step.output[-400:]}",
                             "check limited", version, detail=step.output)
        report = None
        if step.returncode == 0:
            with contextlib.suppress(ValueError, IndexError):
                report = json.loads(step.stdout.strip().splitlines()[-1])
        if not isinstance(report, dict) or report.get("version") != version:
            return self._set("failed", f"Update to {version} failed: the new version failed its check: "
                             f"{step.output[-500:]}", "check failed", version, detail=step.output)
        if "web" in kind.extras and not report.get("ui"):
            return self._set("failed", f"Update to {version} failed: missing web interface build.", "check failed",
                             version)
        migrations = bool(report.get("migrations"))
        if migrations:
            problem = self.backup_problem()        # сам бэкап — прямо перед перезапуском (watch)
            if problem is not None:
                return self._set("available", None, "backup required", version, detail=problem.detail,
                                 backup_needed={"version": version, "reason": problem.detail, "issue": problem.code})
        with contextlib.suppress(Exception):
            self.before_install()
        step = self._run_all(kind.steps(version, str(wanted), self.python))
        if step.returncode != 0:
            return self._rollback(version, f"In-place installation failed: {step.output[-300:]}", step.output, folder)
        found = self.versions()
        if found.get("amemo") != version or ("web" in kind.extras and found.get("amemo-web") != version):
            why = f"Found amemo {found.get('amemo')}, amemo-web {found.get('amemo-web')}. Expected {version}."
            return self._rollback(version, why, json.dumps(found), folder)
        manifest, note = None, ""
        if migrations and self.idle is None:      # CLI: перезапуска здесь нет — бэкап сразу, до запуска службы
            try:
                manifest = self._make_backup().get("manifest")
            except Exception as e:  # noqa: BLE001
                note = f" Backup failed ({e}). Run amemo backup create before starting the new version."
        if self.windows:
            message = f"Update {version} installed. Restart the service."
        else:
            message = f"Update {version} installed. The service will restart when idle."
        if migrations:
            message += (f" New migrations. Database backup: {manifest}" if manifest else
                        " New migrations: a backup is required before restart.")
        self._set("ready", message + note, "installed", version, detail=manifest and f"Backup: {manifest}",
                  installed={"version": version, "previous": self.current, "at": _iso(self.now()),
                             "migrations": migrations, "backup": manifest}, backup_needed=None)
        self._ready_since = self.clock()

    def _rollback(self, version: str, why: str, output: str, folder: Path) -> None:
        try:
            hashes = self._hashes(self.current)
            wanted = folder / "rollback.txt"
            wanted.write_text(requirements(self.current, hashes), encoding="utf-8")
            back = self._run_all(self.kind.steps(self.current, str(wanted), self.python))
        except NetworkError as e:
            back = Step(1, f"Previous release unavailable from PyPI: {e}")
        if back.returncode == 0:
            tail = f"Reinstalled the previous version ({self.current})."
        else:
            tail = f"Could not restore {self.current}. Install it manually: {self.kind.advice(self.current)}"
        return self._set("failed", f"Update to {version} failed. {why}\n{tail}", "install failed", version,
                         detail=f"{output}\nRollback: {back.returncode} {back.output}")

    def versions(self) -> dict:
        """Версии amemo и amemo-web на диске — новым процессом той же среды."""
        if self._versions is not None:
            return self._versions()
        step = self.run([self.python, "-I", "-c", VERSIONS_SCRIPT], timeout=60)
        with contextlib.suppress(ValueError, IndexError):
            found = json.loads(step.stdout.strip().splitlines()[-1])
            if isinstance(found, dict):
                return found
        return {}

    # --- служба: расписание, простой, перезапуск ---

    def startup(self) -> None:
        """Служба стартовала: завершить переход после перезапуска (или признать, что он не удался); убрать копии
        /ui прежних запусков."""
        top = self.root / VENVS
        if top.is_dir() and not top.is_symlink():
            for old in top.glob("ui-*"):
                if not old.is_symlink():
                    shutil.rmtree(old, ignore_errors=True)
        with self._lock, self._changing() as data:
            installed = data.get("installed") or {}
            state = data.get("state")
            if state in ("ready", "restarting") and installed.get("version") == self.current:
                data["state"], data["message"], data["installed"] = "idle", f"amemo was updated to {self.current}", None
                self._journal(data, "restarted", self.current)
            elif state in ("ready", "restarting"):
                # перезапуск (свой или ручной) поднял не ту версию: ещё раз — по кругу, поэтому только сообщить
                data["state"] = "failed"
                data["message"] = f"After restart, amemo is running {self.current}."
                if installed.get("version"):
                    data["message"] += f" Expected {installed['version']}."
                if installed.get("backup"):
                    data["message"] += (f" Database backup: {installed['backup']}. "
                                        f"To restore it, run amemo backup restore {installed['backup']}")
                data["installed"] = None
                self._journal(data, "restart failed", installed.get("version"))
            if self._latest(data) is None and data.get("state") == "available":
                data["state"], data["message"] = "idle", None

    def scheduled(self) -> dict:
        """Плановая проверка; доступна версия и включено автообновление — поставить."""
        status = self.check()
        if status["state"] == "available" and status["auto"] and self.kind.can_install:
            try:
                version = self.ready_to_install()
            except UpdateError as e:
                log.info("the automatic update is postponed: %s", e)
                return status
            self._installing = version
            self._install_in_background(version)
            status = self.status()
        return status

    def _restart_failed(self, data: dict, version: str | None, message: str, detail: str | None = None) -> None:
        data["state"], data["message"], data["installed"] = "failed", message, None
        self._journal(data, "restart failed", version, detail)
        self.baseline = self.disk()               # та же версия на диске — больше не «новая»
        self._ready_since = None
        self._restart_asked = False

    def request_restart(self) -> dict:
        """«Перезапустить» снимает только ожидание тишины. Сам перезапуск, как всегда, делает watch."""
        with self._lock:
            data = self.read()
            if not self.status(data)["can_restart"]:
                raise UpdateError("no_update", "No installed update is waiting for a restart.")
            self._restart_asked = True
            return self.status(data)

    def watch(self, idle: Callable[[], bool], free: Callable[[], bool] | None = None) -> bool:
        """Взгляд службы раз в TICK: стоит новая версия (наша установка или версия на диске сменилась) и служба
        свободна (idle; через READY_CEILING в ready хватает free — нет запросов в работе и пул свободен) — бэкап,
        если у версии новые миграции, и перезапуск (os.execv). True — перезапуск начат (в тестах execv подставной)."""
        if not self.kind.can_install or self._installing:
            return False
        data = self.read()
        if data.get("state") != "ready":
            disk = self.disk()
            if disk is None or disk == self.baseline or self._install_busy():
                return False
            with self._lock, self._changing() as data:
                data["state"] = "ready"
                data["message"] = (f"Update {disk} installed. "
                                   + ("Restart the service." if self.windows else "The service will restart when idle."))
                # поставил кто-то другой: есть ли новые миграции — неизвестно, поэтому бэкап — как при них
                data["installed"] = {"version": disk, "previous": self.current, "at": _iso(self.now()),
                                     "migrations": None, "backup": None}
                self._journal(data, "installed elsewhere", disk)
        if self._ready_since is None:
            self._ready_since = self.clock()
        if self.windows:
            return False                      # перезапуск на Windows — вручную: os.execv там не заменяет процесс
        patient = self._restart_asked or self.clock() - self._ready_since >= READY_CEILING
        if not (idle() or (patient and free is not None and free())):
            return False
        installed = dict(data.get("installed") or {})
        version = installed.get("version")
        manifest = installed.get("backup")
        if installed.get("migrations") is not False:
            blocked = self.backup_problem()
            problem = blocked.detail if blocked else None
            if problem is None:
                try:
                    manifest = self._make_backup().get("manifest")
                except Exception as e:  # noqa: BLE001 — BackupError, OSError
                    problem = str(e)
            if problem is not None:
                with self._lock, self._changing() as data:
                    self._restart_failed(data, version, f"Backup before restart into {version} failed: {problem}"
                                         ". The service has not restarted. Run amemo backup create, then "
                                         "restart the service manually.", problem)
                return False
        with self._lock, self._changing() as data:
            data["state"], data["message"] = "restarting", f"Restarting into {version}."
            data["installed"] = {**installed, "backup": manifest}
            self._journal(data, "restart", version, manifest and f"Backup: {manifest}")
        with contextlib.suppress(Exception):
            self.before_restart()
        for handler in logging.getLogger().handlers:
            with contextlib.suppress(Exception):
                handler.flush()
        try:
            self.execv(self.python, [self.python, *self.argv])
        except OSError as e:
            with self._lock, self._changing() as data:
                self._restart_failed(data, version, f"Restart failed: {e}. Restart the service manually.", str(e))
            return False
        return True


class Activity:
    """Сколько запросов HTTP идёт и когда закончился последний — для простоя (watch). Считает слой Track.

    working и worked — то же, но только о запросах, в которых кто-то работает (не GET и не Track.OWN): открытая
    страница сама всё время читает, и по чтению не видно, занят ли человек. По ним выбирает минуту работа в фоне
    (capture_work)."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self.clock = clock
        self.inflight = self.working = 0
        self.last = self.worked = clock()

    def quiet_for(self, seconds: float) -> bool:
        return self.inflight == 0 and self.clock() - self.last >= seconds

    def calm_for(self, seconds: float) -> bool:
        return self.working == 0 and self.clock() - self.worked >= seconds


class Track:
    """Промежуточный слой ASGI над Activity. Не считаются: поток событий MCP (GET /mcp висит всегда), /health (его
    опрашивает compose), GET /api/v1/updates (его опрашивает веб, пока ждёт перезапуска), GET /api/v1/autobackup (его
    опрашивают открытые настройки) и поток «кто правит» (GET /api/v1/live). Посылки канала (POST /api/v1/live)
    считаются: обновление их ждёт."""

    QUIET = frozenset({("GET", "/mcp"), ("GET", "/health"), ("GET", "/api/v1/updates"), ("GET", "/api/v1/autobackup"),
                       ("GET", "/api/v1/live")})   # an open stream of who edits does not hold an update back
    # страница шлёт их сама, пока открыта: канал бьётся, а открытый разговор читается с отметкой «прочитано»
    OWN = re.compile(r"/api/v1/(live|catalyst/dialogue/threads/[^/]+)")

    def __init__(self, app, *, activity: Activity) -> None:
        self.app = app
        self.activity = activity

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http" or (scope["method"], scope["path"]) in self.QUIET:
            await self.app(scope, receive, send)
            return
        work = scope["method"] not in ("GET", "HEAD") and not self.OWN.fullmatch(scope["path"])
        self.activity.inflight += 1
        self.activity.working += work
        try:
            await self.app(scope, receive, send)
        finally:
            self.activity.inflight -= 1
            self.activity.working -= work
            self.activity.last = self.activity.clock()
            if work:
                self.activity.worked = self.activity.last


def pool_idle(pool) -> bool:
    """Ни одного занятого соединения пула (нет открытой транзакции, в том числе записи) и никто не ждёт."""
    if pool is None:
        return True
    stats = pool.get_stats()
    return stats.get("requests_waiting", 0) == 0 and stats.get("pool_available", 0) >= stats.get("pool_size", 0)
