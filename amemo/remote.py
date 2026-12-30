"""Подключённые командные кристаллы в своём amemo (спецификация 2026-12-13-amemo-team-crystal-service-design,
«Что получает участник»): адрес, имя, роль, токен этого устройства и состояние связи — таблица remote.

add — принять приглашение сервера (POST /api/v1/join) с uid и именем человека этой базы (amemo.identity) и
названием устройства; токен сервера сохраняется в локальной базе открытым текстом, как ключи Каталиста (спорное
решение 5), и в резервную копию не попадает (backup.NO_DATA). Код и токен уходят только по https (адрес loopback —
исключение для проверки на своей машине), переадресации не выполняются вовсе (3xx — ошибка); в ошибках и выводе
их нет. Код можно не писать в командной строке (история оболочки, /proc/<pid>/cmdline): amemo remote add АДРЕС
читает его со стандартного ввода или спрашивает, не показывая. list — записи без токенов; check — роль и
состояние по GET /api/v1/session. remove — отозвать токен этого устройства на сервере (если сервер отвечает) и
забыть запись.
"""
from __future__ import annotations

import contextlib
import hashlib
import http.client
import ipaddress
import json
import logging
import platform
import re
import socket
import ssl
import threading
import time
import urllib.error
import urllib.request
import uuid
from urllib.parse import quote, urlsplit

import psycopg

from . import identity, limits, settings, team
from .ids import uuid7

log = logging.getLogger(__name__)

TIMEOUT = 15.0               # на одно действие сокета
DEADLINE = 30.0              # на весь запрос _request: соединение, заголовки и тело
ANSWER_MAX = 1 << 20         # ответ JSON входа, предпросмотра, сессии
ERROR_MAX = 1 << 20          # тело ответа с отказом (здесь и в sync): длиннее — отбрасывается


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Переадресация не выполняется: ответ 3xx — ошибка. Иначе urllib унёс бы Authorization на чужой адрес или
    на http (подменённый или ошибочно настроенный фронт сервера)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class _Watch:
    """Срок всего запроса: соединения запроса записываются (обработчики ниже), и сокет каждого — сразу после
    соединения (urllib потом забывает его, connection.sock = None, а тело и куски chunked читаются из него же). По
    истечении срока сокеты закрываются, и медленный сервер (заголовки, тело отказа или строка куска по байту) не
    держит запрос дольше срока; соединение, закончившееся после срока, не используется."""

    def __init__(self, end: float | None = None):
        self.expired = False
        self.end = end
        self.connections: list = []
        self.sockets: list = []
        self._lock = threading.Lock()

    def left(self) -> float | None:
        return None if self.end is None else self.end - time.monotonic()

    def add(self, connection) -> None:
        with self._lock:
            if self.expired:
                raise TimeoutError("the deadline of the request has passed")
            self.connections.append(connection)

    def connected(self, connection) -> None:
        sock = getattr(connection, "sock", None)
        with self._lock:
            if sock is not None:
                self.sockets.append(sock)
            if self.expired:
                _shut(sock)
                raise TimeoutError("the deadline of the request has passed")

    def kill(self) -> None:
        with self._lock:
            self.expired = True
            for sock in [getattr(c, "sock", None) for c in self.connections] + self.sockets:
                _shut(sock)


def _shut(sock) -> None:
    import socket

    if sock is not None:
        try:
            # мимо SSLSocket.shutdown: тот сбрасывает состояние TLS, которое читает другой поток; здесь только файл
            socket.socket.shutdown(sock, socket.SHUT_RDWR)
        except OSError:
            pass


def _watched(http_class, req):
    def make(host, **kw):
        connection = http_class(host, **kw)
        watch = getattr(req, "amemo_watch", None)
        if watch is not None:
            watch.add(connection)
            connect = connection.connect

            def watched_connect():
                left = watch.left()
                if left is not None:              # соединение (и TLS) — не дольше оставшегося срока
                    if left <= 0:
                        raise TimeoutError("the deadline of the request has passed")
                    if isinstance(connection.timeout, (int, float)):
                        connection.timeout = min(connection.timeout, left)
                connect()
                watch.connected(connection)
            connection.connect = watched_connect
        return connection
    return make


class _WatchedHTTPS(urllib.request.HTTPSHandler):
    def do_open(self, http_class, req, **kw):
        return super().do_open(_watched(http_class, req), req, **kw)


class _WatchedHTTP(urllib.request.HTTPHandler):
    def do_open(self, http_class, req, **kw):
        return super().do_open(_watched(http_class, req), req, **kw)


_OPENER = urllib.request.build_opener(_NoRedirect, _WatchedHTTPS, _WatchedHTTP)


class Unbounded(ValueError):
    """Ответ больше предела (too_large), дольше срока (too_slow) или оборван (broken: соединение закрылось раньше
    Content-Length, кусок chunked оборван): read_bounded."""

    def __init__(self, what: str, message: str):
        super().__init__(message)
        self.what = what


def read_bounded(response, limit: int, *, deadline: float | None = None) -> bytes:
    """Тело ответа (или HTTPError) не больше limit байт и, с deadline (time.monotonic), не дольше срока; иначе
    Unbounded. Читает read1 — не больше одного чтения сокета за шаг, так срок проверяется и у медленного тела.
    Тело короче Content-Length (read1 тогда молча отдаёт b"") и оборванный кусок — Unbounded broken."""
    import http.client

    read = getattr(response, "read1", None) or response.read
    chunks, size = [], 0
    while True:
        if deadline is not None and time.monotonic() > deadline:
            raise Unbounded("too_slow", "the answer of the server is too slow")
        try:
            chunk = read(1 << 16)
        except http.client.HTTPException as e:
            raise Unbounded("broken", f"the answer of the server broke off ({type(e).__name__})") from None
        if not chunk:
            left = getattr(response, "length", None)
            if isinstance(left, int) and not isinstance(left, bool) and left > 0:
                raise Unbounded("broken", f"the answer of the server broke off ({left} bytes missing)")
            return b"".join(chunks)
        size += len(chunk)
        if size > limit:
            raise Unbounded("too_large", f"the answer of the server is larger than {limit} bytes")
        chunks.append(chunk)


def error_body(e, deadline: float | None = None, *, broken: bool = False) -> bytes:
    """Тело ответа с отказом, не больше ERROR_MAX байт и, с deadline, не дольше срока. Больше предела — пустое
    (статус остаётся). Оборванное, медленное или нечитаемое — тоже пустое, а с broken=True — Unbounded broken
    (вызывающий считает это обрывом связи, а не отказом)."""
    import http.client

    try:
        return read_bounded(e, ERROR_MAX, deadline=deadline)
    except Unbounded as u:
        if u.what != "too_large" and broken:
            raise
        return b""
    except (http.client.HTTPException, OSError) as x:
        if broken:
            raise Unbounded("broken", f"the answer of the server broke off ({type(x).__name__})") from None
        return b""
    except (ValueError, AttributeError):
        return b""


def parse_json(raw: bytes):
    """json.loads, где и слишком глубокая вложенность ([[[…) — ValueError, а не RecursionError."""
    try:
        return json.loads(raw)
    except RecursionError:
        raise ValueError("the JSON is nested too deeply") from None


def _open(request, timeout):
    return _OPENER.open(request, timeout=timeout)
NAME = re.compile(r"[a-z0-9][a-z0-9_.-]{0,62}")


def stream(url: str, token: str, *, params: dict | None = None, timeout: float = 45.0):
    """An open connection to a connected server for the channel of who edits («Сейчас», «Канал»): GET with the token,
    by the rules of _open (system certificates, the proxy of the environment, a redirect is an error). Answer: the
    response, read by lines, and its watch — watch.kill() closes the connection from another thread. timeout is per
    read: the server sends a comment line every 15 s, so a silent connection is a broken one."""
    from urllib.parse import urlencode

    request = urllib.request.Request(url.rstrip("/") + "/api/v1/live" + (("?" + urlencode(params)) if params else ""),
                                     method="GET", headers={"Accept": "text/event-stream", "Cache-Control": "no-cache"})
    request.add_unredirected_header("Authorization", f"Bearer {token}")
    watch = _Watch()
    request.amemo_watch = watch
    return _open(request, timeout), watch


def send(url: str, token: str, path: str, body: dict, *, timeout: float = 10.0):
    """One message of the channel to a connected server (POST, JSON): the status and the body of the answer, at most
    OUTSIDE_MAX bytes. No connection — OSError."""
    import json as json_

    request = urllib.request.Request(url.rstrip("/") + path, method="POST",
                                     data=json_.dumps(body, ensure_ascii=False).encode(),
                                     headers={"Content-Type": "application/json", "Accept": "application/json"})
    request.add_unredirected_header("Authorization", f"Bearer {token}")
    try:
        with _open(request, timeout) as response:
            return response.status, read_bounded(response, limits.OUTSIDE_MAX)
    except urllib.error.HTTPError as e:
        return e.code, error_body(e)


class RemoteError(team.TeamError):
    """Неверный адрес или имя, ответ сервера с отказом (его code и статус), нет связи; для CLI — как TeamError."""

    def __init__(self, message: str, *, code: str = "bad_request", status: int = 400, extra: dict | None = None):
        super().__init__(message, code=code, extra=extra)
        self.status = status


def base_url(value: str) -> str:
    """https://host[:port] без пути; http — только для loopback."""
    url = (value or "").strip().rstrip("/")
    if "://" not in url:
        url = "https://" + url
    parts = urlsplit(url)
    host = parts.hostname or ""
    if parts.scheme not in ("http", "https") or not host or parts.path or parts.query or parts.fragment \
            or parts.username or parts.password:
        raise RemoteError(f"the address {value!r}: https://host or https://host:port is required", code="bad_address")
    from .service.server import loopback

    if parts.scheme == "http" and not loopback(host):
        raise RemoteError(f"the address {value!r}: a team server is reached only over https (an invitation code "
                          f"and a token must not travel in plain text)", code="not_https")
    return f"{parts.scheme}://{parts.netloc.lower()}"


def _request(method: str, url: str, *, body: dict | None = None, token: str | None = None, opener=None,
             deadline: float = DEADLINE) -> dict:
    """Запрос JSON к серверу: ответ не больше ANSWER_MAX байт, весь запрос не дольше deadline секунд; ответ не JSON
    (не объект) — RemoteError bad_answer, тоже и слишком большой; медленный — unreachable."""
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, method=method, headers=headers)
    if token:                                   # и без переадресаций: заголовок не переносится на новый адрес
        request.add_unredirected_header("Authorization", f"Bearer {token}")
    where = urlsplit(url).netloc
    end = time.monotonic() + deadline
    watch = request.amemo_watch = _Watch(end)
    timer = threading.Timer(deadline, watch.kill)
    timer.daemon = True
    timer.start()
    slow = f"the server answers too slowly (over {deadline:g} s)"
    try:
        try:
            with (opener or _open)(request, timeout=min(TIMEOUT, deadline)) as response:
                raw = read_bounded(response, ANSWER_MAX, deadline=end)
        except urllib.error.HTTPError as e:
            body = error_body(e, end, broken=True)          # оборванное тело — Unbounded наружу, это не отказ
            try:
                problem = parse_json(body or b"{}")
            except ValueError:
                problem = {}
            if not isinstance(problem, dict):
                problem = {}
            detail = problem.get("detail") or problem.get("title") or e.reason
            code = problem.get("code") if isinstance(problem.get("code"), str) else None
            # окну нужны reason отказа identity_taken, asked и срок Retry-After («Попробуйте завтра.»); другого не несём
            extra = {k: problem[k] for k in ("reason",) if isinstance(problem.get(k), str)}
            if problem.get("asked") is True:          # net-14: the refused join waits as a request
                extra["asked"] = True
            wait = e.headers.get("Retry-After") if e.headers else None
            if wait and wait.isdigit():
                extra["retry_after"] = int(wait)
            raise RemoteError(f"the server answered {e.code}: {str(detail)[:500]}", code=code or f"http_{e.code}",
                              status=e.code, extra=extra) from None
    except Unbounded as e:
        if e.what == "too_large":
            raise RemoteError(f"{where} is not an amemo server: {e}", code="bad_answer", status=502) from None
        reason = slow if e.what == "too_slow" or watch.expired else str(e)
        raise RemoteError(f"no connection to {where}: {reason}", code="unreachable", status=503) from None
    except (urllib.error.URLError, OSError) as e:
        reason = getattr(e, "reason", e)
        if watch.expired:
            reason = slow
        raise RemoteError(f"no connection to {where}: {reason}", code="unreachable", status=503) from None
    except http.client.HTTPException as e:
        # строка статуса не HTTP (другой сервис по этому адресу) — не сервер amemo; оборванная сторожем или сетью —
        # нет связи
        if watch.expired:
            raise RemoteError(f"no connection to {where}: {slow}", code="unreachable", status=503) from None
        if isinstance(e, (http.client.BadStatusLine, http.client.LineTooLong)):
            raise RemoteError(f"{where} is not an amemo server: it does not answer HTTP", code="bad_answer",
                              status=502) from None
        raise RemoteError(f"no connection to {where}: the answer broke off ({type(e).__name__})",
                          code="unreachable", status=503) from None
    finally:
        timer.cancel()
    if watch.expired:                           # сокет закрыт сторожем посреди тела: ответ оборван
        raise RemoteError(f"no connection to {where}: the server answers too slowly (over {deadline:g} s)",
                          code="unreachable", status=503)
    if not raw:
        return {}
    try:
        answer = parse_json(raw)
    except ValueError:
        answer = None
    if not isinstance(answer, dict):
        raise RemoteError(f"{where} is not an amemo server: its answer is not JSON", code="bad_answer", status=502)
    return answer



# --- сервер без подключения: заявка, её ответ, страница чужого кристалла («Доступ», «Адреса») ---

_NAT64 = ipaddress.IPv6Network("64:ff9b::/96")
_NAT64_LOCAL = ipaddress.IPv6Network("64:ff9b:1::/48")


def public_address(address: str) -> bool:
    """Адрес в общей сети: is_global после того, как IPv4 внутри IPv6 (::ffff:a.b.c.d, 6to4, Teredo, NAT64
    64:ff9b::/96) развёрнут; местный NAT64 64:ff9b:1::/48, многоадресный, зарезервированный, loopback, link-local и
    site-local fec0::/10 (Python считает его is_global) — нет."""
    ip = ipaddress.ip_address(address.split("%")[0])
    if ip.version == 6:
        if ip in _NAT64_LOCAL:
            return False
        inner = ip.ipv4_mapped or ip.sixtofour or (ip.teredo[1] if ip.teredo else None)
        if inner is None and ip in _NAT64:
            inner = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
        if inner is not None:
            ip = inner
    if ip.version == 6 and ip.is_site_local:
        return False
    return ip.is_global and not (ip.is_multicast or ip.is_reserved or ip.is_loopback or ip.is_link_local)


def _socket_call(call, timeout: float, cancel, *args, **kwargs):
    """getaddrinfo и connect могут не прерваться по shutdown. В их потоке нет ни запроса, ни ключа."""
    result: list = []

    def run():
        try:
            result.append(call(*args, **kwargs))
        except (OSError, UnicodeError) as exc:
            result.append(exc)

    if cancel is not None and cancel.is_set():
        raise TimeoutError("the request was cancelled")
    end = time.monotonic() + timeout
    worker = threading.Thread(target=run, daemon=True)
    worker.start()
    if cancel is None:
        worker.join(timeout)
    else:
        while worker.is_alive() and (left := end - time.monotonic()) > 0 and not cancel.is_set():
            worker.join(min(0.05, left))
        if cancel.is_set():
            raise TimeoutError("the request was cancelled")
    if not result:
        raise TimeoutError("the deadline of the request has passed")
    if isinstance(result[0], Exception):
        raise result[0]
    return result[0]


def _resolve(host: str, port: int, timeout: float, *, cancel=None) -> list[str]:
    """Все адреса имени, один раз (getaddrinfo), не дольше timeout: getaddrinfo своего срока не знает и идёт в
    отдельном потоке; адрес в URL — он сам."""
    try:
        return [str(ipaddress.ip_address(host))]
    except ValueError:
        pass
    try:
        rows = _socket_call(socket.getaddrinfo, timeout, cancel, host, port, type=socket.SOCK_STREAM)
    except TimeoutError:
        raise RemoteError(f"no connection to {host}: the name resolves too slowly", code="unreachable",
                          status=503) from None
    except (OSError, UnicodeError) as e:
        raise RemoteError(f"no connection to {host}: the name does not resolve ({e})", code="unreachable",
                          status=503) from None
    return list(dict.fromkeys(row[4][0] for row in rows))


class _Pinned(http.client.HTTPSConnection):
    """HTTPS (на loopback также HTTP) ровно на проверенные адреса: имя второй раз не разрешается, сертификат
    сверяется с именем из URL (server_hostname). Следующий адрес пробуется, только когда соединение не установилось
    (не после TLS и не после отправки запроса). При «Стоп» сторож знает сокеты ещё до соединения и рукопожатия."""

    def __init__(self, host: str, port: int, addresses: list[str], context, end: float, guard, *,
                 plain=False, cancel=None):
        super().__init__(host, port, timeout=min(TIMEOUT, max(end - time.monotonic(), 0.001)), context=context)
        self._addresses, self._tls, self._end, self._guard = addresses, context, end, guard
        self._plain = plain
        self._cancel = cancel
        if plain:
            self.default_port = 80

    def connect(self):
        failed: OSError | None = None
        for address in self._addresses:
            left = self._end - time.monotonic()
            if left <= 0 or (self._cancel is not None and self._cancel.is_set()):
                break
            # сокет на сам адрес: create_connection разрешил бы его ещё раз через getaddrinfo
            family = socket.AF_INET6 if ipaddress.ip_address(address.split("%")[0]).version == 6 else socket.AF_INET
            sock = socket.socket(family, socket.SOCK_STREAM)
            try:
                timeout = min(TIMEOUT, left)
                sock.settimeout(timeout)
                if self._cancel is None:
                    sock.connect((address, self.port))
                else:
                    self._guard(sock)
                    _socket_call(sock.connect, timeout, self._cancel, (address, self.port))
            except OSError as e:
                sock.close()
                failed = e
                continue
            try:
                if self._cancel is None:
                    self._guard(sock)
                if self._plain:
                    self.sock = sock
                    return
                # После detach сторожу нужен сам сокет TLS. При «Стоп» даём его до рукопожатия.
                left = self._end - time.monotonic()
                if left <= 0:
                    raise TimeoutError("the deadline of the request has passed")
                sock.settimeout(min(TIMEOUT, left))
                options = {"do_handshake_on_connect": False} if self._cancel is not None else {}
                self.sock = self._tls.wrap_socket(sock, server_hostname=self.host, **options)
                self._guard(self.sock)
                if self._cancel is not None:
                    self.sock.do_handshake()
            except BaseException:
                sock.close()
                if self.sock is not None:
                    self.sock.close()
                raise
            return
        raise failed or TimeoutError("the deadline of the request has passed")


def request_path(parts) -> str:
    """Путь и запрос адреса (urlsplit) — по правилам URL: буквы не ASCII и пробелы закодированы, «%» уже
    закодированного не трогается."""
    return quote(parts.path or "/", safe="/%:@!$&'()*+,;=-._~") + \
        (f"?{quote(parts.query, safe='/%:@!$&()*+,;=?-._~')}" if parts.query else "")


LOOPBACK = {"localhost": ["127.0.0.1", "::1"], "127.0.0.1": ["127.0.0.1"], "::1": ["::1"]}


@contextlib.contextmanager
def checked(url: str, host: str, port: int, end: float, *, private: tuple[str, ...] = (), context=None,
            loopback=False, cancel=None):
    """Соединение HTTPS ровно на проверенный адрес (outside, pictures): имя разрешается один раз; хоть один его адрес
    не общий (частная сеть, loopback, IPv4 внутри IPv6) — отказ address_private без запроса, если имени нет в private.
    Только при loopback местный адрес берётся из LOOPBACK без DNS и допускает HTTP. В срок end (time.monotonic)
    или по «Стоп» сторож закрывает сокет. Даёт соединение и список, непустой, когда сторож сработал."""
    local = loopback and host in LOOPBACK
    addresses = LOOPBACK[host] if local else _resolve(host, port, max(end - time.monotonic(), 0.0), cancel=cancel)
    if not addresses:
        raise RemoteError(f"no connection to {host}: the name has no address", code="unreachable", status=503)
    if not local and host not in private and not all(public_address(a) for a in addresses):
        raise RemoteError(f"the address {url!r} leads into a private network: it is not asked",
                          code="address_private", status=400)
    lock, sockets, expired = threading.Lock(), [], []

    def guard(sock):
        with lock:
            sockets.append(sock)
            if expired or (cancel is not None and cancel.is_set()):
                _shut(sock)
                raise TimeoutError("the deadline of the request has passed")

    done = threading.Event()

    def watch():
        while (left := end - time.monotonic()) > 0 and not (cancel and cancel.is_set()):
            if done.wait(min(left, 0.05) if cancel else left):
                return
        with lock:
            expired.append(True)
            for sock in sockets:
                _shut(sock)

    left = end - time.monotonic()
    if left <= 0:
        raise RemoteError(f"no connection to {host}: the server answers too slowly", code="unreachable", status=503)
    connection = _Pinned(host, port, addresses, context or ssl.create_default_context(), end, guard,
                         plain=local and urlsplit(url).scheme == "http", cancel=cancel)
    threading.Thread(target=watch, daemon=True).start()
    try:
        yield connection, expired
    finally:
        done.set()
        connection.close()


def outside(method: str, url: str, body: dict | None = None, *, private: tuple[str, ...] | None = None,
            context=None) -> dict:
    """Запрос JSON к серверу, к которому этот amemo не подключён: только https; имя разрешается один раз, и
    соединение идёт ровно на проверенный адрес; хоть один адрес имени не общий (limits: частная сеть, loopback,
    IPv4 внутри IPv6) — отказ address_private без запроса, если имени нет в private (по умолчанию
    AMEMO_OUTSIDE_PRIVATE, пусто). Ответ и тело отказа не больше limits.OUTSIDE_MAX байт, весь запрос не дольше
    limits.OUTSIDE_DEADLINE секунд; без переадресаций (3xx — отказ http_3xx) и без токена: заголовка Authorization
    нет никогда. context — SSLContext (тесты: свой корень), по умолчанию системные корни."""
    try:
        parts = urlsplit((url or "").strip())
        port = parts.port or 443
        host = (parts.hostname or "").lower().encode("idna").decode("ascii") if parts.hostname else ""
    except (ValueError, UnicodeError):
        raise RemoteError(f"the address {url!r}: https://host[:port]/path is required", code="bad_address") from None
    if parts.scheme != "https":
        raise RemoteError(f"the address {url!r}: only https is allowed here", code="not_https")
    if not host or parts.username is not None or parts.password is not None or parts.fragment:
        raise RemoteError(f"the address {url!r}: https://host[:port]/path is required", code="bad_address")
    if private is None:
        private = settings.load().outside_private
    end = time.monotonic() + limits.OUTSIDE_DEADLINE
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    slow = f"the server answers too slowly (over {limits.OUTSIDE_DEADLINE:g} s)"
    with checked(url, host, port, end, private=private, context=context) as (connection, expired):
        try:
            connection.request(method, request_path(parts), body=data, headers=headers)
            response = connection.getresponse()
            raw = read_bounded(response, limits.OUTSIDE_MAX, deadline=end)
            status = response.status
        except Unbounded as e:
            if e.what == "too_large":
                raise RemoteError(f"{host} answered too much: {e}", code="bad_answer", status=502) from None
            reason = slow if e.what == "too_slow" or expired else str(e)
            raise RemoteError(f"no connection to {host}: {reason}", code="unreachable", status=503) from None
        except ssl.SSLError as e:
            reason = slow if expired else f"the certificate is not valid ({getattr(e, 'reason', None) or e})"
            raise RemoteError(f"no connection to {host}: {reason}", code="unreachable", status=503) from None
        except (OSError, http.client.HTTPException) as e:
            reason = slow if expired else f"{type(e).__name__}: {e}"
            raise RemoteError(f"no connection to {host}: {reason}", code="unreachable", status=503) from None
    if expired:
        raise RemoteError(f"no connection to {host}: {slow}", code="unreachable", status=503)
    try:
        answer = parse_json(raw) if raw else {}
    except ValueError:
        answer = None
    if not 200 <= status < 300:
        problem = answer if isinstance(answer, dict) else {}
        detail = problem.get("detail") or problem.get("title") or response.reason
        code = problem.get("code") if isinstance(problem.get("code"), str) else None
        raise RemoteError(f"the server answered {status}: {str(detail)[:500]}", code=code or f"http_{status}",
                          status=status)
    if not isinstance(answer, dict):
        raise RemoteError(f"{host} is not an amemo server: its answer is not JSON", code="bad_answer", status=502)
    return answer

def _name(value: str | None, fallback: str) -> str:
    name = settings.agent_name(value or fallback).strip(".-_")[:63] or "team"
    if not NAME.fullmatch(name):
        raise RemoteError(f"the name {value!r}: lowercase Latin letters, digits and «_.-» are required")
    return name


def taken(conn: psycopg.Connection, url: str, crystal_id, *, moved: bool = False) -> str | None:
    """Почему этот сервер не может стать кристаллом id здесь, или None. Сервер сам называет id своего кристалла, а id
    кристаллов не секрет (base_id, .amemo.toml): сервер, назвавший id кристалла этого устройства, получил бы его записи
    первым же обменом. Подключение берёт только кристалл, которого здесь ещё нет, или копию этого же адреса (её
    подключают снова); основной, личный кристалл и копию другого сервера — нет.

    moved — человек ответил «это тот же сервер по новому адресу»: тогда берётся и копия другого адреса, но только
    остановленная (отключена, доступ отозван, другой сервер…): копию, которая обменивается, не уводят. Первый обмен
    сначала читает сервер целиком и ничего не отправляет сам (sync._exchange)."""
    from . import sync

    if not crystal_id:
        return None
    # a preview changes nothing here: a crystal becomes a cloud copy again only by the person's connection
    # (review life-7, privacy-5)
    held = conn.execute("SELECT url, sync, sync_state FROM remote WHERE crystal = %s", (str(crystal_id),)).fetchone()
    if held is not None:
        if held[0] == url:
            return None
        if moved and (not held[1] or held[2] in sync.STOPPED):
            return None
        if moved and _announced(conn, crystal_id, url):
            # the owner's checked statement names this address (net-17): the copy moves with its unsent edits
            return None
        if moved:
            return "the copy of this crystal still exchanges with its address: turn it off first"
        return ("it is the copy of another team server's crystal on this device (if this is the same server at a new "
                "address, connect again with moved)")
    row = conn.execute("SELECT mirror FROM crystal WHERE id = %s", (str(crystal_id),)).fetchone()
    if row is not None:
        if row[0] is not None:
            # a former copy whose connection was removed (remote.remove of an empty copy): connecting it again
            # makes it the copy of this crystal once more (_rejoin); its own notes written since stay own
            if row[0].get("url") == url or moved:
                return None
            return ("it was the copy of another team server's crystal on this device (if this is the same server at "
                    "a new address, connect again with moved)")
        return "it is a crystal of this device, not a copy of this server's crystal"
    return None


def _announced(conn: psycopg.Connection, crystal_id, url: str) -> bool:
    """The checked statement of a new address (about.moved) names exactly this address."""
    from . import about
    try:
        found = about.moved(conn, crystal_id)
    except about.AboutError:
        return False
    return bool(found) and found["url"] == url


def rebuilt(conn: psycopg.Connection, url: str, crystal_id, sample=None) -> dict | None:
    """A copy kept here that the crystal crystal_id of the server url may be made again from (scenario 4: the server
    rebuilt from a bundle names another crystal id): the copy of the same address, or the copy holding most record ids
    of the server's sample (team.preview → records). None — no such copy, or the crystal is held here already. The
    server names its ids itself, so nothing is decided by this: the person answers «это тот же кристалл, созданный
    заново?» (add → rebuilt)."""
    if not crystal_id:
        return None
    if conn.execute("SELECT 1 FROM remote WHERE crystal = %s UNION ALL SELECT 1 FROM crystal WHERE id = %s",
                    (str(crystal_id), str(crystal_id))).fetchone():
        return None
    ids = []
    for value in sample or []:
        try:
            ids.append(str(uuid.UUID(str(value))))
        except ValueError:
            continue
    ids = ids[:team.PREVIEW_RECORDS]
    best = None
    for crystal, name, at in conn.execute(
            "SELECT r.crystal, coalesce(c.name, r.crystal_name, r.name), r.url FROM remote r "
            "LEFT JOIN crystal c ON c.id = r.crystal WHERE r.crystal IS NOT NULL AND r.crystal <> %s "
            "ORDER BY r.added_at, r.name", (str(crystal_id),)).fetchall():
        matched = conn.execute("SELECT count(DISTINCT coalesce(origin, id)) FROM atom WHERE crystal = %s AND "
                               "coalesce(origin, id) = ANY(%s::uuid[])", (crystal, ids)).fetchone()[0] if ids else 0
        by = "address" if at == url else "records" if ids and matched * 2 > len(ids) else None
        if by is None:
            continue
        found = {"crystal": str(crystal), "name": name or "", "url": at or "", "by": by, "matched": matched}
        # the same address first, then the copy with most of the sample
        if best is None or (by == "address", matched) > (best["by"] == "address", best["matched"]):
            best = found
    return best


def rebuild(conn: psycopg.Connection, old_crystal, new_remote: str) -> dict:
    """The person answered «это тот же кристалл, созданный заново» — yes. The old copy stays readable as it is (its
    exchange stops: the server does not name that crystal any more). The pairs of own records with the old copy and
    their answers move to the new crystal by wire id; a pair without an answer gets the common text proven with the
    old cloud row as the answer «base» (the new server holds only the current text), and the new cloud row joins the
    pair when its record arrives (sync._Apply._pair). Earlier answers hold: they are kept by version key."""
    new = conn.execute("SELECT id, crystal FROM remote WHERE name = %s", (new_remote,)).fetchone()
    old = conn.execute("SELECT id, name FROM remote WHERE crystal = %s", (str(old_crystal),)).fetchone()
    if new is None or old is None or new[0] == old[0]:
        raise RemoteError("the copy to continue from or the new connection is not here", code="not_found",
                          status=404)
    with conn.transaction():
        # complete = false: nothing of the old copy is «lost by the server» any more, it is only here
        conn.execute("UPDATE remote SET sync = false, sync_state = 'detached', complete = false, sync_error = %s "
                     "WHERE id = %s", (f"the crystal was made again on the server: it continues as {new_remote}",
                                       old[0]))
        # the server that confirmed these texts is gone: none of them is proven on a server now, so turning the old
        # copy off keeps every text until the new crystal is shown to hold it (sync.purge, fixes-storage-3)
        conn.execute("UPDATE sync_known SET confirmed = false, seq = NULL WHERE remote = %s", (old[0],))
        # a pair without an answer keeps the common text proven with the old cloud row: it is written as the answer
        # «base», since the new cloud row holds only the current text (fixes-storage-5)
        from .versions import store
        olds = [p for p in store.crystal_pairs(conn, old_crystal) if p.cloud is not None]
        for f in store.facts(conn, olds):
            if f.last is None and f.base_key is not None:
                store.answer(conn, f.pair, "base", agent=store.SILENT, seen_key=f.base_key, seen_body=f.base_body,
                             mine_before=f.own.revision, mine_after=f.own.revision)
        moved = conn.execute(
            "UPDATE version_pair p SET crystal = %s, cloud = NULL "
            "WHERE p.crystal = %s AND NOT EXISTS (SELECT 1 FROM version_pair q WHERE q.mine = p.mine "
            "AND q.crystal = %s)", (new[1], str(old_crystal), new[1])).rowcount
    return {"pairs": moved, "old": old[1], "new": new_remote}


def _refuse_taken(conn, url: str, crystal_id, moved: bool = False) -> None:
    why = taken(conn, url, crystal_id, moved=moved)
    if why:
        raise RemoteError(f"the server names the crystal {crystal_id}, but {why}: this invitation is refused, nothing "
                          "was sent", code="crystal_taken", status=409)


RETRY_WAITS = (2.0, 5.0)    # с: вход тем же кодом после обрыва ответа — через 2 с и ещё через 5 (fix-1)
PREVIEW_KEPT = 15 * 60      # с: ответ предпросмотра по хэшу кода — повтор после обрыва его второй раз не спрашивает
_sleep = time.sleep         # пауза между повторами входа; тест подменяет
_previews: dict[tuple[str, str], tuple[float, dict]] = {}
_previews_lock = threading.Lock()


def _preview_key(url: str, code: str) -> tuple[str, str]:
    return url, hashlib.sha256((code or "").strip().encode()).hexdigest()


def _keep_preview(url: str, code: str, seen: dict) -> None:
    now = time.monotonic()
    with _previews_lock:
        for key in [k for k, (at, _) in _previews.items() if now - at > PREVIEW_KEPT]:
            del _previews[key]
        _previews[_preview_key(url, code)] = (now, seen)


def kept_preview(url: str, code: str) -> dict | None:
    """Ответ предпросмотра этого кода за последние 15 минут: после обрыва входа сервер предпросмотр уже не даст
    (код использован), а «Повторить» идёт без него («Доступ», «Повтор входа»)."""
    with _previews_lock:
        held = _previews.get(_preview_key(url, code))
    return held[1] if held and time.monotonic() - held[0] <= PREVIEW_KEPT else None


def _device(device: str | None) -> str:
    """Название этого устройства для сервера: то же в предпросмотре и во входе (по нему сервер узнаёт повтор)."""
    return device or platform.node() or "amemo"


def preview(conn: psycopg.Connection, address: str, code: str, *, agent: str | None = None,
            device: str | None = None, opener=None, moved: bool = False) -> dict:
    """Что даст приглашение сервера address, не тратя код (POST /api/v1/join/preview): кристалл, роль, приглашение
    ли это устройства, срок; и что из этого следует здесь — имя, которое кристалл получит (свободное), подключён ли он
    уже. Сервер без предпросмотра (старее этой версии) — server_old; формат обмена новее своего — update_required."""
    from . import sync

    url = base_url(address)
    try:
        # uid и устройство: использованный тем же человеком с этого устройства код, ответ на который не дошёл,
        # сервер показывает как повтор (repeat), и вход тем же кодом даёт новый токен
        me = identity.find(conn, agent) if agent else None
        asked = {"code": (code or "").strip(), "device": _device(device)}
        if me:
            asked["uid"] = me["uid"]
        try:
            seen = _request("POST", f"{url}/api/v1/join/preview", body=asked, opener=opener)
            kept = kept_preview(url, code) if seen.get("repeat") else None
            if kept:                          # короткий ответ повтора без записей: «да» про «созданный заново?»,
                seen = {**kept, **seen}       # «Вы там» и записи первого ответа остаются в силе
        except RemoteError as e:
            # «Повторить» после обрыва входа: код мог быть уже принят, и предпросмотр его отвергает. Ответ первого
            # раза помнится 15 минут — по нему вход тем же кодом идёт ещё раз (fix-1); сервер решит, повтор ли это
            seen = kept_preview(url, code) if e.code == "invitation_invalid" else None
            if seen is None:
                raise
    except RemoteError as e:
        if e.status in (404, 405) and e.code in ("not_found", "http_404", "http_405"):
            raise RemoteError("the server runs an older amemo without this check: ask its administrator to update "
                              "it", code="server_old", status=409) from None
        raise
    if seen.get("format") != sync.FORMAT:
        raise RemoteError(f"the server exchanges records in a newer format ({seen.get('format')}): update amemo",
                          code="update_required", status=409)
    crystal = seen.get("crystal") or {}
    _refuse_taken(conn, url, crystal.get("id"), moved)
    held = conn.execute("SELECT name, CASE WHEN sync THEN sync_state ELSE 'detached' END, url FROM remote "
                        "WHERE crystal = %s", (crystal.get("id"),)).fetchone() if crystal.get("id") else None
    # the copy held for another address reaches here only when taken() let it move (moved, a checked statement of
    # the owner): it is not «connected» here, it is connected again at this address (read-6 live-moved-1)
    moving = held is not None and held[2] != url
    former = conn.execute("SELECT name, retired_at IS NOT NULL FROM crystal WHERE id = %s AND mirror IS NOT NULL",
                          (crystal.get("id"),)).fetchone() if crystal.get("id") and held is None else None
    wanted = _name(None, crystal.get("name") or urlsplit(url).hostname or "team")
    final, n = wanted, 1
    while conn.execute("SELECT 1 FROM remote WHERE name = %s", (final,)).fetchone():
        n += 1
        final = f"{wanted[:60]}-{n}"
    if held is not None:
        row = conn.execute("SELECT name FROM crystal WHERE id = %s", (crystal.get("id"),)).fetchone()
        label = row[0] if row else crystal.get("name") or final
    elif former is not None:
        label = free_label(conn, former[0]) if former[1] else former[0]
    else:
        label = free_label(conn, crystal.get("name") or final)
    again = rebuilt(conn, url, crystal.get("id"), seen.get("records"))
    _keep_preview(url, code, seen)
    count = seen.get("record_count")
    return {"url": url, "crystal": {"id": crystal.get("id"), "name": crystal.get("name")}, "role": seen.get("role"),
            **({"record_count": count} if type(count) is int and 0 <= count <= 2**53 - 1 else {}),
            **({"rebuilt": again} if again else {}),
            "label": label,
            "device": bool(seen.get("device")), "expires_at": seen.get("expires_at"),
            "name": held[0] if held else final,
            # подключён и обменивается — второй раз не подключают; остановленный обмен (отключён, доступ отозван, сервер
            # восстановлен из копии) подключают снова тем же кристаллом: копия здесь и продолжает обмен
            "repeat": bool(seen.get("repeat")),
            # визитки: прежний сервер их не знает — переключателя «Показать Pass Card» нет
            "people": seen.get("people") is True,
            # «Вы автор 412 записей» и «Вы там: Анна» — как назвал сервер (прежний сервер их не называет)
            **({"you": seen["you"]} if isinstance(seen.get("you"), dict) else {}),
            **({"member": seen["member"]} if isinstance(seen.get("member"), dict) else {}),
            # sync off (purge leaves sync_state NULL) counts as detached, not as connected (review life-15)
            "connected": held is not None and not moving and held[1] not in sync.STOPPED,
            "detached": (held is not None and (moving or held[1] in sync.STOPPED)) or former is not None}


def free_label(conn: psycopg.Connection, wanted: str) -> str:
    """Имя кристалла здесь: wanted, а если его носит другой действующий кристалл — «wanted (2)», «(3)», …"""
    from . import crystals

    wanted = crystals.check_name(wanted[:crystals.NAME_MAX])
    final, n = wanted, 1
    while True:
        try:
            crystals._free(conn, final)
            return final
        except crystals.CrystalError:
            n += 1
            final = f"{wanted[:crystals.NAME_MAX - 6]} ({n})"


def add(conn: psycopg.Connection, address: str, code: str, *, agent: str, name: str | None = None,
        device: str | None = None, opener=None, previewed: bool | dict = False, moved: bool = False,
        rebuilt: bool | None = None, person_name: str | None = None, adopt: bool = False) -> dict:
    """Принять приглашение сервера address кодом code от человека agent этой базы и запомнить кристалл.

    rebuilt — ответ на «это тот же кристалл, созданный заново?» (preview → rebuilt): нужен, когда предпросмотр его
    задал, иначе rebuilt_question до того, как код потрачен; true — remote.rebuild после входа. previewed — ответ
    предпросмотра тем же кодом (api.remote_connect), True — предпросмотр был, без ответа. adopt — the person agreed to
    take the id of a device invitation made for that id (the window showed «Вы там: …»; --this-is-me)."""
    from . import key_join

    url = base_url(address)
    if name is not None and conn.execute("SELECT 1 FROM remote WHERE name = %s", (_name(name, ""),)).fetchone():
        raise RemoteError(f"the name {name!r} is taken: amemo remote list", code="exists", status=409)
    me = identity.show(conn, agent)
    # до того, как код потрачен: сервер не может назвать кристалл этого устройства (taken). Сервер без предпросмотра
    # (старее) проверяется после входа и ещё раз при первом обмене (sync.attach)
    seen = previewed if isinstance(previewed, dict) else None
    try:
        if not previewed:                     # api.remote_connect уже спросил предпросмотр тем же кодом
            seen = preview(conn, url, code, agent=agent, device=device, opener=opener, moved=moved)
    except RemoteError as e:
        if e.code != "server_old":
            raise
    question = (seen or {}).get("rebuilt")
    if question and rebuilt is None:
        raise RemoteError(f"the server names another crystal, but it looks made again from the copy "
                          f"«{question['name']}» kept here ({question['by']}): answer whether it is the same crystal "
                          "made again (rebuilt true or false) — the code is not spent", code="rebuilt_question",
                          status=409, extra={"name": question["name"]})
    # приглашение устройства человека, чей id там другой («Вы там: Анна», «Доступ»): «Подключить» берёт тот id
    # (identity.adopt) — после входа, а отказы adopt (identity_taken; подключения под своим id — identity_remote)
    # приходят до того, как код потрачен. Свои записи переходят на тот id вместе с человеком (ON UPDATE CASCADE)
    member = (seen or {}).get("member") if (seen or {}).get("device") else None
    adopting = member["uid"] if isinstance(member, dict) and isinstance(member.get("uid"), str) \
        and member["uid"] != me["uid"] else None
    if adopting is not None:
        try:
            identity.may_adopt(conn, agent, adopting)
        except identity.IdentityError as e:
            raise RemoteError(str(e), code=e.code if e.code in ("identity_taken", "identity_remote")
                              else "bad_answer", status=409) from None
        if not isinstance(member.get("name"), str) or not member["name"].strip():
            raise RemoteError("the server names no person for the id of this device invitation", code="bad_answer",
                              status=502)
        if not adopt:
            # the id of this base changes only when the person said yes: the code is not spent (review-train-1)
            raise RemoteError(f"this device invitation is for {member['name']} (id {adopting[:8]}): connecting makes "
                              "this computer that person, and its own records move to that id. If it is you, connect "
                              "again with the same code and --this-is-me", code="identity_mismatch", status=409)
    # person_name — имя из поля окна «Имя» (api.remote_connect): уходит при входе, Профиль меняет вызывающий
    asked = {"code": (code or "").strip(), "name": person_name or me["name"], "uid": adopting or me["uid"],
             "device": _device(device)}
    # обычное приглашение сервера, который назвал наш набор подписи: вход подписан своим id (автор записей и
    # исключённый доказывают себя). Прежний сервер набора не называет, и поля proof ему нет
    there = kept_preview(url, code) or {}
    if adopting is None and key_join.reads(there):
        proof = key_join.proof_by_code(conn, agent, server=url, crystal=(there.get("crystal") or {}).get("id"),
                                       code=asked["code"])
        if proof is not None:
            asked["proof"] = proof
    try:
        made = _join(url, asked, opener)
    except RemoteError as e:
        if e.code == "identity_mismatch":
            from . import keyfile
            # приглашение сделано для другого id (второе устройство, автор записей). Код цел: после «Ввести» с файлом
            # ключа того id он подходит. Но если файл здесь uid уже не принесёт, а введённый id стал бы прежним, совет
            # о файле вредит: нужно приглашение для нового участника
            if not keyfile.takes_uid(conn):
                raise RemoteError("this invitation is for another id, and this computer is known under its own one "
                                  "already: ask for an invitation for a new member (the code is not spent)",
                                  code="identity_remote", status=409) from None
            raise RemoteError("this invitation is for another device of a person with another id: enter the key file "
                              "of the first device here first (Settings, Profile, Private key: Enter), then connect "
                              "again with the same code", code="identity_mismatch", status=409) from None
        # обрыв, оборванное или чужое тело, 5xx (фронт без службы за ним): сервер мог принять код, а ответ не дошёл
        if e.code not in ("unreachable", "bad_answer") and e.status < 500:
            raise
        raise _lost(e) from None
    if not isinstance(made.get("token"), str) or not made["token"]:
        raise _lost(RemoteError("the answer of the server has no token", code="unreachable", status=503))
    named = (made.get("crystal") or {}).get("id")
    before = conn.execute("SELECT name FROM remote WHERE crystal = %s", (named,)).fetchone() if named else None
    adopted = False
    try:
        said = (made.get("member") or {}).get("uid")
        if said is not None and str(said) != asked["uid"]:
            # сервер говорит о людях только то, что касается владельца этого компьютера: другой uid в ответе — не
            # его вход; токен отзывается, здесь ничего не остаётся
            raise RemoteError("the server answered for another person than the one who joined", code="bad_answer",
                              status=502)
        if adopting is not None:
            identity.adopt(conn, agent, adopting)
            adopted = True
        stored = _store(conn, url, made, name, moved, agent=agent)
        if question and rebuilt and before is None and named == (seen.get("crystal") or {}).get("id"):
            stored["rebuilt"] = rebuild(conn, question["crystal"], stored["name"])
        stored["member_name"] = (made.get("member") or {}).get("name")    # имя этого человека на сервере
        return stored
    except Exception as e:
        # код уже потрачен, а подключение здесь не записано: токен этого входа отзывается на сервере, здесь не
        # остаётся ничего наполовину. Новая строка удаляется; отключённая копия, которую подключали снова,
        # возвращается в прежнее состояние (её записи не трогаются)
        if not conn.autocommit:
            conn.rollback()
        elif adopted:                         # id взят, а подключение не записано: прежний id возвращается
            try:
                identity.adopt(conn, agent, me["uid"])
            except identity.IdentityError:
                log.warning("the id %s stays after a failed connection", adopting)
        if before is not None:
            conn.execute("UPDATE remote SET token = '', token_id = NULL, sync = false, sync_state = 'detached', "
                         "state = 'removed' WHERE name = %s AND token = %s", (before[0], made.get("token")))
        else:
            conn.execute("DELETE FROM remote WHERE token = %s", (made.get("token"),))
        try:
            _request("DELETE", f"{url}/api/v1/team/tokens/{made.get('token_id')}", token=made.get("token"),
                     opener=opener)
        except RemoteError:
            pass
        if isinstance(e, RemoteError):
            raise
        raise RemoteError(f"the server accepted the invitation, but this device could not record the connection "
                          f"({type(e).__name__}): nothing is kept here and the new device token is revoked; the "
                          "invitation code is used — ask for a new one", code="connect_failed", status=500) from e


def _broken(e: RemoteError) -> bool:
    """Ответ на вход не дошёл целым: обрыв, оборванное или чужое тело, 5xx (фронт без службы за ним)."""
    return e.code in ("unreachable", "bad_answer") or e.status >= 500


def _join(url: str, asked: dict, opener) -> dict:
    """POST /join; ответ не дошёл — тот же запрос через 2 с и ещё через 5 (fix-1). Сервер узнаёт повтор по коду,
    uid и устройству: первый вход записан — новый токен, не записан — обычный вход. Отказ — сразу наружу; отказ о
    самом доказательстве (сервер известен людям под другим адресом) — тот же запрос ещё раз без него, как прежде; он
    же — на «слишком часто» (429): порог останавливает отказ, а верный код без доказательства — никогда."""
    from . import key_join

    waits = list(RETRY_WAITS)
    while True:
        try:
            made = _request("POST", f"{url}/api/v1/join", opener=opener, body=asked)
            if isinstance(made.get("token"), str) and made["token"]:
                return made
            failed = RemoteError("the answer of the server has no token", code="unreachable", status=503)
        except RemoteError as e:
            if "proof" in asked and e.code in (*key_join.UNREAD, "too_many_requests"):
                asked = {k: v for k, v in asked.items() if k != "proof"}
                continue
            if not _broken(e):
                raise
            failed = e
        if not waits:
            raise failed
        _sleep(waits.pop(0))


def _lost(e: Exception) -> RemoteError:
    """Ответ на вход не дошёл целым: тот же код с этого устройства в течение 15 минут даёт новый токен."""
    return RemoteError(f"{e}. The server may have accepted the code before the connection broke: connect again "
                       "with the same code from this device within 15 minutes; later ask the administrator for "
                       "a device invitation", code="unreachable", status=503)


def _store(conn: psycopg.Connection, url: str, made: dict, name: str | None, moved: bool = False, *,
           agent: str | None = None, brief: bool = False) -> dict:
    """Запомнить подключение после входа (код уже потрачен): новая строка или копия того же кристалла снова. brief —
    строка кристалла «кратко»: обмен с первого мгновения не включается."""
    crystal = made.get("crystal") or {}
    _refuse_taken(conn, url, crystal.get("id"), moved)  # сервер назвал при входе не тот кристалл, что в предпросмотре
    if crystal.get("id"):
        _rejoin(conn, crystal["id"], agent=agent)
    wanted = _name(name, crystal.get("name") or urlsplit(url).hostname or "team")
    final, n = wanted, 1
    while conn.execute("SELECT 1 FROM remote WHERE name = %s", (final,)).fetchone():
        n += 1
        final = f"{wanted[:60]}-{n}"
    member = made.get("member") or {}
    old = conn.execute("SELECT name FROM remote WHERE crystal = %s", (crystal.get("id"),)).fetchone() \
        if crystal.get("id") else None
    if old is not None:
        # тот же кристалл уже был подключён (копия осталась, подключение отключено amemo remote remove): копия
        # подключается заново. Всё, что она знала, — неподтверждённое: сервер мог потерять это при восстановлении;
        # первая порция подтверждает то, что у сервера есть, а неподтверждённое копия не удаляет никогда
        with conn.transaction():
            # a former copy merged into another crystal while its connection row stayed (detached): it comes back
            # active under a free name, as _rejoin does without the row (fixes-storage-7)
            gone = conn.execute("SELECT name FROM crystal WHERE id = %s AND retired_at IS NOT NULL",
                                (crystal["id"],)).fetchone()
            if gone is not None:
                conn.execute("UPDATE crystal SET retired_at = NULL, merged_into = NULL, name = %s WHERE id = %s",
                             (free_label(conn, gone[0]), crystal["id"]))
            conn.execute("UPDATE remote SET url = %s, token = %s, token_id = %s, crystal_name = %s, role = %s, "
                         "member = %s, checked_at = now(), state = 'connected', sync = %s, cursor = 0, "
                         "cursor_mark = NULL, sync_state = NULL, sync_error = NULL, retry = false, complete = false, "
                         "journal_end = NULL WHERE name = %s",
                         (url, made["token"], made.get("token_id"), crystal.get("name"), member.get("role"),
                          member.get("uid"), not brief, old[0]))
            # всё, что копия помнила о прежнем журнале (номера позиций по записям, отложенные документы, паузы
            # скачивания), — из журнала, который сервер мог потерять: после восстановления номера начинаются ниже, и
            # прежние позиции молча пропускали бы новые изменения. Копия забывает их; полный обмен с нуля восстановит
            conn.execute("UPDATE sync_known SET confirmed = false, seq = NULL WHERE remote = (SELECT id FROM remote "
                         "WHERE name = %s)", (old[0],))
            conn.execute("DELETE FROM sync_parked WHERE remote = (SELECT id FROM remote WHERE name = %s)", (old[0],))
            conn.execute("DELETE FROM sync_fetch WHERE remote = (SELECT id FROM remote WHERE name = %s)", (old[0],))
            from . import people_net, sync           # список визиток — тоже с начала (net-12)
            people_net.forget(conn, conn.execute("SELECT id FROM remote WHERE name = %s", (old[0],)).fetchone()[0])
            sync.mirror(conn, conn.execute("SELECT id FROM remote WHERE name = %s", (old[0],)).fetchone()[0])
            from . import key_join
            key_join.forget(conn, crystal["id"], old[0])
        return get(conn, old[0])
    rid = uuid7()
    # синхронизация включена по умолчанию (спецификация синхронизации, решение 8): копию заводит первый обмен
    # (sync.exchange → sync.enable), сеть здесь не нужна
    conn.execute("INSERT INTO remote (id, name, url, token, token_id, crystal, crystal_name, role, member, "
                 "checked_at, state, sync) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, now(), 'connected', true)",
                 (rid, final, url, made["token"], made.get("token_id"), crystal.get("id"), crystal.get("name"),
                  member.get("role"), member.get("uid")))
    if crystal.get("id"):
        from . import key_join
        key_join.forget(conn, crystal["id"], final)
    return get(conn, final)


def _rejoin(conn: psycopg.Connection, crystal_id, *, agent: str | None) -> None:
    """The person connects a former copy again (crystal.mirror, no connection row): it becomes the copy of this
    crystal once more. A merged one comes back active under a free name (review life-6); notes written in it since it
    was left stay own and unlocked — they move to a new personal crystal of the same name before the copy is guarded
    again (review life-7). Nothing happens for any other crystal."""
    from . import crystals, sync

    row = conn.execute("SELECT name, retired_at IS NOT NULL, mirror FROM crystal WHERE id = %s AND mirror IS NOT NULL "
                       "AND NOT EXISTS (SELECT 1 FROM remote r WHERE r.crystal = crystal.id)",
                       (str(crystal_id),)).fetchone()
    if row is None:
        return
    label, retired, _ = row
    if retired:
        conn.execute("UPDATE crystal SET retired_at = NULL, merged_into = NULL, name = %s WHERE id = %s",
                     (free_label(conn, label), str(crystal_id)))
    notes = [f"atm:{r[0]}" for r in conn.execute("SELECT id FROM atom WHERE crystal = %s ORDER BY id",
                                                 (str(crystal_id),)).fetchall()]
    if notes:
        who = agent or sync.SYNC_AGENT
        mine = crystals.create(conn, free_label(conn, label), agent=who)
        crystals.move(conn, mine["id"], notes, agent=who)
    conn.execute("UPDATE crystal SET mirror = mirror - 'left' WHERE id = %s", (str(crystal_id),))
    adopt(conn, only=crystal_id)


def adopt(conn: psycopg.Connection, *, only=None) -> list[str]:
    """Copies restored from a backup (crystal.mirror, 0059) without their connection: each gets a detached remote row
    without a token, and all its records, revisions and links count as known but unconfirmed. The guard protects the
    copy again, amemo remote add for the same address (or moved) connects it again, the first exchange reads the
    server completely before anything is queued, and what the server does not have any more is sent only on request
    (sync.resend_lost). The dump cannot tell the unsent texts of the copy apart: they wait for a look, not for a
    push. Returns the names of the adopted connections."""
    if conn.execute("SELECT to_regclass('sync_known'), "
                    "(SELECT 1 FROM information_schema.columns WHERE table_name = 'crystal' AND column_name = 'mirror' "
                    "AND table_schema = current_schema())").fetchone()[1] is None:
        return []
    # a copy left by the person (remote.remove, mirror.left) or merged into another crystal is not a copy any more
    rows = conn.execute("SELECT c.id, c.name, c.mirror FROM crystal c WHERE c.mirror IS NOT NULL AND NOT EXISTS "
                        "(SELECT 1 FROM remote r WHERE r.crystal = c.id) AND coalesce(c.mirror->>'left', '') <> 'true' "
                        "AND c.retired_at IS NULL AND (%(only)s::uuid IS NULL OR c.id = %(only)s::uuid) ORDER BY c.id",
                        {"only": str(only) if only else None}).fetchall()
    out = []
    for crystal_id, label, mirror in rows:
        wanted = _name(None, (mirror or {}).get("name") or label or "team")
        final, n = wanted, 1
        while conn.execute("SELECT 1 FROM remote WHERE name = %s", (final,)).fetchone():
            n += 1
            final = f"{wanted[:60]}-{n}"
        rid = uuid7()
        base = (mirror or {}).get("base")
        with conn.transaction():
            conn.execute("INSERT INTO remote (id, name, url, token, crystal, crystal_name, base, sync, sync_state, "
                         "state, complete) VALUES (%s, %s, %s, '', %s, %s, %s, false, 'detached', 'removed', false)",
                         (rid, final, (mirror or {}).get("url") or "", crystal_id, (mirror or {}).get("name"),
                          base))
            for kind, sql in (("atom", "SELECT id FROM atom WHERE crystal = %(c)s"),
                              ("revision", "SELECT r.id FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
                                           "WHERE a.crystal = %(c)s"),
                              ("link", "SELECT l.id FROM link l JOIN atom a ON a.id = l.src_atom "
                                       "WHERE a.crystal = %(c)s")):
                conn.execute(f"INSERT INTO sync_known (ref, remote, kind, confirmed) SELECT x.id, %(r)s, %(k)s, false "
                             f"FROM ({sql}) x ON CONFLICT (ref) DO NOTHING", {"c": crystal_id, "r": rid, "k": kind})
            # the files of the copy with the server's ids (mirror_object, 0059); a dump made before it: the files the
            # revisions of the copy cite, under their own ids (review exchange-8, life-10, privacy-6)
            if conn.execute("SELECT 1 FROM mirror_object WHERE crystal = %s LIMIT 1", (crystal_id,)).fetchone():
                conn.execute("INSERT INTO sync_object (object_id, remote, origin, wire) SELECT object_id, %s, origin, "
                             "wire FROM mirror_object WHERE crystal = %s ON CONFLICT DO NOTHING", (rid, crystal_id))
            else:
                conn.execute("INSERT INTO sync_object (object_id, remote, origin) SELECT DISTINCT s.object_id, %s, "
                             "'pulled' FROM source s JOIN atom_revision v ON v.id = s.atom_revision_id JOIN atom a "
                             "ON a.id = v.atom_id WHERE a.crystal = %s AND s.object_id IS NOT NULL "
                             "ON CONFLICT DO NOTHING", (rid, crystal_id))
        out.append(final)
    return out


COLUMNS = "name, url, crystal, crystal_name, role, member, token_id, added_at, checked_at, state"


def _view(row) -> dict:
    keys = COLUMNS.split(", ")
    out = dict(zip(keys, row))
    for key in ("crystal", "member", "token_id"):
        out[key] = str(out[key]) if out[key] else None
    for key in ("added_at", "checked_at"):
        out[key] = out[key].isoformat() if out[key] else None
    return out


def listing(conn: psycopg.Connection) -> list[dict]:
    return [_view(r) for r in conn.execute(f"SELECT {COLUMNS} FROM remote ORDER BY name").fetchall()]


def get(conn: psycopg.Connection, name: str) -> dict:
    row = conn.execute(f"SELECT {COLUMNS} FROM remote WHERE name = %s", (name,)).fetchone()
    if row is None:
        raise RemoteError(f"no connected crystal {name!r}: amemo remote list", code="not_found", status=404)
    return _view(row)


def _token(conn, name: str) -> tuple[str, str, str | None]:
    row = conn.execute("SELECT url, token, token_id FROM remote WHERE name = %s", (name,)).fetchone()
    if row is None:
        raise RemoteError(f"no connected crystal {name!r}: amemo remote list", code="not_found", status=404)
    return row[0], row[1], str(row[2]) if row[2] else None


def check(conn: psycopg.Connection, name: str, *, opener=None) -> dict:
    """Роль и состояние связи по GET /api/v1/session сервера."""
    url, token, _ = _token(conn, name)
    try:
        session = _request("GET", f"{url}/api/v1/session", token=token, opener=opener)
        role, state = session.get("role"), "connected"
    except RemoteError as e:
        role, state = None, "unauthorized" if e.status in (401, 403) else "unreachable"
    conn.execute("UPDATE remote SET checked_at = now(), state = %s, role = coalesce(%s, role) WHERE name = %s",
                 (state, role, name))
    return get(conn, name)


def remove(conn: psycopg.Connection, name: str, *, opener=None) -> dict:
    """Отозвать токен этого устройства на сервере (сервер недоступен — запись всё равно забывается) и забыть."""
    url, token, token_id = _token(conn, name)
    revoked = False
    if token_id:
        try:
            _request("DELETE", f"{url}/api/v1/team/tokens/{token_id}", token=token, opener=opener)
            revoked = True
        except RemoteError:
            revoked = False
    # its question «Ваш id сделан …» goes with it: no exchange would take it back; and the name the server gave this
    # person (sync.member_key): the next connection asks for it again
    conn.execute("DELETE FROM meta WHERE key IN (SELECT k || crystal::text FROM remote, "
                 "unnest(ARRAY['keys_ask:', 'member_agent:']) k WHERE name = %s)", (name,))
    copy = conn.execute(
        "SELECT EXISTS (SELECT 1 FROM atom a JOIN remote r ON r.crystal = a.crystal WHERE r.name = %s)",
        (name,)).fetchone()[0] if conn.execute("SELECT to_regclass('sync_known')").fetchone()[0] else False
    # кристалл подключения заведён на этом устройстве (подключение из приложения, sync.attach), даже если копию
    # удалили (синхронизация выключена): без записи подключения он стал бы «кристаллом этого устройства», и
    # подключить его снова не дал бы taken (найдено живой проверкой сервера команды)
    held = conn.execute("SELECT EXISTS (SELECT 1 FROM crystal c JOIN remote r ON r.crystal::text = c.id::text "
                        "WHERE r.name = %s)", (name,)).fetchone()[0]
    if copy or held:
        # у кристалла есть локальная копия: подключение отключается, но остаётся — копия по-прежнему охраняется
        # (её записи не правятся мимо сервера), а amemo remote add для того же кристалла подключает её снова
        conn.execute("UPDATE remote SET token = '', token_id = NULL, sync = false, sync_state = 'detached', "
                     "state = 'removed' WHERE name = %s", (name,))
        return {"name": name, "removed": True, "token_revoked": revoked, "copy_kept": bool(copy)}
    # the crystal stays as a personal one; mirror keeps the server it came from, marked left: no restore and no
    # preview makes it a copy again, only connecting it (taken, _rejoin) (review life-7, privacy-5)
    conn.execute("UPDATE crystal SET mirror = mirror || '{\"left\": true}'::jsonb WHERE mirror IS NOT NULL AND id = "
                 "(SELECT crystal FROM remote WHERE name = %s)", (name,))
    conn.execute("DELETE FROM remote WHERE name = %s", (name,))
    return {"name": name, "removed": True, "token_revoked": revoked}
