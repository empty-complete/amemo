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

import http.client
import ipaddress
import json
import platform
import re
import socket
import ssl
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import quote, urlsplit

import psycopg

from . import identity, limits, settings, team
from .ids import uuid7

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


class RemoteError(team.TeamError):
    """Неверный адрес или имя, ответ сервера с отказом (его code и статус), нет связи; для CLI — как TeamError."""

    def __init__(self, message: str, *, code: str = "bad_request", status: int = 400):
        super().__init__(message, code=code)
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
            raise RemoteError(f"the server answered {e.code}: {str(detail)[:500]}", code=code or f"http_{e.code}",
                              status=e.code) from None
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


def _resolve(host: str, port: int, timeout: float) -> list[str]:
    """Все адреса имени, один раз (getaddrinfo), не дольше timeout: getaddrinfo своего срока не знает и идёт в
    отдельном потоке; адрес в URL — он сам."""
    try:
        return [str(ipaddress.ip_address(host))]
    except ValueError:
        pass
    result: list = []

    def look():
        try:
            result.append(socket.getaddrinfo(host, port, type=socket.SOCK_STREAM))
        except (OSError, UnicodeError) as e:
            result.append(e)
    worker = threading.Thread(target=look, daemon=True)
    worker.start()
    worker.join(timeout)
    if not result:
        raise RemoteError(f"no connection to {host}: the name resolves too slowly", code="unreachable", status=503)
    if isinstance(result[0], Exception):
        raise RemoteError(f"no connection to {host}: the name does not resolve ({result[0]})", code="unreachable",
                          status=503)
    return list(dict.fromkeys(row[4][0] for row in result[0]))


class _Pinned(http.client.HTTPSConnection):
    """HTTPS ровно на проверенные адреса: имя второй раз не разрешается, сертификат сверяется с именем из URL
    (server_hostname). Адреса пробуются по порядку в одном сроке, следующий — только когда соединение не
    установилось (не после TLS и не после отправки запроса). Сырой сокет отдаётся сторожу сразу после соединения —
    до TLS; отказ TLS закрывает его сразу."""

    def __init__(self, host: str, port: int, addresses: list[str], context, end: float, guard):
        super().__init__(host, port, timeout=min(TIMEOUT, max(end - time.monotonic(), 0.001)), context=context)
        self._addresses, self._tls, self._end, self._guard = addresses, context, end, guard

    def connect(self):
        failed: OSError | None = None
        for address in self._addresses:
            left = self._end - time.monotonic()
            if left <= 0:
                break
            # сокет на сам адрес: create_connection разрешил бы его ещё раз через getaddrinfo
            family = socket.AF_INET6 if ipaddress.ip_address(address.split("%")[0]).version == 6 else socket.AF_INET
            sock = socket.socket(family, socket.SOCK_STREAM)
            try:
                sock.settimeout(min(TIMEOUT, left))
                sock.connect((address, self.port))
            except OSError as e:
                sock.close()
                failed = e
                continue
            try:
                self._guard(sock)
                self.sock = self._tls.wrap_socket(sock, server_hostname=self.host)
                # TLS забирает файл у сырого сокета (detach): сторож должен знать и новый, иначе срок его не закроет
                self._guard(self.sock)
            except BaseException:
                sock.close()
                if self.sock is not None:
                    self.sock.close()
                raise
            return
        raise failed or TimeoutError("the deadline of the request has passed")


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
    addresses = _resolve(host, port, limits.OUTSIDE_DEADLINE)
    if not addresses:
        raise RemoteError(f"no connection to {host}: the name has no address", code="unreachable", status=503)
    if host not in private and not all(public_address(a) for a in addresses):
        raise RemoteError(f"the address {url!r} leads into a private network: it is not asked",
                          code="address_private", status=400)
    # путь и запрос — по правилам URL: буквы не ASCII и пробелы закодированы, «%» уже закодированного не трогается
    path = quote(parts.path or "/", safe="/%:@!$&'()*+,;=-._~") + \
        (f"?{quote(parts.query, safe='/%:@!$&()*+,;=?-._~')}" if parts.query else "")
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    lock, sockets, expired = threading.Lock(), [], []

    def guard(sock):
        with lock:
            sockets.append(sock)
            if expired:
                _shut(sock)
                raise TimeoutError("the deadline of the request has passed")

    def kill():
        with lock:
            expired.append(True)
            for sock in sockets:
                _shut(sock)

    left = end - time.monotonic()
    if left <= 0:
        raise RemoteError(f"no connection to {host}: the server answers too slowly", code="unreachable", status=503)
    connection = _Pinned(host, port, addresses, context or ssl.create_default_context(), end, guard)
    timer = threading.Timer(left, kill)
    timer.daemon = True
    timer.start()
    slow = f"the server answers too slowly (over {limits.OUTSIDE_DEADLINE:g} s)"
    try:
        connection.request(method, path, body=data, headers=headers)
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
    finally:
        timer.cancel()
        connection.close()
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


def taken(conn: psycopg.Connection, url: str, crystal_id) -> str | None:
    """Почему этот сервер не может стать кристаллом id здесь, или None. Сервер сам называет id своего кристалла, а id
    кристаллов не секрет (base_id, .amemo.toml): сервер, назвавший id кристалла этого устройства, получил бы его записи
    первым же обменом. Подключение берёт только кристалл, которого здесь ещё нет, или копию этого же адреса (её
    подключают снова); основной, личный кристалл и копию другого сервера — нет."""
    if not crystal_id:
        return None
    held = conn.execute("SELECT url FROM remote WHERE crystal = %s", (str(crystal_id),)).fetchone()
    if held is not None:
        return None if held[0] == url else "it is the copy of another team server's crystal on this device"
    if conn.execute("SELECT 1 FROM crystal WHERE id = %s", (str(crystal_id),)).fetchone() is not None:
        return "it is a crystal of this device, not a copy of this server's crystal"
    return None


def _refuse_taken(conn, url: str, crystal_id) -> None:
    why = taken(conn, url, crystal_id)
    if why:
        raise RemoteError(f"the server names the crystal {crystal_id}, but {why}: this invitation is refused, nothing "
                          "was sent", code="crystal_taken", status=409)


def _device(device: str | None) -> str:
    """Название этого устройства для сервера: то же в предпросмотре и во входе (по нему сервер узнаёт повтор)."""
    return device or platform.node() or "amemo"


def preview(conn: psycopg.Connection, address: str, code: str, *, agent: str | None = None,
            device: str | None = None, opener=None) -> dict:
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
        seen = _request("POST", f"{url}/api/v1/join/preview", body=asked, opener=opener)
    except RemoteError as e:
        if e.status in (404, 405) and e.code in ("not_found", "http_404", "http_405"):
            raise RemoteError("the server runs an older amemo without this check: ask its administrator to update "
                              "it", code="server_old", status=409) from None
        raise
    if seen.get("format") != sync.FORMAT:
        raise RemoteError(f"the server exchanges records in a newer format ({seen.get('format')}): update amemo",
                          code="update_required", status=409)
    crystal = seen.get("crystal") or {}
    _refuse_taken(conn, url, crystal.get("id"))
    held = conn.execute("SELECT name, sync_state FROM remote WHERE crystal = %s", (crystal.get("id"),)).fetchone() \
        if crystal.get("id") else None
    wanted = _name(None, crystal.get("name") or urlsplit(url).hostname or "team")
    final, n = wanted, 1
    while conn.execute("SELECT 1 FROM remote WHERE name = %s", (final,)).fetchone():
        n += 1
        final = f"{wanted[:60]}-{n}"
    if held is not None:
        row = conn.execute("SELECT name FROM crystal WHERE id = %s", (crystal.get("id"),)).fetchone()
        label = row[0] if row else crystal.get("name") or final
    else:
        label = free_label(conn, crystal.get("name") or final)
    return {"url": url, "crystal": {"id": crystal.get("id"), "name": crystal.get("name")}, "role": seen.get("role"),
            "label": label,
            "device": bool(seen.get("device")), "expires_at": seen.get("expires_at"),
            "name": held[0] if held else final,
            # подключён и обменивается — второй раз не подключают; остановленный обмен (отключён, доступ отозван, сервер
            # восстановлен из копии) подключают снова тем же кристаллом: копия здесь и продолжает обмен
            "repeat": bool(seen.get("repeat")),
            "connected": held is not None and held[1] not in sync.STOPPED,
            "detached": held is not None and held[1] in sync.STOPPED}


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
        device: str | None = None, opener=None, previewed: bool = False) -> dict:
    """Принять приглашение сервера address кодом code от человека agent этой базы и запомнить кристалл."""
    url = base_url(address)
    if name is not None and conn.execute("SELECT 1 FROM remote WHERE name = %s", (_name(name, ""),)).fetchone():
        raise RemoteError(f"the name {name!r} is taken: amemo remote list", code="exists", status=409)
    me = identity.show(conn, agent)
    # до того, как код потрачен: сервер не может назвать кристалл этого устройства (taken). Сервер без предпросмотра
    # (старее) проверяется после входа и ещё раз при первом обмене (sync.attach)
    try:
        if not previewed:                     # api.remote_connect уже спросил предпросмотр тем же кодом
            preview(conn, url, code, agent=agent, device=device, opener=opener)
    except RemoteError as e:
        if e.code != "server_old":
            raise
    try:
        made = _request("POST", f"{url}/api/v1/join", opener=opener,
                        body={"code": (code or "").strip(), "name": me["name"], "uid": me["uid"],
                              "device": _device(device)})
    except RemoteError as e:
        if e.code == "identity_mismatch":
            # приглашение устройства другого человека: этот amemo — тот же человек под другим id. Отказ — до того,
            # как код потрачен: после amemo identity adopt тот же код подходит
            raise RemoteError("this invitation is for another device of a person with another id: run amemo "
                              "identity adopt <their id> here first (Settings: This is me on another machine), then "
                              "connect again with the same code", code="identity_mismatch", status=409) from None
        # обрыв, оборванное или чужое тело, 5xx (фронт без службы за ним): сервер мог принять код, а ответ не дошёл
        if e.code not in ("unreachable", "bad_answer") and e.status < 500:
            raise
        raise _lost(e) from None
    if not isinstance(made.get("token"), str) or not made["token"]:
        raise _lost(RemoteError("the answer of the server has no token", code="unreachable", status=503))
    named = (made.get("crystal") or {}).get("id")
    before = conn.execute("SELECT name FROM remote WHERE crystal = %s", (named,)).fetchone() if named else None
    try:
        return _store(conn, url, made, name)
    except Exception as e:
        # код уже потрачен, а подключение здесь не записано: токен этого входа отзывается на сервере, здесь не
        # остаётся ничего наполовину. Новая строка удаляется; отключённая копия, которую подключали снова,
        # возвращается в прежнее состояние (её записи не трогаются)
        if not conn.autocommit:
            conn.rollback()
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


def _lost(e: Exception) -> RemoteError:
    """Ответ на вход не дошёл целым: тот же код с этого устройства в течение 15 минут даёт новый токен."""
    return RemoteError(f"{e}. The server may have accepted the code before the connection broke: connect again "
                       "with the same code from this device within 15 minutes; later ask the administrator for "
                       "a device invitation", code="unreachable", status=503)


def _store(conn: psycopg.Connection, url: str, made: dict, name: str | None) -> dict:
    """Запомнить подключение после входа (код уже потрачен): новая строка или копия того же кристалла снова."""
    crystal = made.get("crystal") or {}
    _refuse_taken(conn, url, crystal.get("id"))      # сервер назвал при входе не тот кристалл, что в предпросмотре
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
            conn.execute("UPDATE remote SET url = %s, token = %s, token_id = %s, crystal_name = %s, role = %s, "
                         "member = %s, checked_at = now(), state = 'connected', sync = true, cursor = 0, "
                         "cursor_mark = NULL, sync_state = NULL, sync_error = NULL WHERE name = %s",
                         (url, made["token"], made.get("token_id"), crystal.get("name"), member.get("role"),
                          member.get("uid"), old[0]))
            # всё, что копия помнила о прежнем журнале (номера позиций по записям, отложенные документы, паузы
            # скачивания), — из журнала, который сервер мог потерять: после восстановления номера начинаются ниже, и
            # прежние позиции молча пропускали бы новые изменения. Копия забывает их; полный обмен с нуля восстановит
            conn.execute("UPDATE sync_known SET confirmed = false, seq = NULL WHERE remote = (SELECT id FROM remote "
                         "WHERE name = %s)", (old[0],))
            conn.execute("DELETE FROM sync_parked WHERE remote = (SELECT id FROM remote WHERE name = %s)", (old[0],))
            conn.execute("DELETE FROM sync_fetch WHERE remote = (SELECT id FROM remote WHERE name = %s)", (old[0],))
        return get(conn, old[0])
    rid = uuid7()
    # синхронизация включена по умолчанию (спецификация синхронизации, решение 8): копию заводит первый обмен
    # (sync.exchange → sync.enable), сеть здесь не нужна
    conn.execute("INSERT INTO remote (id, name, url, token, token_id, crystal, crystal_name, role, member, "
                 "checked_at, state, sync) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, now(), 'connected', true)",
                 (rid, final, url, made["token"], made.get("token_id"), crystal.get("id"), crystal.get("name"),
                  member.get("role"), member.get("uid")))
    return get(conn, final)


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
    conn.execute("DELETE FROM remote WHERE name = %s", (name,))
    return {"name": name, "removed": True, "token_revoked": revoked}
