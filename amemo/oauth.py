"""Вход облачных чатов по OAuth (план 2026-12-15-amemo-cloud-access): служба amemo — защищённый ресурс и сервер
авторизации по разделу авторизации MCP 2026-07-28 (OAuth 2.1, PKCE S256, RFC 8707, RFC 9207).

Здесь — данные и решения, без HTTP: настройка (cloud_access), клиенты (регистрация RFC 7591 и документы метаданных
клиента, CIMD), запрос входа, решение человека, код, токены, обновление с ротацией и отзывом всей цепочки при
повторе, отзыв, проверка токена и чистка. HTTP — amemo/service/http_cloud.py, решение «облачный ли запрос» —
session.Guard.

Секреты — случайные 256 бит с приставкой; в базе — только sha256. Код и ручка страницы ожидания одноразовые по
смыслу: повтор кода и повтор обновления отзывают весь выданный доступ (grant). Токены действуют, пока доступ не
отозван и адрес ресурса тот же: смена публичного адреса гасит всё выданное.

Ключ доступа (create_key) — та же выдача без входа через браузер, для приложения, которое входа не умеет: человек
называет его, выбирает право в каждом кристалле, ключ виден один раз. Ключ не привязан к адресу и действует, пока его не
удалят; outside=False — только на этом компьютере, с публичного адреса его не принимают. Ключ — не токен OAuth: точки
токенов и отзыва его не знают, а authenticate_key не берёт ничего, кроме ключа.
"""
from __future__ import annotations

import base64
import hashlib
import ipaddress
import json
import re
import secrets
import http.client
import socket
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import psycopg

from . import rights, settings as settings_
from .ids import uuid7

READ, WRITE, OFFLINE = "amemo.read", "amemo.write", "offline_access"
SCOPES = (READ, WRITE)
ACCESS_TTL = timedelta(hours=1)
REFRESH_TTL = timedelta(days=30)
CODE_TTL = timedelta(minutes=5)
REQUEST_TTL = timedelta(minutes=10)
CIMD_TTL = timedelta(hours=24)
CLIENT_TTL = timedelta(minutes=15)   # клиент без запроса входа и без доступа удаляется чисткой (NEW-7)
MAX_WAITING = 50                  # ожидающих решения запросов входа одновременно: больше — отказ
MAX_WAITING_CLIENT = 3            # из них — от одного клиента: чужой клиент не займёт все места
LAST_USED_EVERY = timedelta(minutes=1)
# повтор того же обновления в этом окне — клиент не получил ответ (сеть): выдаётся новая пара вместо потерянной, если
# её ещё не использовали; иначе повтор — отзыв всей цепочки
REFRESH_GRACE = timedelta(seconds=30)
ACCESS_PREFIX, REFRESH_PREFIX, CODE_PREFIX, HANDLE_PREFIX, CLIENT_PREFIX = "amo_", "amor_", "amoc_", "amow_", "amcl_"
KEY_PREFIX = "amk_"              # ключ доступа: /mcp на обоих портах (session.Guard)
MAX_KEYS = 20                     # действующих ключей одновременно
KEY_NAME = 60                     # знаков в названии ключа
CONFIRM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"     # без 0/O и 1/I
LOOPBACK_REDIRECT_HOSTS = frozenset({"127.0.0.1", "localhost", "[::1]"})
CIMD_LIMIT = 64 * 1024
FETCH_TIMEOUT = 5.0
CHECK_TIMEOUT = 10.0
_VERIFIER = re.compile(r"[A-Za-z0-9._~-]{43,128}")
_CHALLENGE = re.compile(r"[A-Za-z0-9_-]{43}")
_HOST = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+")


class CloudError(ValueError):
    """Неверная настройка доступа из облака (адрес, режим службы)."""


class OAuthError(Exception):
    """Ошибка OAuth в форме RFC 6749: error и error_description; status — код ответа точки токенов."""

    def __init__(self, error: str, description: str, status: int = 400) -> None:
        super().__init__(description)
        self.error, self.description, self.status = error, description, status


class NoRedirect(OAuthError):
    """Ошибку нельзя вернуть клиенту переходом: клиент неизвестен или адрес возврата не совпал. Показывается
    страница, перехода нет (защита от открытого перенаправления)."""


class RedirectError(Exception):
    """Ошибка запроса входа, которую возвращают клиенту переходом на проверенный адрес возврата."""

    def __init__(self, redirect_uri: str, state: str | None, error: str, description: str) -> None:
        super().__init__(description)
        self.redirect_uri, self.state, self.error, self.description = redirect_uri, state, error, description


@dataclass(frozen=True)
class Cloud:
    enabled: bool
    public_url: str | None
    instance: str
    checked_at: datetime | None = None
    check_ok: bool | None = None
    window_until: datetime | None = None

    @property
    def issuer(self) -> str | None:
        return self.public_url

    @property
    def resource(self) -> str | None:
        return f"{self.public_url}/mcp" if self.public_url else None

    @property
    def serving(self) -> bool:
        """Отвечают ли адреса OAuth: доступ включён и адрес задан."""
        return self.enabled and self.public_url is not None


@dataclass(frozen=True)
class Client:
    id: str
    kind: str
    name: str
    redirect_uris: tuple[str, ...]


@dataclass(frozen=True)
class Principal:
    """Приложение запроса /mcp, вошедшее по OAuth или с ключом доступа: выданный доступ и его объём."""
    grant_id: uuid.UUID
    agent: str
    client_name: str
    write: bool                            # пишет хоть в одном кристалле; в каком — amemo/rights.py
    crystals: frozenset = frozenset()      # кристаллы выдачи (amemo/cloud_scope.py)


def digest(secret: str) -> str:
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def _now() -> datetime:
    return datetime.now(timezone.utc)


# --- настройка ---

def state(conn: psycopg.Connection) -> Cloud:
    """Настройка доступа из облака; строки нет — создаётся выключенной, с новой меткой службы."""
    columns = "enabled, public_url, instance, checked_at, check_ok, window_until"
    row = conn.execute(f"SELECT {columns} FROM cloud_access").fetchone()
    if row is None:
        conn.execute("INSERT INTO cloud_access (instance) VALUES (%s) ON CONFLICT (id) DO NOTHING",
                     (secrets.token_urlsafe(24),))
        row = conn.execute(f"SELECT {columns} FROM cloud_access").fetchone()
    return Cloud(*row)


def public_url(text) -> str:
    """Публичный адрес: https://имя, без пути, запроса, пользователя и порта, кроме 443 (Claude принимает только 443).
    Имя — DNS, не адрес IP."""
    if not isinstance(text, str) or not text.strip() or len(text) > 300:
        raise CloudError("the public address is required: https://name")
    parts = urllib.parse.urlsplit(text.strip())
    if parts.scheme.lower() != "https":
        raise CloudError("the public address must start with https://")
    if parts.username or parts.password or parts.query or parts.fragment or parts.path not in ("", "/"):
        raise CloudError("the public address is only https://name: no path, query or user")
    try:
        port = parts.port
    except ValueError:
        raise CloudError("the port of the public address is wrong") from None
    if port not in (None, 443):
        raise CloudError("apps connect only on port 443: remove the port from the address")
    host = (parts.hostname or "").lower().rstrip(".")
    try:
        ipaddress.ip_address(host)
        literal = True
    except ValueError:
        literal = False
    if literal or not _HOST.fullmatch(host) or len(host) > 253 or host.rsplit(".", 1)[-1].isdigit():
        raise CloudError("the public address needs a DNS name such as amemo.example.ts.net")
    return f"https://{host}"


def configure(conn: psycopg.Connection, *, enabled: bool | None = None, address: str | None = None,
              clear_address: bool = False) -> Cloud:
    """Изменить настройку. Новый адрес сбрасывает проверку (адрес ресурса другой — прежние токены не действуют)."""
    current = state(conn)
    if address is not None:
        normalized = public_url(address)
        if normalized != current.public_url:
            conn.execute("UPDATE cloud_access SET public_url = %s, checked_at = NULL, check_ok = NULL, "
                         "changed_at = now()", (normalized,))
    elif clear_address:
        conn.execute("UPDATE cloud_access SET public_url = NULL, checked_at = NULL, check_ok = NULL, "
                     "changed_at = now()")
    if enabled is not None and enabled != current.enabled:
        conn.execute("UPDATE cloud_access SET enabled = %s, changed_at = now()", (enabled,))
    return state(conn)


def record_check(conn: psycopg.Connection, ok: bool, *, address: str) -> Cloud:
    """Итог проверки адреса — только если адрес тот же: проверка шла, пока его меняли (recheck M2)."""
    conn.execute("UPDATE cloud_access SET checked_at = now(), check_ok = %s WHERE public_url = %s", (ok, address))
    return state(conn)


def check_address(cloud: Cloud, *, opener=None) -> tuple[bool, str]:
    """Отвечает ли по публичному адресу именно эта служба: GET <адрес>/oauth/instance, метка совпадает. Без
    перенаправлений и без секретов в запросе. (ok, причина словами)."""
    if cloud.public_url is None:
        return False, "no public address yet"
    url = f"{cloud.public_url}/oauth/instance"
    try:
        body = _fetch(url, limit=4096, timeout=CHECK_TIMEOUT, opener=opener, deadline=CHECK_TIMEOUT)
    except (OSError, ValueError) as e:
        return False, f"the address does not answer: {_short(e)}"
    try:
        found = json.loads(body).get("instance")
    except (ValueError, AttributeError):
        return False, "the address answers, but not as amemo"
    if not isinstance(found, str) or not secrets.compare_digest(found, cloud.instance):
        return False, "the address answers, but it is another amemo"
    return True, "this amemo answers at the address"


# --- клиенты ---

def redirect_ok(uri) -> bool:
    """Адрес возврата: https с именем или http на петлевом адресе (RFC 8252); без фрагмента и пользователя."""
    if not isinstance(uri, str) or not 8 <= len(uri) <= 2000 or any(ch.isspace() for ch in uri):
        return False
    parts = urllib.parse.urlsplit(uri)
    if parts.fragment or parts.username or parts.password or not parts.netloc:
        return False
    host = (parts.hostname or "").lower()
    if parts.scheme == "https":
        return bool(host)
    if parts.scheme == "http":
        bracketed = f"[{host}]" if ":" in host else host
        return bracketed in LOOPBACK_REDIRECT_HOSTS
    return False


def _name(value, fallback: str) -> str:
    text = value if isinstance(value, str) else ""
    text = re.sub(r"[\x00-\x1f\x7f]+", " ", text).strip()
    return (text or fallback)[:100]


def register(conn: psycopg.Connection, body) -> dict:
    """Регистрация клиента (RFC 7591): только публичные клиенты (token_endpoint_auth_method none) — запрошенный
    иной способ заменяется на none, и ответ это называет (RFC 7591, 3.2.1)."""
    if not isinstance(body, dict):
        raise OAuthError("invalid_client_metadata", "a JSON object is required")
    uris = body.get("redirect_uris")
    if not isinstance(uris, list) or not 1 <= len(uris) <= 5 or not all(redirect_ok(u) for u in uris):
        raise OAuthError("invalid_redirect_uri", "redirect_uris: 1 to 5 https:// addresses (or http on a loopback "
                         "address), without fragments")
    grants = body.get("grant_types", ["authorization_code"])
    if not isinstance(grants, list) or "authorization_code" not in grants:
        raise OAuthError("invalid_client_metadata", "grant_types must include authorization_code")
    responses = body.get("response_types", ["code"])
    if not isinstance(responses, list) or "code" not in responses:
        raise OAuthError("invalid_client_metadata", "response_types must include code")
    client_id = CLIENT_PREFIX + secrets.token_urlsafe(24)
    name = _name(body.get("client_name"), "Unnamed client")
    unique = list(dict.fromkeys(uris))
    conn.execute("INSERT INTO oauth_client (id, kind, name, redirect_uris) VALUES (%s, 'dcr', %s, %s)",
                 (client_id, name, unique))
    issued = int(_now().timestamp())
    return {"client_id": client_id, "client_id_issued_at": issued, "client_name": name, "redirect_uris": unique,
            "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"],
            "token_endpoint_auth_method": "none"}


def is_cimd(client_id: str) -> bool:
    return client_id.startswith("https://")


def known_client(conn: psycopg.Connection, client_id) -> Client | None:
    """Клиент из базы: зарегистрированный или документ метаданных (CIMD) из кэша не старше CIMD_TTL; иначе None
    (тогда https-адрес читают fetch_client — вне соединения с базой — и store_client)."""
    if not isinstance(client_id, str) or not 8 <= len(client_id) <= 512:
        return None
    row = conn.execute("SELECT id, kind, name, redirect_uris, fetched_at FROM oauth_client WHERE id = %s",
                       (client_id,)).fetchone()
    if row is not None and (row[1] == "dcr" or row[4] is not None and row[4] > _now() - CIMD_TTL):
        return Client(row[0], row[1], row[2], tuple(row[3]))
    return None


def store_client(conn: psycopg.Connection, client_id: str, document: tuple[str, tuple[str, ...]]) -> Client:
    name, uris = document
    conn.execute("INSERT INTO oauth_client (id, kind, name, redirect_uris, fetched_at) VALUES (%s, 'cimd', %s, %s, "
                 "now()) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, redirect_uris = EXCLUDED.redirect_uris, "
                 "fetched_at = now()", (client_id, name, list(uris)))
    return Client(client_id, "cimd", name, tuple(uris))


FETCH_DEADLINE = 8.0             # с на весь запрос документа клиента: медленный сервер не держит поток дольше
FETCH_PARALLEL = 2               # документов клиентов читается одновременно; сверх — сразу отказ «занято»
FAILED_FOR = 300.0               # с: неудачный адрес документа не читается снова (отрицательный кэш)
_fetching = threading.BoundedSemaphore(FETCH_PARALLEL)
_failed: dict[str, float] = {}
_failed_lock = threading.Lock()


class Busy(Exception):
    """Уже читается FETCH_PARALLEL документов клиентов: этот запрос входа — позже."""


def fetch_client(url: str, *, fetch=None) -> tuple[str, tuple[str, ...]] | None:
    """Документ метаданных клиента вне соединения с базой: не больше FETCH_PARALLEL одновременно (иначе Busy),
    неудачный адрес — None ещё FAILED_FOR секунд, не читаясь заново."""
    now = time.monotonic()
    with _failed_lock:
        until = _failed.get(url)
        if until is not None and until > now:
            return None
        for stale in [k for k, v in _failed.items() if v <= now][:256]:
            del _failed[stale]
    if not _fetching.acquire(blocking=False):
        raise Busy("client documents are being read: try again in a moment")
    try:
        try:
            document = (fetch or fetch_cimd)(url)
        except (OSError, ValueError):
            document = None
    finally:
        _fetching.release()
    if document is None:
        with _failed_lock:
            if len(_failed) < 4096:
                _failed[url] = time.monotonic() + FAILED_FOR
    return document


def fetch_cimd(url: str, *, opener=None) -> tuple[str, tuple[str, ...]] | None:
    """Документ метаданных клиента: https, порт 443, путь не пустой; каждый адрес имени — глобальный (не сеть
    этой машины); без перенаправлений; не больше CIMD_LIMIT и не дольше FETCH_DEADLINE на весь запрос. client_id
    документа равен адресу (MCP: MUST)."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.username or parts.password or parts.fragment or parts.path in ("", "/") \
            or parts.port not in (None, 443) or not parts.hostname:
        return None
    if not _public_host(parts.hostname):
        return None
    document = json.loads(_fetch(url, limit=CIMD_LIMIT, timeout=FETCH_TIMEOUT, opener=opener,
                                 deadline=FETCH_DEADLINE))
    if not isinstance(document, dict) or document.get("client_id") != url:
        return None
    uris = document.get("redirect_uris")
    if not isinstance(uris, list) or not 1 <= len(uris) <= 5 or not all(redirect_ok(u) for u in uris):
        return None
    return _name(document.get("client_name"), parts.hostname), tuple(dict.fromkeys(uris))


def _public_host(host: str) -> bool:
    """Все адреса имени — глобальные: документ клиента не читается из сети этой машины или локальной сети."""
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except OSError:
        return False
    addresses = {info[4][0] for info in infos}
    try:
        return bool(addresses) and all(ipaddress.ip_address(a.split("%")[0]).is_global for a in addresses)
    except ValueError:
        return False


class _NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _fetch(url: str, *, limit: int, timeout: float, opener=None, deadline: float | None = None) -> bytes:
    """Тело ответа 200 не больше limit байт; timeout — на одно действие сокета, deadline — на весь запрос, включая
    строку статуса и заголовки: по истечении срока сторож закрывает сокет, и медленный сервер не держит поток
    (повтор ревью, N8). Перенаправления не выполняются. opener — подмена для тестов (старый путь urllib)."""
    started = time.monotonic()
    budget = deadline if deadline is not None else timeout * 4
    if opener is not None:
        return _fetch_with(opener, url, limit=limit, timeout=timeout, budget=budget, started=started)
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("https", "http") or not parts.hostname:
        raise ValueError("an http(s) address is required")
    kind = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    extra = {"context": ssl.create_default_context()} if parts.scheme == "https" else {}
    conn = kind(parts.hostname, parts.port, timeout=min(timeout, budget), **extra)
    expired = threading.Event()

    def kill() -> None:
        expired.set()
        sock = conn.sock
        if sock is not None:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    watchdog = threading.Timer(budget, kill)
    watchdog.daemon = True
    watchdog.start()
    try:
        target = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
        conn.request("GET", target, headers={"Accept": "application/json", "User-Agent": "amemo"})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError(f"HTTP {response.status}")
        chunks, size = [], 0
        while True:
            if expired.is_set() or time.monotonic() - started > budget:
                raise ValueError("the answer is too slow")
            chunk = response.read1(8192)
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
            if size > limit:
                raise ValueError("the answer is too large")
        if expired.is_set():
            raise ValueError("the answer is too slow")
        return b"".join(chunks)
    except (OSError, http.client.HTTPException) as e:
        if expired.is_set() or time.monotonic() - started > budget:
            raise ValueError("the answer is too slow") from None
        raise OSError(str(e)) from None
    finally:
        watchdog.cancel()
        conn.close()


def _fetch_with(opener, url: str, *, limit: int, timeout: float, budget: float, started: float) -> bytes:
    request = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "amemo"})
    with opener.open(request, timeout=min(timeout, budget)) as response:
        if response.status != 200:
            raise ValueError(f"HTTP {response.status}")
        chunks, size = [], 0
        while True:
            if time.monotonic() - started > budget:
                raise ValueError("the answer is too slow")
            read = getattr(response, "read1", None) or response.read
            chunk = read(8192)
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
            if size > limit:
                raise ValueError("the answer is too large")
    return b"".join(chunks)


def _short(e: BaseException) -> str:
    if isinstance(e, urllib.error.HTTPError):
        return f"HTTP {e.code}"
    if isinstance(e, urllib.error.URLError):
        return str(e.reason)[:120]
    return str(e)[:120] or type(e).__name__


# --- запрос входа ---

def resource_ok(value, cloud: Cloud) -> bool:
    """resource клиента (RFC 8707) называет эту службу: адрес /mcp или корень публичного адреса."""
    return value in (cloud.resource, cloud.public_url, f"{cloud.public_url}/")


def scope_of(text) -> str:
    """Запрошенный объём: write даёт «чтение и запись», иначе только чтение. Прочие слова (offline_access и
    чужие) не расширяют доступ."""
    words = set(text.split()) if isinstance(text, str) else set()
    return f"{READ} {WRITE}" if WRITE in words else READ


WINDOW = timedelta(minutes=10)    # сколько ждём сайт
APPROVE_WITHIN = timedelta(minutes=2)   # пустить можно только свежий запрос: старый мог начать не человек


class WindowClosed(NoRedirect):
    """Запрос входа пришёл, когда сайта никто не ждёт."""


def open_window(conn: psycopg.Connection) -> Cloud:
    """Человек пошёл подключать сайт: входы принимаются WINDOW минут или до первого одобрения."""
    conn.execute("UPDATE cloud_access SET window_until = now() + %s", (WINDOW,))
    return state(conn)


def close_window(conn: psycopg.Connection) -> None:
    conn.execute("UPDATE cloud_access SET window_until = NULL")


def room(conn: psycopg.Connection) -> None:
    """Можно ли принять новый запрос входа — до того, как читать документ клиента (NoRedirect, если нет): человек
    пошёл подключать сайт (open_window) и в списке ожидания есть место."""
    open_until = conn.execute("SELECT window_until FROM cloud_access").fetchone()
    if open_until is None or open_until[0] is None or open_until[0] <= _now():
        raise WindowClosed("window_closed", "start the sign-in in amemo on your computer: Settings → Apps")
    waiting_now = conn.execute("SELECT count(*) FROM oauth_request WHERE decision IS NULL AND expires_at > now()"
                               ).fetchone()[0]
    if waiting_now >= MAX_WAITING:
        raise NoRedirect("temporarily_unavailable", "too many sign-ins wait for the person: try again later")


def authorize(conn: psycopg.Connection, params, cloud: Cloud, *, found: Client | None = None) -> dict:
    """Начать вход: проверить клиента (found — уже прочитанный документ CIMD, иначе из базы) и адрес возврата
    (иначе NoRedirect — страница без перехода), затем остальное (иначе RedirectError — переход с ошибкой). Создаёт
    запрос, ждущий решения человека; ответ — ручка страницы ожидания (секрет, в базе — хэш), код сверки и имя
    клиента. Документ клиента здесь не читается: это делает fetch_client вне соединения с базой."""
    get = (lambda key: params.get(key)) if hasattr(params, "get") else (lambda key: None)
    room(conn)
    found = found or known_client(conn, get("client_id"))
    if found is None:
        raise NoRedirect("invalid_client", "the client is unknown or its metadata document cannot be read")
    redirect_uri = get("redirect_uri")
    if redirect_uri is None and len(found.redirect_uris) == 1:
        redirect_uri = found.redirect_uris[0]
    if redirect_uri not in found.redirect_uris:          # точное совпадение строки (MCP: MUST)
        raise NoRedirect("invalid_request", "redirect_uri does not match a registered address exactly")
    state_ = get("state")
    if state_ is not None and (not isinstance(state_, str) or len(state_) > 1000):
        raise NoRedirect("invalid_request", "state is too long")

    # ошибку переходом получает только клиент с действующим доступом: документ клиента (CIMD) может выложить кто
    # угодно, как и зарегистрироваться. Только что зарегистрированный кем угодно — страницу: иначе публичный адрес человека
    # служил бы первым звеном перенаправления на любой сайт (RFC 9700, 4.11.2)
    trusted = conn.execute(
        "SELECT 1 FROM oauth_grant WHERE client = %s AND revoked_at IS NULL", (found.id,)).fetchone() is not None

    def fail(error: str, description: str):
        if not trusted:
            return NoRedirect(error, description)
        return RedirectError(redirect_uri, state_, error, description)

    if get("response_type") != "code":
        raise fail("unsupported_response_type", "only response_type=code")
    challenge = get("code_challenge")
    if get("code_challenge_method") != "S256" or not isinstance(challenge, str) or not _CHALLENGE.fullmatch(challenge):
        raise fail("invalid_request", "PKCE with code_challenge_method=S256 is required")
    resource = get("resource")
    if resource is not None and not resource_ok(resource, cloud):
        raise fail("invalid_target", "resource names another server")
    mine = conn.execute("SELECT count(*) FROM oauth_request WHERE client = %s AND decision IS NULL "
                        "AND expires_at > now()", (found.id,)).fetchone()[0]
    if mine >= MAX_WAITING_CLIENT:
        raise fail("temporarily_unavailable", "this client already has sign-ins waiting for the person")
    handle = HANDLE_PREFIX + secrets.token_urlsafe(32)
    confirm = "".join(secrets.choice(CONFIRM_ALPHABET) for _ in range(6))
    confirm = f"{confirm[:3]}-{confirm[3:]}"
    request_id = uuid7()
    conn.execute(
        "INSERT INTO oauth_request (id, handle_hash, confirm, client, redirect_uri, state, code_challenge, scope, "
        "resource, expires_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
        (request_id, digest(handle), confirm, found.id, redirect_uri, state_, challenge, scope_of(get("scope")),
         cloud.resource, _now() + REQUEST_TTL))
    return {"handle": handle, "confirm": confirm, "client_name": found.name, "id": str(request_id)}


def redirect(uri: str, params: dict) -> str:
    """Адрес возврата с параметрами ответа; свой запрос адреса возврата сохраняется (RFC 6749, 3.1.2)."""
    parts = urllib.parse.urlsplit(uri)
    query = urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
    query += [(k, v) for k, v in params.items() if v is not None]
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, urllib.parse.urlencode(query), ""))


def wait(conn: psycopg.Connection, handle, cloud: Cloud) -> dict:
    """Страница ожидания по ручке: {"state": waiting|redirect|done|expired|unknown, ...}. Одобренный запрос отдаёт
    код один раз (переход на адрес возврата с code, state и iss); второй заход — done, без нового кода."""
    if not isinstance(handle, str) or not handle.startswith(HANDLE_PREFIX) or len(handle) > 128:
        return {"state": "unknown"}
    row = conn.execute(
        "SELECT r.id, r.approved_at, c.name, r.redirect_uri, r.state, r.decision, r.code_hash, r.expires_at "
        "FROM oauth_request r JOIN oauth_client c ON c.id = r.client WHERE r.handle_hash = %s",
        (digest(handle),)).fetchone()
    if row is None:
        return {"state": "unknown"}
    request_id, approved_at, name, uri, state_, decision, code_hash, expires = row
    if decision is None:
        if expires <= _now():
            return {"state": "expired", "client_name": name}
        # одобрен в приложении — страница просит код из приложения; иначе ждёт
        return {"state": "code" if approved_at is not None else "waiting", "client_name": name}
    if decision == "denied":
        return {"state": "redirect", "location": redirect(uri, {"error": "access_denied", "error_description":
                                                                 "the person declined", "state": state_,
                                                                 "iss": cloud.issuer})}
    if code_hash is not None:
        return {"state": "done"}
    code = CODE_PREFIX + secrets.token_urlsafe(32)
    taken = conn.execute("UPDATE oauth_request SET code_hash = %s, code_expires_at = %s WHERE id = %s "
                         "AND code_hash IS NULL RETURNING id", (digest(code), _now() + CODE_TTL, request_id)).fetchone()
    if taken is None:
        return {"state": "done"}
    return {"state": "redirect", "location": redirect(uri, {"code": code, "state": state_, "iss": cloud.issuer})}


# --- решение человека ---

# Клиенты, которых amemo знает по адресу возврата: имя, которое клиент назвал сам, проверить нельзя, адрес — можно.
KNOWN_HOSTS = {"claude.ai": "Claude", "claude.com": "Claude", "chatgpt.com": "ChatGPT"}
_LOOKALIKE = ("claude", "anthropic", "chatgpt", "openai", "gpt")
CONFIRM_TRIES = 5                # неверных вводов кода сверки — после них запрос отклоняется


class ConfirmError(LookupError):
    """Код сверки не совпал; left — сколько попыток осталось (0 — запрос отклонён)."""

    def __init__(self, left: int) -> None:
        super().__init__("the code does not match the code on the sign-in page" if left else
                         "the code did not match too many times: the sign-in request is declined")
        self.left = left


def name_unverified(name: str, host: str | None) -> bool:
    """Самоназванное имя похоже на известного клиента, а адрес возврата — не его: такое имя показывается как
    непроверенное."""
    folded = name.casefold()
    if not any(word in folded for word in _LOOKALIKE):
        return False
    known = KNOWN_HOSTS.get(host or "")
    return known is None or known.casefold() not in folded


def agent_for(host: str, grant_id: uuid.UUID) -> str:
    """Агент записей облачного клиента: model:cloud-<адрес возврата>-<начало выдачи>. Имя берётся из адреса
    возврата, а не из самоназванного имени, и у каждой выдачи своё: чужой клиент не пишет от имени другого."""
    return f"model:cloud-{settings_.agent_name(host)[:40]}-{grant_id.hex[-4:]}"


def _host(uri: str) -> str:
    return (urllib.parse.urlsplit(uri).hostname or "").lower()


def waiting(conn: psycopg.Connection) -> list[dict]:
    """Запросы входа, ждущие решения человека, — для приложения: с возрастом запроса (пустить можно только свежий)
    и отметкой approved — одобрен, ждёт кода на странице входа. Кода здесь нет: его отдаёт только decide."""
    rows = conn.execute(
        "SELECT r.id, c.name, c.kind, c.id, r.redirect_uri, r.created_at, r.expires_at, r.approved_at "
        "FROM oauth_request r JOIN oauth_client c ON c.id = r.client "
        "WHERE r.decision IS NULL AND r.expires_at > now() ORDER BY r.created_at").fetchall()
    out = []
    for r in rows:
        host = _host(r[4])
        out.append({"id": str(r[0]), "redirect_host": host, "client_name": r[1],
                    "known": host in KNOWN_HOSTS, "name_unverified": name_unverified(r[1], host),
                    "client_host": urllib.parse.urlsplit(r[3]).hostname if r[2] == "cimd" else None,
                    "created_at": r[5].isoformat(), "expires_at": r[6].isoformat(),
                    "age_seconds": max(int((_now() - r[5]).total_seconds()), 0),
                    "approved": r[7] is not None})
    return out


def _same_code(typed, confirm: str) -> bool:
    if not isinstance(typed, str):
        return False
    clean = re.sub(r"[\s-]+", "", typed).upper()
    return secrets.compare_digest(clean.encode(), confirm.replace("-", "").encode())


def decide(conn: psycopg.Connection, request_id, *, approve: bool, own: str = rights.RULE["own"],
           cloud: str = rights.RULE["cloud"], crystals=None) -> dict:
    """Решение человека в приложении. Отказ — сразу. «Разрешить» — только свежий запрос (APPROVE_WITHIN): выбор
    (given: право в каждом кристалле, как оно стояло на экране) запоминается, новых входов amemo не ждёт, а
    ответ несёт код сверки — приложение показывает его человеку («никому не сообщайте»), и человек вводит его на
    странице входа (confirm). Доступ появляется только после верного кода на той странице, что держит ручку запроса."""
    try:
        rid = request_id if isinstance(request_id, uuid.UUID) else uuid.UUID(str(request_id))
    except ValueError:
        raise LookupError("no such sign-in request") from None
    with conn.transaction():
        outcome = _decide_step(conn, rid, approve=approve, own=own, cloud=cloud, chosen=crystals)
    if isinstance(outcome, Exception):
        raise outcome
    return outcome


def given(conn: psycopg.Connection, own: str, cloud: str, chosen) -> rights.Grant:
    """Что человек дал приложению: chosen — {id кристалла: право}, каждый кристалл поимённо, как он стоял на экране;
    own и cloud — право всех своих и всех облачных. Кристалл, которого в списке нет (сделан в ту же секунду), закрыт:
    молчание не открывает ничего. Отличается от своей группы — выбран отдельно, и выбор для группы его не тронет."""
    if own not in rights.MODES or cloud not in rights.MODES:
        raise ValueError("own and cloud: deny, read or service")
    if not isinstance(chosen, dict):
        raise ValueError("crystals: name each crystal id with its right")
    sorts = dict(conn.execute("SELECT id, amemo_crystal_sort(id) FROM crystal WHERE retired_at IS NULL").fetchall())
    modes: dict[uuid.UUID, str] = {}
    for value, mode in chosen.items():
        try:
            cid = uuid.UUID(str(value))
        except ValueError:
            raise ValueError(f"crystals: {value!r} is not a crystal id") from None
        if cid not in sorts:
            raise ValueError(f"crystals: {cid} is not an active crystal")
        if mode not in rights.MODES:
            raise ValueError(f"crystals: the right of {cid} is deny, read or service")
        modes[cid] = mode
    group = {"own": own, "cloud": cloud}
    return _some(rights.Grant(own, cloud, frozenset(c for c, mode in modes.items() if mode != "deny"),
                              frozenset(c for c, mode in modes.items() if mode == "service"),
                              frozenset(c for c, mode in modes.items() if mode != group[sorts[c]])))


def _some(grant: rights.Grant) -> rights.Grant:
    """Вход и новый ключ без единого кристалла ничего не значат; закрыть всё у выданного доступа можно (rights)."""
    if not grant.crystals:
        raise ValueError("crystals: give at least one crystal")
    return grant


def _scope(grant: rights.Grant) -> str:
    """Слово протокола (RFC 6749, 3.3): «write», пока есть кристалл, в который приложение пишет."""
    return f"{READ} {WRITE}" if grant.write else READ


class TooOld(LookupError):
    """Запрос старше APPROVE_WITHIN: его не пускают — пусть приложение начнёт вход снова."""


def _decide_step(conn, rid, *, approve, own, cloud, chosen):
    row = conn.execute(
        "SELECT r.confirm, r.created_at, r.approved_at FROM oauth_request r "
        "WHERE r.id = %s AND r.decision IS NULL AND r.expires_at > now() FOR UPDATE OF r", (rid,)).fetchone()
    if row is None:
        return LookupError("the sign-in request is gone: it was decided or it expired")
    code, created, approved_at = row
    if not approve:
        conn.execute("UPDATE oauth_request SET decision = 'denied', decided_at = now() WHERE id = %s", (rid,))
        return {"id": str(rid), "decision": "denied"}
    if approved_at is None and created < _now() - APPROVE_WITHIN:
        return TooOld("the sign-in request is older than 2 minutes: start the sign-in in the app again")
    # объём решает человек, а не просьба чата; какой выдан — называет каждый ответ токенов (RFC 6749, 3.3)
    try:
        grant = given(conn, own, cloud, chosen)
    except ValueError as e:
        return e
    conn.execute("UPDATE oauth_request SET approved_at = now(), approved_scope = %s, approved_own = %s, "
                 "approved_cloud = %s, approved_crystals = %s::uuid[], approved_write = %s::uuid[], "
                 "approved_named = %s::uuid[] WHERE id = %s", (_scope(grant), *_columns(grant), rid))
    # одно одобрение — один вход: прочие ждущие запросы отклоняются, окно закрывается (повтор ревью NEW-6)
    conn.execute("UPDATE oauth_request SET decision = 'denied', decided_at = now() WHERE decision IS NULL "
                 "AND approved_at IS NULL AND id <> %s", (rid,))
    close_window(conn)
    return {"id": str(rid), "decision": "approved", "confirm": code, "scope": _scope(grant),
            "crystals": [str(c) for c in sorted(grant.crystals)]}


def _columns(grant: rights.Grant) -> tuple:
    """Право выдачи по столбцам oauth_grant: own_mode, cloud_mode, crystals, write_crystals, named_crystals; у
    одобренного запроса — approved_own и так далее, в том же порядке."""
    return grant.own, grant.cloud, sorted(grant.crystals), sorted(grant.write), sorted(grant.named)


def confirm(conn: psycopg.Connection, handle, typed) -> dict:
    """Код из приложения, введённый на странице входа (ручка handle). Верный — выдача доступа (её агент и права в
    кристаллах — из одобрения); неверный — попытка, CONFIRM_TRIES — отказ запросу. Ответ: {"state": granted |
    retry | denied | unknown, "left": …}."""
    if not isinstance(handle, str) or not handle.startswith(HANDLE_PREFIX) or len(handle) > 128:
        return {"state": "unknown"}
    with conn.transaction():
        row = conn.execute(
            "SELECT r.id, r.client, c.name, r.resource, r.confirm, r.confirm_tries, r.redirect_uri, r.approved_at, "
            "r.approved_scope FROM oauth_request r JOIN oauth_client c ON c.id = r.client "
            "WHERE r.handle_hash = %s AND r.decision IS NULL AND r.expires_at > now() FOR UPDATE OF r",
            (digest(handle),)).fetchone()
        if row is None or row[7] is None:
            return {"state": "unknown"}
        rid, client_id, name, resource, code, tries, uri, _, scope = row
        if not _same_code(typed, code):
            tries += 1
            if tries >= CONFIRM_TRIES:
                conn.execute("UPDATE oauth_request SET decision = 'denied', decided_at = now(), confirm_tries = %s "
                             "WHERE id = %s", (tries, rid))
                return {"state": "denied", "left": 0}
            conn.execute("UPDATE oauth_request SET confirm_tries = %s WHERE id = %s", (tries, rid))
            return {"state": "retry", "left": CONFIRM_TRIES - tries}
        grant_id = uuid7()
        host = _host(uri)
        conn.execute("INSERT INTO oauth_grant (id, client, client_name, client_host, agent, scope, resource, "
                     "own_mode, cloud_mode, crystals, write_crystals, named_crystals) SELECT %s::uuid, %s::text, "
                     "%s::text, %s::text, %s::text, %s::text, %s::text, r.approved_own, r.approved_cloud, "
                     "r.approved_crystals, r.approved_write, r.approved_named FROM oauth_request r WHERE r.id = %s",
                     (grant_id, client_id, name, host, agent_for(host, grant_id), scope, resource, rid))
        conn.execute("UPDATE oauth_request SET decision = 'approved', decided_at = now(), grant_id = %s WHERE id = %s",
                     (grant_id, rid))
        # приложение вошло снова: его доступы, выключенные восстановлением копии, больше не показываются. Одного адреса
        # возврата мало: у программ этого компьютера он общий (127.0.0.1), и строка чужой программы должна остаться
        conn.execute("UPDATE oauth_grant SET revoked_why = 'person' WHERE revoked_why = 'restored' "
                     "AND client_host = %s AND client_name = %s", (host, name))
    return {"state": "granted", "grant": str(grant_id)}


# --- токены ---

def _issue(conn: psycopg.Connection, grant_id: uuid.UUID, scope: str, parent: str | None = None) -> dict:
    access = ACCESS_PREFIX + secrets.token_urlsafe(32)
    refresh = REFRESH_PREFIX + secrets.token_urlsafe(32)
    now = _now()
    conn.execute("INSERT INTO oauth_token (hash, grant_id, kind, expires_at, parent) VALUES (%s, %s, 'access', %s, "
                 "%s), (%s, %s, 'refresh', %s, %s)", (digest(access), grant_id, now + ACCESS_TTL, parent,
                                                      digest(refresh), grant_id, now + REFRESH_TTL, parent))
    return {"access_token": access, "token_type": "Bearer", "expires_in": int(ACCESS_TTL.total_seconds()),
            "refresh_token": refresh, "scope": scope}


def revoke_grant(conn: psycopg.Connection, grant_id, why: str) -> bool:
    """Отозвать доступ: все его токены перестают действовать сразу (проверка — при каждом запросе)."""
    done = conn.execute("UPDATE oauth_grant SET revoked_at = now(), revoked_why = %s WHERE id = %s "
                        "AND revoked_at IS NULL RETURNING id", (why, grant_id)).fetchone()
    conn.execute("DELETE FROM oauth_token WHERE grant_id = %s", (grant_id,))
    return done is not None


# --- ключи доступа ---

class TooManyKeys(ValueError):
    """Действующих ключей уже MAX_KEYS: сначала удалить лишний."""


class BadKeyName(ValueError):
    """Название ключа пустое или длиннее KEY_NAME."""


def create_key(conn: psycopg.Connection, *, name=None, own: str | None = None, cloud: str | None = None,
               crystals=None, outside: bool | None = None, replaces=None) -> tuple[dict, str]:
    """Сделать ключ доступа: (доступ, как в grants; сам ключ — единственный раз, в базе остаётся sha256). Без выбора
    ключ годится только на этом компьютере, а право в каждом кристалле называется поимённо (given).

    replaces — ключ, выключенный восстановлением копии: чего не назвали, берётся у него (без crystals — права целиком,
    в кристаллах, которые ещё есть), а он уходит из списка. Нет такого ключа — LookupError; кристаллы не названы или
    чужие — ValueError."""
    with conn.transaction():
        grant = None
        if replaces is not None:
            old = conn.execute("SELECT client_name, outside, own_mode, cloud_mode, crystals, write_crystals, "
                               "named_crystals FROM oauth_grant WHERE id = %s AND kind = 'key' "
                               "AND revoked_why = 'restored' FOR UPDATE", (replaces,)).fetchone()
            if old is None:
                raise LookupError("no such key switched off by a restore")
            name = old[0] if name is None else name
            outside = old[1] if outside is None else outside
            own, cloud = own or old[2], cloud or old[3]
            if crystals is None:
                active = {row[0] for row in conn.execute("SELECT id FROM crystal WHERE retired_at IS NULL")}
                grant = _some(rights.Grant(own, cloud, *(active.intersection(ids) for ids in old[4:])))
            conn.execute("UPDATE oauth_grant SET revoked_why = 'person' WHERE id = %s", (replaces,))
        clean = _name(name, "")
        if not clean or len(clean) > KEY_NAME:
            raise BadKeyName(f"name: 1 to {KEY_NAME} characters")
        if grant is None:
            grant = given(conn, own or rights.RULE["own"], cloud or rights.RULE["cloud"], crystals)
        live = conn.execute("SELECT count(*) FROM oauth_grant WHERE kind = 'key' AND revoked_at IS NULL").fetchone()[0]
        if live >= MAX_KEYS:
            raise TooManyKeys(f"there are {live} keys already: delete one first")
        key, grant_id = KEY_PREFIX + secrets.token_urlsafe(32), uuid7()
        # «key-» отделяет агента ключа от приложения, которое вошло само: model:cloud-claude.ai-…
        conn.execute("INSERT INTO oauth_grant (id, kind, client_name, agent, key_tail, outside, scope, own_mode, "
                     "cloud_mode, crystals, write_crystals, named_crystals) VALUES (%s, 'key', %s, %s, %s, %s, %s, "
                     "%s, %s, %s::uuid[], %s::uuid[], %s::uuid[])",
                     (grant_id, clean, agent_for(f"key-{clean}", grant_id), key[-4:], bool(outside), _scope(grant),
                      *_columns(grant)))
        # срока у ключа нет: приложение не должно замолчать само; expires_at бесконечен, в Python его не читают
        conn.execute("INSERT INTO oauth_token (hash, grant_id, kind, expires_at) VALUES (%s, %s, 'key', 'infinity')",
                     (digest(key), grant_id))
    return next(g for g in grants(conn) if g["id"] == str(grant_id)), key


def authenticate_key(conn: psycopg.Connection, value, *, outside: bool, touch: bool = True) -> Principal | None:
    """Приложение по ключу доступа: ключ не удалён и не истёк; outside — запрос пришёл из интернета, и ключ этого
    компьютера не годится. Публичный адрес не сверяется: его смена ключа не касается. touch=False — ключом
    обратилась сама служба (проверка нового ключа): приложение ещё не приходило, время обращения не трогается."""
    if not isinstance(value, str) or not value.startswith(KEY_PREFIX) or len(value) > 128:
        return None
    row = conn.execute(
        "SELECT g.id, g.agent, g.client_name, g.scope, g.last_used_at, g.crystals FROM oauth_token t "
        "JOIN oauth_grant g ON g.id = t.grant_id WHERE t.hash = %s AND t.kind = 'key' AND t.expires_at > now() "
        "AND g.kind = 'key' AND g.revoked_at IS NULL AND (g.outside OR NOT %s)", (digest(value), outside)).fetchone()
    return None if row is None else _principal(conn, *row, touch=touch)


def _principal(conn: psycopg.Connection, grant_id, agent: str, name: str, scope: str, last: datetime | None,
               crystals, *, touch: bool = True) -> Principal:
    """Вход выданного доступа; время последнего обращения пишется не чаще раза в LAST_USED_EVERY."""
    if touch and (last is None or last < _now() - LAST_USED_EVERY):
        conn.execute("UPDATE oauth_grant SET last_used_at = now() WHERE id = %s", (grant_id,))
    return Principal(grant_id=grant_id, agent=agent, client_name=name, write=WRITE in scope.split(),
                     crystals=frozenset(crystals))


def pkce_ok(verifier, challenge: str) -> bool:
    if not isinstance(verifier, str) or not _VERIFIER.fullmatch(verifier):
        return False
    computed = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode()
    return secrets.compare_digest(computed, challenge)


def token(conn: psycopg.Connection, form, cloud: Cloud) -> dict:
    """Точка токенов: authorization_code или refresh_token. Ошибка — OAuthError."""
    grant_type = form.get("grant_type")
    if grant_type == "authorization_code":
        return _exchange(conn, form, cloud)
    if grant_type == "refresh_token":
        return _refresh(conn, form, cloud)
    raise OAuthError("unsupported_grant_type", "authorization_code or refresh_token")


def _exchange(conn: psycopg.Connection, form, cloud: Cloud) -> dict:
    code = form.get("code")
    if not isinstance(code, str) or not code.startswith(CODE_PREFIX) or len(code) > 128:
        raise OAuthError("invalid_grant", "the code is not valid")
    # ошибка не бросается внутри транзакции: отметка «код использован» и отзыв при повторе должны остаться
    with conn.transaction():
        outcome = _exchange_step(conn, form, cloud, digest(code))
    if isinstance(outcome, OAuthError):
        raise outcome
    return outcome


def _exchange_step(conn: psycopg.Connection, form, cloud: Cloud, hashed: str) -> dict | OAuthError:
    row = conn.execute(
        "SELECT r.id, r.client, r.redirect_uri, r.code_challenge, r.code_expires_at, r.code_used_at, r.grant_id, "
        "g.scope, g.revoked_at, g.resource FROM oauth_request r JOIN oauth_grant g ON g.id = r.grant_id "
        "WHERE r.code_hash = %s FOR UPDATE OF r", (hashed,)).fetchone()
    if row is None:
        return OAuthError("invalid_grant", "the code is not valid")
    rid, client_id, uri, challenge, expires, used, grant_id, scope, revoked, resource = row
    if used is not None:                       # повтор кода: кто-то другой мог его получить — отзыв всего
        revoke_grant(conn, grant_id, "code_reuse")
        return OAuthError("invalid_grant", "the code was already used: the access is revoked")
    conn.execute("UPDATE oauth_request SET code_used_at = now() WHERE id = %s", (rid,))
    if expires is None or expires <= _now() or revoked is not None:
        return OAuthError("invalid_grant", "the code expired")
    if form.get("client_id") != client_id:
        return OAuthError("invalid_grant", "the code was issued to another client")
    if form.get("redirect_uri") is not None and form.get("redirect_uri") != uri:
        return OAuthError("invalid_grant", "redirect_uri does not match the sign-in request")
    if not pkce_ok(form.get("code_verifier"), challenge):
        return OAuthError("invalid_grant", "code_verifier does not match the code_challenge")
    if form.get("resource") is not None and not resource_ok(form.get("resource"), cloud):
        return OAuthError("invalid_target", "resource names another server")
    if resource != cloud.resource:
        return OAuthError("invalid_grant", "the public address changed after the sign-in")
    return _issue(conn, grant_id, scope)


def _refresh(conn: psycopg.Connection, form, cloud: Cloud) -> dict:
    refresh = form.get("refresh_token")
    if not isinstance(refresh, str) or not refresh.startswith(REFRESH_PREFIX) or len(refresh) > 128:
        raise OAuthError("invalid_grant", "the refresh token is not valid")
    with conn.transaction():
        outcome = _refresh_step(conn, form, cloud, digest(refresh))
    if isinstance(outcome, OAuthError):
        raise outcome
    return outcome


def _refresh_step(conn: psycopg.Connection, form, cloud: Cloud, hashed: str) -> dict | OAuthError:
    row = conn.execute(
        "SELECT t.grant_id, t.expires_at, t.used_at, g.client, g.scope, g.revoked_at, g.resource "
        "FROM oauth_token t JOIN oauth_grant g ON g.id = t.grant_id WHERE t.hash = %s AND t.kind = 'refresh' "
        "FOR UPDATE OF t", (hashed,)).fetchone()
    if row is None:
        return OAuthError("invalid_grant", "the refresh token is not valid")
    grant_id, expires, used, client_id, scope, revoked, resource = row
    if used is not None:
        lost = used > _now() - REFRESH_GRACE and form.get("client_id") == client_id and revoked is None \
            and conn.execute("SELECT 1 FROM oauth_token WHERE parent = %s AND kind = 'refresh' AND used_at IS NULL",
                             (hashed,)).fetchone() is not None
        if lost:                               # ответ потерялся: выдаётся другая пара, прежняя — заменена
            # заменённая пара не удаляется, а помечается: её обновление — «уже использовано» (предъявят — отзыв всей
            # цепочки: так видна кража в окне повтора), её доступ — истёк (повтор ревью, N9)
            conn.execute("UPDATE oauth_token SET used_at = now() WHERE parent = %s AND kind = 'refresh' "
                         "AND used_at IS NULL", (hashed,))
            conn.execute("UPDATE oauth_token SET expires_at = least(expires_at, now()) WHERE parent = %s "
                         "AND kind = 'access'", (hashed,))
            return _issue(conn, grant_id, scope, parent=hashed)
        revoke_grant(conn, grant_id, "refresh_reuse")             # повтор обновления: отзыв всей цепочки
        return OAuthError("invalid_grant", "the refresh token was already used: the access is revoked")
    if form.get("client_id") != client_id:          # OAuth 2.1, 4.3: a public client always names itself
        return OAuthError("invalid_grant", "client_id is required and must be the client the token was issued to")
    conn.execute("UPDATE oauth_token SET used_at = now() WHERE hash = %s", (hashed,))
    if expires <= _now() or revoked is not None or resource != cloud.resource:
        return OAuthError("invalid_grant", "the refresh token expired or the access was revoked")
    if form.get("resource") is not None and not resource_ok(form.get("resource"), cloud):
        return OAuthError("invalid_target", "resource names another server")
    # объём, названный при обновлении, ничего не меняет: его дал человек и мог сменить после входа (rights.choose), а
    # клиент повторяет то, что просил сначала. Ответ называет настоящий объём (RFC 6749, 3.3), отказа нет
    conn.execute("DELETE FROM oauth_token WHERE grant_id = %s AND kind = 'access' AND expires_at <= now()",
                 (grant_id,))
    return _issue(conn, grant_id, scope, parent=hashed)


def revoke_token(conn: psycopg.Connection, value) -> None:
    """RFC 7009: отзыв токена клиентом. Обновление отзывает весь доступ, токен доступа — только себя. Неизвестный
    токен — тоже успех (ответ не выдаёт, был ли он). Ключ доступа — не токен OAuth: удаляет его только человек."""
    if not isinstance(value, str) or len(value) > 128:
        return
    row = conn.execute("SELECT grant_id, kind FROM oauth_token WHERE hash = %s", (digest(value),)).fetchone()
    if row is None or row[1] == "key":
        return
    if row[1] == "refresh":
        revoke_grant(conn, row[0], "client")
    else:
        conn.execute("DELETE FROM oauth_token WHERE hash = %s", (digest(value),))


def authenticate(conn: psycopg.Connection, value, cloud: Cloud) -> Principal | None:
    """Облачный клиент по токену доступа: токен не истёк, доступ не отозван, выдан для этого адреса ресурса."""
    if not isinstance(value, str) or not value.startswith(ACCESS_PREFIX) or len(value) > 128 \
            or cloud.resource is None:
        return None
    row = conn.execute(
        "SELECT g.resource, g.id, g.agent, g.client_name, g.scope, g.last_used_at, g.crystals FROM oauth_token t "
        "JOIN oauth_grant g ON g.id = t.grant_id WHERE t.hash = %s AND t.kind = 'access' AND t.expires_at > now() "
        "AND g.revoked_at IS NULL", (digest(value),)).fetchone()
    if row is None or row[0] != cloud.resource:
        return None
    return _principal(conn, *row[1:])


def live_secret(conn: psycopg.Connection, form) -> bool:
    """Предъявлен ли живой секрет этой службы: неиспользованное обновление действующего доступа или
    неиспользованный код. Такой запрос порог отказов не останавливает (повтор ревью NEW-3)."""
    refresh, code = form.get("refresh_token"), form.get("code")
    if isinstance(refresh, str) and refresh.startswith(REFRESH_PREFIX) and len(refresh) <= 128:
        return conn.execute("SELECT 1 FROM oauth_token t JOIN oauth_grant g ON g.id = t.grant_id WHERE t.hash = %s "
                            "AND t.kind = 'refresh' AND t.used_at IS NULL AND t.expires_at > now() "
                            "AND g.revoked_at IS NULL", (digest(refresh),)).fetchone() is not None
    if isinstance(code, str) and code.startswith(CODE_PREFIX) and len(code) <= 128:
        return conn.execute("SELECT 1 FROM oauth_request WHERE code_hash = %s AND code_used_at IS NULL "
                            "AND code_expires_at > now()", (digest(code),)).fetchone() is not None
    return False


def known_token(conn: psycopg.Connection, value) -> bool:
    """Токен доступа этой службы — в том числе истёкший (его хэш хранится до чистки): отказ ему — не подбор."""
    if not isinstance(value, str) or not value.startswith(ACCESS_PREFIX) or len(value) > 128:
        return False
    return conn.execute("SELECT 1 FROM oauth_token t JOIN oauth_grant g ON g.id = t.grant_id WHERE t.hash = %s "
                        "AND t.kind = 'access' AND g.revoked_at IS NULL", (digest(value),)).fetchone() is not None


# --- выданный доступ и чистка ---

_GRANT = ("SELECT id, kind, client_name, client_host, agent, scope, created_at, last_used_at, crystals, key_tail, "
          "outside, coalesce(resource <> (SELECT public_url || '/mcp' FROM cloud_access), false), "
          "(SELECT r.id FROM oauth_request r WHERE r.grant_id = oauth_grant.id), own_mode, cloud_mode, "
          "write_crystals, named_crystals FROM oauth_grant ")


def _grant_view(r) -> dict:
    """Доступ для приложения. У ключа нет адреса возврата, а название дал человек, поэтому оно не «непроверенное»;
    outdated — вход выдан для прежнего публичного адреса, его токены уже не действуют."""
    key = r[1] == "key"
    return {"id": str(r[0]), "kind": r[1], "client_name": r[2], "redirect_host": r[3],
            "known": r[3] in KNOWN_HOSTS, "name_unverified": not key and name_unverified(r[2], r[3]), "agent": r[4],
            "write": WRITE in r[5].split(), "created_at": r[6].isoformat(),
            "last_used_at": r[7].isoformat() if r[7] else None, "crystals": [str(c) for c in r[8]],
            "key_tail": r[9], "outside": r[10], "outdated": r[11],
            **({"request_id": str(r[12])} if r[12] else {})}


def _had(r, sorts: dict) -> dict:
    """Права выключенного доступа (строка _GRANT), как их показывали «Кристаллы»: amemo_right_chosen (0099) о нём уже не
    отвечает. Правило то же: не шире права всех своих или всех облачных, если кристалл не выбран отдельно. sorts —
    действующие кристаллы; не назван — закрыт."""
    own, cloud, write, named = r[13:]
    group, modes = {"own": own, "cloud": cloud}, {}
    for cid in r[8]:
        if cid in sorts:
            mode = "service" if cid in write else "read"
            modes[str(cid)] = mode if cid in named else min(mode, group[sorts[cid]])     # deny < read < service
    return {"own": own, "cloud": cloud, "crystals": modes}


def grants(conn: psycopg.Connection) -> list[dict]:
    """Действующие доступы: входы приложений и ключи, новые первыми."""
    return [_grant_view(r) for r in conn.execute(_GRANT + "WHERE revoked_at IS NULL ORDER BY created_at DESC")]


def switched_off(conn: psycopg.Connection) -> list[dict]:
    """Доступы, которые выключило восстановление копии (amemo/backup.py): человек видит, почему приложение молчит,
    и делает ключ заново (create_key, replaces) или убирает строку (dismiss). rights — что ему было открыто."""
    sorts = dict(conn.execute("SELECT id, amemo_crystal_sort(id) FROM crystal WHERE retired_at IS NULL").fetchall())
    rows = conn.execute(_GRANT + "WHERE revoked_why = 'restored' ORDER BY created_at DESC")
    return [{**_grant_view(r), "rights": _had(r, sorts)} for r in rows]


def dismiss(conn: psycopg.Connection, grant_id) -> bool:
    """Убрать из списка доступ, выключенный восстановлением: он и так не действует."""
    return conn.execute("UPDATE oauth_grant SET revoked_why = 'person' WHERE id = %s AND revoked_why = 'restored'",
                        (grant_id,)).rowcount == 1


def last_used(conn: psycopg.Connection) -> datetime | None:
    return conn.execute("SELECT max(last_used_at) FROM oauth_grant WHERE revoked_at IS NULL").fetchone()[0]


def prune(conn: psycopg.Connection) -> int:
    """Истёкшие токены, давние запросы и давно отозванный доступ — долой; выключенный восстановлением копии ждёт
    человека (switched_off)."""
    removed = conn.execute("DELETE FROM oauth_token WHERE expires_at < now() - interval '1 day'").rowcount
    removed += conn.execute("DELETE FROM oauth_request WHERE expires_at < now() - interval '1 day' "
                            "AND (code_expires_at IS NULL OR code_expires_at < now() - interval '1 day')").rowcount
    removed += conn.execute("DELETE FROM oauth_grant WHERE revoked_at < now() - interval '30 days' "
                            "AND revoked_why IS DISTINCT FROM 'restored'").rowcount
    removed += conn.execute("DELETE FROM oauth_client c WHERE c.created_at < now() - %s AND NOT EXISTS "
                            "(SELECT 1 FROM oauth_grant g WHERE g.client = c.id) AND NOT EXISTS "
                            "(SELECT 1 FROM oauth_request r WHERE r.client = c.id)", (CLIENT_TTL,)).rowcount
    return removed
