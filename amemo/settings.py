"""Настройки службы, CLI и хуков (спецификация подпроекта 4, разд. 2) и файл токенов общей службы (разд. 3.1).

Порядок источников: явный аргумент → окружение (AMEMO_…) → amemo.toml ($AMEMO_CONFIG, затем ~/.config/amemo/amemo.toml).
Ключи amemo.toml — имена полей Settings (dsn, data, docs, state, backups, host, port, agent, model_agent, ui_origins,
allowed_hosts, tokens, query_log, state_quota, ocr, ocr_data, ocr_languages, lang, auto_update, pg_bin, pg_data,
public_url, trusted_proxies, cloud_port, backend, outside_private);
неизвестный ключ — ошибка, а не тихий пропуск опечатки. Относительный путь в amemo.toml считается
от папки файла, в окружении и аргументе — от текущей папки; «~» раскрывается везде.

Распознавание сканов (OCR) — расширение на выбор: ocr = none | tesseract (cloud зарезервирован и пока — ошибка
настройки). Не задано — auto: tesseract, если языковые данные найдены (sources.ocr_setup), иначе none. Данные —
ocr_data (по умолчанию ~/.local/share/amemo/tessdata, рядом с хранилищем копий; ставит amemo ocr install), затем
TESSDATA_PREFIX и системный tesseract; языки — ocr_languages (по умолчанию rus, eng).

Обновления (amemo/updates.py): auto_update = true по умолчанию — служба ставит новую версию сама; false — только
сообщает о ней. Переключатель в вебе пишет в AMEMO_STATE/updates.json, а не сюда: конфиг пользователя служба
не переписывает. Выключено здесь — выключено, что бы ни говорил переключатель.

Свой PostgreSQL (amemo setup, amemo/localpg.py): pg_bin — каталог программ PostgreSQL 18+ (initdb, pg_ctl, postgres,
клиент pg_dump для бэкапа), pg_data — каталог кластера; amemo pg start|stop|status управляет им. AMEMO_PG_BIN — та же
переменная, что и у бэкапа.

Токены общей службы — amemo-tokens.toml с правами 0600: строки [[token]] с hash = "sha256:…", agent и write. Сам токен
в файле не хранится: служба сравнивает sha256 предъявленного токена с записанными. Файл принадлежит пользователю
службы (или root); права и владелец проверяются по уже открытому файлу (fstat), а не по имени: между проверкой
и чтением файл не подменить.

Сервер команды (amemo/team.py, спецификация 2026-12-13-amemo-team-crystal-service-design): public_url — внешний адрес
службы (https://team.example.org, без пути); по нему служба проверяет Host и Origin, а в режиме команды на адресе
не loopback без https в public_url не запускается. trusted_proxies — адреса или сети обратного прокси: только от
них служба берёт адрес клиента из X-Forwarded-For.

Сервер без подключения (remote.outside: заявка, её ответ, страница чужого кристалла) по частному адресу не
спрашивается. outside_private — имена, которым частный адрес разрешён (стенд, сервер в своей сети); по умолчанию пусто.
"""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import logging
import os
import re
import stat
import tomllib
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping
from urllib.parse import urlsplit

from . import portable

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8767            # 8765 на машинах разработчиков часто занят другими службами
DEFAULT_MODEL_AGENT = "model:local"
FALLBACK_NAME = "local"        # имя человека, если от имени пользователя ОС ничего не осталось
QUERY_LOG_OFF = "off"
DEFAULT_STATE_QUOTA = 10 << 30     # байт подборок и загрузок одного владельца в AMEMO_STATE (10 ГиБ)
OCR_MODES = ("none", "tesseract")     # ocr; не задан — OCR_AUTO
OCR_AUTO = "auto"
OCR_RESERVED = ("cloud",)              # облачное распознавание — позже: сейчас ошибка «ещё не поддерживается»
DEFAULT_OCR_LANGUAGES = ("rus", "eng")
OCR_LANGUAGE = re.compile(r"[a-z_]{3,}")  # код языка tessdata: rus, eng, chi_sim
QUOTA_UNITS = {"": 1, "k": 1 << 10, "kib": 1 << 10, "m": 1 << 20, "mib": 1 << 20, "g": 1 << 30, "gib": 1 << 30,
               "t": 1 << 40, "tib": 1 << 40}
# имя хоста по RFC 1123: метки из латиницы, цифр и «-» (не с краю), через точку; без порта, схемы и пути
HOSTNAME = re.compile(r"(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*")
# шаблоны — только целиком (fullmatch): у re.match с «$» проходит и строка с переводом строки на конце
PERSON = re.compile(r"person:[a-z0-9_.-]+")         # шаблон агента — как CHECK таблицы agent (objects.AGENT)
MODEL = re.compile(r"model:[a-z0-9_.-]+")
AGENT = re.compile(r"(person|model):[a-z0-9_.-]+")
TOKEN_HASH = re.compile(r"sha256:[0-9a-f]{64}")
log = logging.getLogger("amemo.settings")

# поле → переменная окружения; порядок — как в таблице разд. 2
ENV = {
    "dsn": "AMEMO_DSN", "data": "AMEMO_DATA", "docs": "AMEMO_DOCS", "state": "AMEMO_STATE", "backups": "AMEMO_BACKUPS",
    "host": "AMEMO_HOST", "port": "AMEMO_PORT", "agent": "AMEMO_AGENT", "model_agent": "AMEMO_MODEL_AGENT",
    "ui_origins": "AMEMO_UI_ORIGINS", "allowed_hosts": "AMEMO_ALLOWED_HOSTS", "tokens": "AMEMO_TOKENS",
    "query_log": "AMEMO_QUERY_LOG", "state_quota": "AMEMO_STATE_QUOTA",
    "ocr": "AMEMO_OCR", "ocr_data": "AMEMO_OCR_DATA", "ocr_languages": "AMEMO_OCR_LANGUAGES",
    "lang": "AMEMO_LANG", "auto_update": "AMEMO_AUTO_UPDATE",
    "pg_bin": "AMEMO_PG_BIN", "pg_data": "AMEMO_PG_DATA",
    "public_url": "AMEMO_PUBLIC_URL", "trusted_proxies": "AMEMO_TRUSTED_PROXIES",
    "cloud_port": "AMEMO_CLOUD_PORT", "backend": "AMEMO_BACKEND",
    "outside_private": "AMEMO_OUTSIDE_PRIVATE",
}
BACKENDS = ("fastembed", "none")        # backend: смысловой поиск; none — выключен (embed.get_provider)
BOOLEAN = {"true": True, "1": True, "yes": True, "on": True, "false": False, "0": False, "no": False, "off": False}


class SettingsError(ValueError):
    """Неверная настройка; сообщение называет источник (аргумент, переменную окружения или файл)."""

    line: int | None = None


@dataclass(frozen=True)
class Settings:
    dsn: str | None                 # обязательна для базы; проверяет тот, кому она нужна (create_app, CLI)
    data: Path                      # хранилище копий объектов
    docs: Path | None               # папка документов; без неё источник с path получает source_unresolved
    state: Path                     # загрузки, подборки, журнал запросов
    backups: Path
    host: str                       # адрес привязки: IPv4, IPv6 (без скобок) или имя, без порта
    port: int
    agent: str                      # человек локальной службы: person:…
    model_agent: str                # клиенты без cookie и токена: model:…
    ui_origins: tuple[str, ...]     # разрешённые источники интерфейса (dev-сервер веба), без «/» в конце
    allowed_hosts: tuple[str, ...]  # имена в Host сверх локальных и адреса привязки (compose: имя службы)
    tokens: Path | None             # файл токенов общей службы; None — локальная служба
    query_log: Path | None          # журнал запросов; None — выключен (AMEMO_QUERY_LOG=off)
    state_quota: int                # байт подборок и загрузок одного владельца в AMEMO_STATE
    ocr: str                        # распознавание сканов: none | tesseract | auto (не задано — по данным)
    ocr_data: Path                  # языковые данные tesseract (amemo ocr install); сверх них — системные
    ocr_languages: tuple[str, ...]  # языки tessdata по порядку: rus, eng
    lang: str | None                # язык подписей CLI и MCP без явного (ru | en); None — ru, затем en (amemo.lang)
    config: Path | None             # прочитанный amemo.toml, если был
    auto_update: bool = True        # ставить новые версии самой (amemo/updates.py); false — только сообщать
    pg_bin: Path | None = None      # программы PostgreSQL: свой кластер (amemo setup, amemo pg) и клиент бэкапа
    pg_data: Path | None = None     # каталог своего кластера PostgreSQL (amemo setup); None — база чужая
    public_url: str | None = None   # внешний адрес службы (сервер команды): https://host[:port], без «/» в конце
    trusted_proxies: tuple[str, ...] = ()   # адреса и сети обратного прокси (X-Forwarded-For — только от них)
    # облачный порт (доступ из облачных чатов, amemo/oauth.py): только 127.0.0.1, туда смотрит туннель; всё, что
    # пришло на него, — облачный запрос (session.Guard). None — не слушается (AMEMO_CLOUD_PORT=off)
    cloud_port: int | None = None
    # смысловой поиск (embed.get_provider): fastembed — включён, none — выключен; None — не задано (включён). Значение
    # не проверяется здесь: неизвестное называет embed.get_provider, как и раньше у AMEMO_BACKEND
    backend: str | None = None
    config_file: Path | None = None     # amemo.toml, который читается и пишется (config_path), даже если его ещё нет
    fixed: frozenset = frozenset()      # поля, заданные аргументом или окружением: файл их не меняет
    outside_private: tuple[str, ...] = ()   # имена, которым remote.outside разрешает частный адрес; пусто — никому


@dataclass(frozen=True)
class Token:
    hash: str
    agent: str
    write: bool


def load(env: Mapping[str, str] | None = None, **explicit) -> Settings:
    """Настройки из явных аргументов (None — не задан), окружения env (по умолчанию os.environ) и amemo.toml."""
    env = os.environ if env is None else env
    unknown = set(explicit) - set(ENV)
    if unknown:
        raise TypeError(f"settings.load: unknown settings {sorted(unknown)}")
    home = portable.home(env)
    config, table = _config(env, home)
    raw: dict[str, tuple[object, str, Path | None]] = {}       # поле → (значение, источник, база относительных путей)
    for name, var in ENV.items():
        if explicit.get(name) is not None:
            raw[name] = (explicit[name], f"argument {name}", None)
        elif env.get(var, "").strip():
            raw[name] = (env[var].strip(), var, None)
        elif name in table:
            raw[name] = (table[name], f"{config}: {name}", config.parent)

    def path(name: str) -> Path | None:
        if name not in raw:
            return None
        value, where, base = raw[name]
        if not isinstance(value, (str, os.PathLike)) or not str(value).strip():
            raise SettingsError(f"{where}: a path is required, got {value!r}")
        result = _expand(str(value).strip(), home)
        return base / result if base is not None and not result.is_absolute() else result

    def text(name: str, default: str | None = None) -> str | None:
        if name not in raw:
            return default
        value, where, _ = raw[name]
        if not isinstance(value, str) or not value.strip():
            raise SettingsError(f"{where}: a string is required, got {value!r}")
        return value.strip()

    state = path("state") or home / ".local" / "state" / "amemo"
    query_log = None if _is_off(raw.get("query_log")) else (path("query_log") or state / "queries.jsonl")
    return Settings(
        dsn=text("dsn"),
        # корни документов и копий — в форме без предела 260 знаков на Windows (portable.long_path)
        data=portable.long_path(path("data") or home / ".local" / "share" / "amemo" / "objects"),
        docs=portable.long_path(path("docs")),
        state=state,
        backups=path("backups") or state / "backups",
        host=_host(raw.get("host")),
        port=_port(raw.get("port")),
        agent=_agent(raw.get("agent"), PERSON, "person:", default=default_agent(env)),
        model_agent=_agent(raw.get("model_agent"), MODEL, "model:", default=DEFAULT_MODEL_AGENT),
        ui_origins=_origins(raw.get("ui_origins")),
        allowed_hosts=_allowed_hosts(raw.get("allowed_hosts")),
        tokens=path("tokens"),
        query_log=query_log,
        state_quota=_quota(raw.get("state_quota")),
        lang=_lang(raw.get("lang")),
        config=config,
        ocr=_ocr(raw.get("ocr")),
        ocr_data=path("ocr_data") or home / ".local" / "share" / "amemo" / "tessdata",
        ocr_languages=_ocr_languages(raw.get("ocr_languages")),
        auto_update=_bool(raw.get("auto_update"), default=True),
        pg_bin=path("pg_bin"),
        pg_data=path("pg_data"),
        public_url=_public_url(raw.get("public_url")),
        trusted_proxies=_proxies(raw.get("trusted_proxies")),
        cloud_port=_cloud_port(raw.get("cloud_port"), _port(raw.get("port"))),
        backend=text("backend"),
        config_file=config or config_path(env),
        fixed=frozenset(n for n, (_, where, base) in raw.items() if base is None),
        outside_private=_outside_private(raw.get("outside_private")),
    )


def default_agent(env: Mapping[str, str] | None = None) -> str:
    """person: + имя пользователя ОС, приведённое к шаблону агента: без диакритики, строчными, прочие знаки — «-»."""
    return "person:" + agent_name(_os_user(os.environ if env is None else env))


def agent_name(raw: str) -> str:
    """Имя для шаблона агента [a-z0-9_.-]+ из произвольной строки; пустой результат — FALLBACK_NAME."""
    plain = "".join(ch for ch in unicodedata.normalize("NFKD", raw) if not unicodedata.combining(ch))
    name = re.sub(r"[^a-z0-9_.-]+", "-", plain.lower()).strip("-")
    return name or FALLBACK_NAME


def token_hash(token: str) -> str:
    """Запись токена в файле: sha256 его текста (UTF-8)."""
    return "sha256:" + hashlib.sha256(token.encode("utf-8")).hexdigest()


def load_tokens(path: Path | str) -> tuple[Token, ...]:
    """Токены из amemo-tokens.toml; нет файла или он неверен — SettingsError с местом."""
    path = Path(path)
    try:
        # O_NONBLOCK: канал (FIFO) на месте файла не вешает запуск — открытие возвращается сразу, а S_ISREG по fstat
        # отвергает его до чтения
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_CLOEXEC", 0) | portable.O_BINARY)
        with os.fdopen(fd, "rb") as f:
            info = os.fstat(f.fileno())          # права и владелец — того файла, который читаем
            raw = f.read() if stat.S_ISREG(info.st_mode) else None
    except FileNotFoundError:
        raise SettingsError(f"{path}: no tokens file — create a token (amemo token create) or remove AMEMO_TOKENS")
    except OSError as e:
        raise SettingsError(f"{path}: not readable: {e}") from e
    if raw is None:
        raise SettingsError(f"{path}: not a regular file")
    if os.name == "posix":
        # кто может писать в файл, тот впишет свой токен с правом записи; хэши сами по себе не раскрывают токены.
        # Чужой файл (владелец — другой пользователь, кроме root) его владелец перепишет когда угодно.
        # На Windows st_uid и биты прав не отражают доступ (его задают ACL): файл в профиле пользователя
        # (%USERPROFILE%) другим пользователям по умолчанию закрыт, а проверять ACL — не дело amemo
        if info.st_uid not in (os.getuid(), 0):
            raise SettingsError(f"{path}: the tokens file belongs to another user (uid {info.st_uid}) — "
                                f"create it as the user of the service")
        if info.st_mode & 0o022:
            raise SettingsError(f"{path}: the tokens file is writable by other users — chmod 600 {path}")
        if info.st_mode & 0o044:
            log.warning("%s: the tokens file is readable by other users — chmod 600 %s", path, path)
    try:
        data = tomllib.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, tomllib.TOMLDecodeError) as e:
        raise SettingsError(f"{path}: not readable: {e}") from e
    entries = data.get("token", [])
    if set(data) - {"token"} or not isinstance(entries, list):
        raise SettingsError(f"{path}: only [[token]] tables are allowed")
    tokens = []
    for i, entry in enumerate(entries, 1):
        where = f"{path}: token {i}"
        if not isinstance(entry, dict):
            raise SettingsError(f"{where}: a [[token]] table is required")
        if not isinstance(entry.get("hash"), str) or not TOKEN_HASH.fullmatch(entry["hash"]):
            raise SettingsError(f"{where}: hash — sha256:<64 hexadecimal characters> is required")
        if not isinstance(entry.get("agent"), str) or not AGENT.fullmatch(entry["agent"]):
            raise SettingsError(f"{where}: agent {entry.get('agent')!r} — person:<name> or model:<name> is required")
        write = entry.get("write", False)              # без явного права — только чтение
        if not isinstance(write, bool):
            raise SettingsError(f"{where}: write — true or false is required")
        tokens.append(Token(entry["hash"], entry["agent"], write))
    return tuple(tokens)


def match_token(tokens: tuple[Token, ...], token: str) -> Token | None:
    """Запись предъявленного токена или None. Сравниваются все записи, без раннего выхода."""
    digest = token_hash(token)
    found = None
    for entry in tokens:
        if hmac.compare_digest(entry.hash, digest):
            found = entry
    return found


def _os_user(env: Mapping[str, str]) -> str:
    # как getpass.getuser, но по переданному окружению: тесты и CLI не зависят от окружения процесса
    for var in ("LOGNAME", "USER", "LNAME", "USERNAME"):
        if env.get(var):
            return env[var]
    try:
        import pwd
    except ImportError:                   # Windows: модуля pwd нет — имя, которое знает ОС
        import getpass
        try:
            return getpass.getuser()
        except (ImportError, KeyError, OSError):
            return ""
    try:
        return pwd.getpwuid(os.getuid()).pw_name
    except (KeyError, OSError):
        return ""


def _expand(value: str, home: Path) -> Path:
    # «~» — домашняя папка из того же окружения, что и HOME настроек, а не из окружения процесса
    if value == "~" or value.startswith(("~/", "~" + os.sep)):
        return Path(str(home) + value[1:])
    return Path(value)


def config_path(env: Mapping[str, str] | None = None) -> Path:
    """amemo.toml, который читает load: $AMEMO_CONFIG или ~/.config/amemo/amemo.toml (HOME окружения)."""
    env = os.environ if env is None else env
    home = portable.home(env)
    explicit = env.get("AMEMO_CONFIG", "").strip()
    return _expand(explicit, home) if explicit else home / ".config" / "amemo" / "amemo.toml"


_FILE_CACHE: dict[Path, tuple[float, dict]] = {}


def file_value(key: str, env: Mapping[str, str] | None = None):
    """Значение ключа key из amemo.toml (без окружения и проверок) — для мест без Settings в руках
    (embed.get_provider); файл перечитывается, только когда изменился. Нет файла или он не читается — None."""
    path = config_path(env)
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return None
    cached = _FILE_CACHE.get(path)
    if cached is None or cached[0] != mtime:
        try:
            cached = (mtime, tomllib.loads(path.read_text(encoding="utf-8")))
        except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError):
            return None
        _FILE_CACHE[path] = cached
    return cached[1].get(key)


def write_config(path: Path, values: dict) -> None:
    """Задать (значение) или убрать (None) ключи верхнего уровня amemo.toml, не трогая остального: строки этих
    ключей заменяются, чужие ключи и комментарии остаются; запись — временный файл рядом и переименование.
    Файл-симлинк правится в своей цели. Правка задела бы чужое или файл не читается — SettingsError."""
    import json
    import secrets

    unknown = set(values) - set(ENV)
    if unknown:
        raise SettingsError(f"unknown settings {sorted(unknown)}")
    target = Path(os.path.realpath(path)) if path.is_symlink() else path
    if not target.exists() and all(v is None for v in values.values()):
        return                                     # убирать нечего: файла настроек нет
    text = target.read_text(encoding="utf-8") if target.exists() else ""
    try:
        before = tomllib.loads(text)
    except tomllib.TOMLDecodeError as e:
        error = SettingsError(f"{target}: not readable as TOML ({e}) — fix the file by hand")
        # До Python 3.14 номер строки есть только в сообщении tomllib.
        match = re.search(r"\(at line (\d+), column \d+\)$", str(e))
        error.line = getattr(e, "lineno", None) or (int(match[1]) if match else None)
        raise error from None
    key = re.compile(r"\s*(" + "|".join(re.escape(k) for k in values) + r")\s*=")
    lines, skip = [], False
    for line in text.splitlines():
        if skip:                                   # продолжение многострочного списка, например ocr_languages = [
            skip = "]" not in line
            continue
        if key.match(line):
            skip = line.count("[") > line.count("]")
            continue
        lines.append(line)
    while lines and not lines[-1].strip():
        lines.pop()
    if not lines:
        lines.append("# amemo settings")
    for name, value in values.items():
        if value is not None:
            lines.append(f"{name} = {json.dumps(value, ensure_ascii=False)}")
    result = "\n".join(lines) + "\n"
    try:
        after = tomllib.loads(result)
    except tomllib.TOMLDecodeError:              # ключ в кавычках, многострочная строка, «[» в комментарии (M7)
        after = None
    expected = {k: v for k, v in before.items() if k not in values}
    expected.update({k: v for k, v in values.items() if v is not None})
    if after != expected:                         # правка строк задела чужое — не пишем
        raise SettingsError(f"{target}: {', '.join(values)} could not be edited without touching the rest — write "
                            f"them by hand: {', '.join(f'{k} = {json.dumps(v, ensure_ascii=False)}' for k, v in values.items() if v is not None)}")
    tmp = target.with_name(f".{target.name}.{secrets.token_hex(6)}.tmp")
    try:
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        mode = (target.stat().st_mode & 0o777) if target.exists() else 0o600   # в amemo.toml бывает пароль DSN
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | portable.O_BINARY, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
                f.write(result)
                f.flush()
                os.fsync(f.fileno())
            os.chmod(tmp, mode)
            os.replace(tmp, target)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
    except OSError as e:                          # файл или папка только для чтения (M7): ответ, а не 500
        raise SettingsError(f"{target}: cannot be written ({e.strerror or e}) — change it by hand") from None


def _config(env: Mapping[str, str], home: Path) -> tuple[Path | None, dict]:
    explicit = env.get("AMEMO_CONFIG", "").strip()
    path = _expand(explicit, home) if explicit else home / ".config" / "amemo" / "amemo.toml"
    if not path.is_file():
        if explicit:
            raise SettingsError(f"AMEMO_CONFIG: no file {path}")
        return None, {}
    try:
        table = tomllib.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as e:
        raise SettingsError(f"{path}: not readable as TOML: {e}") from e
    unknown = set(table) - set(ENV)
    if unknown:
        raise SettingsError(f"{path}: unknown keys {', '.join(sorted(unknown))}; "
                            f"allowed are {', '.join(ENV)}")
    return path, table


def _is_off(entry) -> bool:
    return entry is not None and isinstance(entry[0], str) and entry[0].strip().lower() == QUERY_LOG_OFF


def _cloud_port(entry, port: int) -> int | None:
    """Облачный порт: по умолчанию следующий за портом службы; off — не слушать; совпасть с портом службы нельзя."""
    if entry is None:
        return port + 1 if port < 65535 else None
    value, where, _ = entry
    if isinstance(value, str) and value.strip().lower() == "off":
        return None
    cloud = _port(entry)
    if cloud == port:
        raise SettingsError(f"{where}: the cloud port must differ from the service port {port}")
    return cloud


def _port(entry) -> int:
    if entry is None:
        return DEFAULT_PORT
    value, where, _ = entry
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        raise SettingsError(f"{where}: the port is an integer, got {value!r}")
    try:
        port = int(value)
    except ValueError:
        raise SettingsError(f"{where}: the port is an integer, got {value!r}") from None
    if not 1 <= port <= 65535:
        raise SettingsError(f"{where}: port {port} — from 1 to 65535 is required")
    return port


def _agent(entry, pattern: re.Pattern, prefix: str, *, default: str) -> str:
    if entry is None:
        return default
    value, where, _ = entry
    if not isinstance(value, str) or not pattern.fullmatch(value.strip()):
        raise SettingsError(f"{where}: agent {value!r} — {prefix}<name> of lowercase Latin letters, digits, «_.-» is required")
    return value.strip()


def _origins(entry) -> tuple[str, ...]:
    if entry is None:
        return ()
    value, where, _ = entry
    items = _list(value, where, "origins")
    origins = []
    for item in (item.strip() for item in items):
        if not item:
            continue
        origin = item.rstrip("/").lower()
        parts = urlsplit(origin)
        if parts.scheme not in ("http", "https") or not parts.netloc or parts.path or parts.query or parts.fragment:
            raise SettingsError(f"{where}: origin {item!r} — the form http://host:port is required, without a path")
        origins.append(origin)
    return tuple(dict.fromkeys(origins))


def host_value(value: str) -> str | None:
    """Адрес или имя хоста без порта, строчными; IPv6 — без скобок («[::1]» → «::1»). Не адрес и не имя — None."""
    host = value.strip().lower()
    if host.startswith("[") and host.endswith("]"):
        host = host[1:-1]
        try:
            return str(ipaddress.IPv6Address(host)) if "%" not in host else None
        except ValueError:
            return None
    try:
        return str(ipaddress.ip_address(host)) if "%" not in host else None
    except ValueError:
        pass
    return host if HOSTNAME.fullmatch(host) and not host.replace(".", "").isdigit() else None


def _host(entry) -> str:
    if entry is None:
        return DEFAULT_HOST
    value, where, _ = entry
    host = host_value(value) if isinstance(value, str) else None
    if host is None:
        raise SettingsError(f"{where}: address {value!r} — IPv4, IPv6 or a host name is required, without a port and a scheme "
                            f"(the port is AMEMO_PORT)")
    return host


def _list(value, where: str, what: str) -> list[str]:
    if isinstance(value, str):
        return value.split(",")
    if isinstance(value, (list, tuple)) and all(isinstance(item, str) for item in value):
        return list(value)
    raise SettingsError(f"{where}: a list of {what} or a comma-separated string is required, got {value!r}")


def _allowed_hosts(entry) -> tuple[str, ...]:
    if entry is None:
        return ()
    value, where, _ = entry
    hosts = []
    for item in (item.strip() for item in _list(value, where, "names")):
        if not item:
            continue
        host = host_value(item)
        if host is None:
            raise SettingsError(f"{where}: {item!r} — a host name or an address without a port and a scheme is required: Host is compared "
                                f"by name, any port (for example amemo)")
        hosts.append(host)
    return tuple(dict.fromkeys(hosts))


def _outside_private(entry) -> tuple[str, ...]:
    if entry is None:
        return ()
    value, where, _ = entry
    names = []
    for item in (item.strip() for item in _list(value, where, "names")):
        if not item:
            continue
        host = host_value(item)
        if host is None:
            raise SettingsError(f"{where}: {item!r} — a host name or an address without a port and a scheme is "
                                f"required")
        names.append(host)
    return tuple(dict.fromkeys(names))


def _public_url(entry) -> str | None:
    if entry is None:
        return None
    value, where, _ = entry
    url = value.strip().rstrip("/") if isinstance(value, str) else ""
    parts = urlsplit(url.lower())
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.path or parts.query or parts.fragment \
            or parts.username or parts.password or host_value(parts.hostname) is None:
        raise SettingsError(f"{where}: the external address {value!r} — https://host or https://host:port is "
                            f"required, without a path")
    return url.lower()


def _proxies(entry) -> tuple[str, ...]:
    if entry is None:
        return ()
    value, where, _ = entry
    out = []
    for item in (item.strip() for item in _list(value, where, "proxy addresses")):
        if not item:
            continue
        try:
            out.append(str(ipaddress.ip_network(item, strict=False)))
        except ValueError:
            raise SettingsError(f"{where}: {item!r} — an IP address or a network (172.30.0.2, 10.0.0.0/24) is "
                                f"required") from None
    return tuple(dict.fromkeys(out))


def _lang(entry) -> str | None:
    from . import lang

    if entry is None:
        return None
    value, where, _ = entry
    try:
        return lang.check(value)
    except lang.LangError:
        raise SettingsError(f"{where}: language {value!r} — allowed are {', '.join(lang.LANGS)}") from None


def _quota(entry) -> int:
    if entry is None:
        return DEFAULT_STATE_QUOTA
    value, where, _ = entry
    if isinstance(value, int) and not isinstance(value, bool):
        number, unit = value, ""
    elif isinstance(value, str) and (found := re.fullmatch(r"\s*([0-9]+)\s*([a-zA-Z]*)\s*", value)):
        number, unit = int(found[1]), found[2].lower()
    else:
        number, unit = None, ""
    if number is None or unit not in QUOTA_UNITS or number <= 0:
        raise SettingsError(f"{where}: limit {value!r} — an integer number of bytes above zero, or with a unit, is required "
                            f"(500M, 10G, 1T — binary: MiB, GiB, TiB)")
    return number * QUOTA_UNITS[unit]


def _bool(entry, *, default: bool) -> bool:
    if entry is None:
        return default
    value, where, _ = entry
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.strip().lower() in BOOLEAN:
        return BOOLEAN[value.strip().lower()]
    raise SettingsError(f"{where}: true or false is required, got {value!r}")


def _ocr(entry) -> str:
    if entry is None:
        return OCR_AUTO
    value, where, _ = entry
    mode = value.strip().lower() if isinstance(value, str) else None
    if mode in OCR_RESERVED:
        raise SettingsError(f"{where}: recognition {mode!r} is not supported yet — allowed are "
                            f"{', '.join(OCR_MODES)} (tesseract languages: amemo ocr install rus eng)")
    if mode not in OCR_MODES:
        raise SettingsError(f"{where}: scan recognition {value!r} — {' or '.join(OCR_MODES)} is required")
    return mode


def ocr_language_list(value) -> list[str]:
    """Языки из строки («rus+eng», «rus,eng», «rus eng») или списка; без проверки кодов."""
    items = value if isinstance(value, (list, tuple)) else re.split(r"[+,\s]+", value)
    return [item.strip() for item in items if item.strip()]


def _ocr_languages(entry) -> tuple[str, ...]:
    if entry is None:
        return DEFAULT_OCR_LANGUAGES
    value, where, _ = entry
    if not (isinstance(value, str) or isinstance(value, (list, tuple)) and all(isinstance(x, str) for x in value)):
        raise SettingsError(f"{where}: a list of tessdata languages or a string «rus+eng» is required, got {value!r}")
    languages = ocr_language_list(value)
    for lang in languages:
        if not OCR_LANGUAGE.fullmatch(lang):
            raise SettingsError(f"{where}: language {lang!r} — a tessdata code of lowercase Latin letters and «_» is required "
                                f"(rus, eng, chi_sim)")
    if not languages:
        raise SettingsError(f"{where}: the list of languages is empty — remove the setting or set ocr = \"none\"")
    return tuple(dict.fromkeys(languages))
