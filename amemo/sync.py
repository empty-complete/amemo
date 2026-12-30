"""Свой amemo: синхронизация подключённого командного кристалла (спецификация 2026-12-14-amemo-crystal-sync-design,
план 2026-12-14-amemo-crystal-sync).

Получение: pull читает порции GET /sync/changes, validate проверяет порцию целиком (ничему из ответа сервера не
верим: формат, база, кристалл, отметка, размеры, перечисления, id, хэш тела ревизии), apply_batch применяет её в
одной транзакции вместе со сдвигом отметки (amemo.sync = 'apply'). Повтор той же порции ничего не меняет: документ
вставляется, только если его нет; неизменяемое сверяется; изменяемое (статус, папка, решение проверки, пункт
очереди, вывод связи) переносится. Порция никогда не пишет вне подключённого кристалла и не трогает личные записи:
id записи другого кристалла — отказ порции (состояние conflict), ничего не применено.

Отправка: queue_units собирает новые записи (их текущую ревизию) и связи, которых сервер не знает (sync_known), в
единицы по локальному пакету; push отправляет их POST /sync/push. Единица помечается sent до запроса и сохраняет
свой id: обрыв после приёма сервером — повтор с тем же id, сервер отвечает прежним ответом (replayed).

Сторож (0036, amemo_sync_guard) не даёт другим путям менять записи подключённого кристалла: local_writes — свои новые
записи, applying — порция. Локальная копия никогда не удаляется сама: только disable с подтверждением (purge).

Соединение — autocommit (db.connect); транспорт — Transport (в тестах — служба в процессе).
"""
from __future__ import annotations

import contextlib
import hashlib
import http.client
import json
import logging
import re
import threading
import uuid
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timezone
from urllib.parse import urlencode

import psycopg
from psycopg.types.json import Jsonb

from . import (
    authorship, canon, cards, folders, identity, limits, link_review, live, private, records, settings, visibility,
)
from .catalyst import credits
from .ids import uuid7

log = logging.getLogger("amemo.sync")

FORMAT = "amem.sync/1"
SYNC_AGENT = "model:amemo-sync"         # агент действий самой синхронизации (папки, снятые дубликаты связей)
DOCS_MAX = 20_000
PAYLOAD_MAX = 1 << 20
STRING_MAX = 100_000
BODY_MAX = 64 << 20
from . import numbering                    # noqa: E402 — номер ревизии: общий предел сервера и участника
STATES = ("in_sync", "partial", "offline", "revoked", "other_server", "history_changed", "format_newer", "conflict",
          "detached", "ontology_changed")
STOPPED = ("revoked", "other_server", "history_changed", "format_newer", "detached")   # обмен ждёт человека
# what this amemo can read beyond amem.sync/1 (literature 10.5): named to the server in GET /sync/state, GET
# /sync/changes and every push; a crystal that needs more answers with its stop sign (format_newer here)
# card_home: a signature of a card is read over its sent form, so the fields the server keeps beside it are no fault
CLIENT_FEATURES = ("cards", "files_optional", "card_home")
FEATURES_KEY = "sync_features"          # meta: the list this amemo named the last time it started
ORDER = ("person", "changeset", "object", "folder", "record", "revision", "link", "review")
STATUSES = ("draft", "needs_review", "auto_verified", "verified", "rejected", "deprecated", "superseded")
REVIEW_STATES = ("none", "pending", "accepted", "declined")
ITEM_STATES = ("queued", "claimed", "done", "obsolete")
# where a violation of a check report names the i-th record of a push unit (@s<i>, items[<i>]: loss-26)
_AT_RECORD = re.compile(r"^(?:@s(\d+)|items\[(\d+)\])(?::|$)")


class SyncError(ValueError):
    """Отказ обмена: state — состояние связи, в которое он переводит (conflict, offline, …), code — для службы."""

    def __init__(self, message: str, *, state: str = "conflict", code: str = "sync_conflict", status: int = 409,
                 sent: bool | None = None, extra: dict | None = None):
        super().__init__(message)
        self.state, self.code, self.status = state, code, status
        self.sent = sent            # у offline: False — запрос точно не ушёл; True — мог уйти (ответ потерян)
        self.extra = extra or {}    # поля задачи сервера сверх detail и code (места спора при принятии, …)


# --- транспорт ---

@dataclass
class Answer:
    status: int
    body: bytes
    content_type: str = "application/json"

    def json(self):
        try:
            return json.loads(self.body or b"null")
        except (ValueError, RecursionError):           # и вложенность [[[… глубже предела
            raise SyncError("the server answered with something that is not JSON") from None


class TransportError(OSError):
    """Нет связи: адрес не отвечает, обрыв, тайм-аут. sent — запрос мог дойти до сервера (обрыв или тайм-аут после
    отправки); False — соединения не было (отказ в соединении, имя не найдено), сервер точно ничего не получил."""

    def __init__(self, message: str = "", *, sent: bool = False):
        super().__init__(message)
        self.sent = sent


class Transport:
    """Запрос к серверу команды: request(method, path, params, json, data, headers) → Answer; нет связи —
    TransportError. Токен и адрес — у реализации."""

    def request(self, method: str, path: str, *, params: dict | None = None, json_body=None, data: bytes | None = None,
                headers: dict | None = None) -> Answer:
        raise NotImplementedError

    def download(self, path: str, dest, limit: int) -> None:
        """Тело ответа GET в файл dest, не больше limit байт; иначе SyncError. Здесь — через request."""
        answer = self.request("GET", path, headers={"Accept": "application/octet-stream"})
        if answer.status >= 300:
            raise _classify(answer)
        if len(answer.body) > limit:
            raise SyncError(f"the file is larger than {limit} bytes", code="too_large")
        dest.write_bytes(answer.body)


class UrlTransport(Transport):
    """urllib без переадресаций (remote._OPENER): токен не уходит на чужой адрес и не идёт по http."""

    def __init__(self, url: str, token: str, timeout: float = 60.0, first_timeout: float = 10.0):
        self.url, self.token, self.timeout = url, token, timeout
        # a server that takes the connection and never answers is given up on after first_timeout, not timeout
        # (simple-23): only for a first GET /sync/state (the exchange, the send preview), which a working server
        # answers at once; any other first request (a forwarded action, a publish preview, the join of a large
        # bundle) may honestly take longer and keeps the full timeout
        self.first_timeout, self.answered = first_timeout, False

    def request(self, method, path, *, params=None, json_body=None, data=None, headers=None) -> Answer:
        import urllib.error
        import urllib.request

        from . import remote

        url = self.url + path + (("?" + urlencode(params)) if params else "")
        # gzip: Caddy сжимает JSON от 512 байт («Доступ», «Сжатые ответы»); zstd не просим — в Python 3.11 его нет
        head = {"Accept": "application/json", "Accept-Encoding": "gzip", **(headers or {})}
        if json_body is not None:
            data = json.dumps(json_body, ensure_ascii=False).encode()
            head["Content-Type"] = "application/json"
        elif data is not None:
            head["Content-Type"] = "application/octet-stream"
        request = urllib.request.Request(url, data=data, method=method, headers=head)
        request.add_unredirected_header("Authorization", f"Bearer {self.token}")
        short = not self.answered and method == "GET" and path.split("?", 1)[0].endswith("/sync/state")
        timeout = min(self.timeout, self.first_timeout) if short else self.timeout
        try:
            with remote._open(request, timeout) as response:
                self.answered = True
                return Answer(response.status, _read(response), response.headers.get("Content-Type", ""))
        except urllib.error.HTTPError as e:
            self.answered = True
            # отказ, тело которого оборвалось или не пришло вовремя, — обрыв связи, а не отказ: единица остаётся
            # отправленной и уходит снова с тем же id (иначе push пометил бы её отклонённой без причины)
            try:
                body = remote.error_body(_inflated(e), broken=True)
            except remote.Unbounded as u:
                raise TransportError(f"the refusal of the server broke off: {u}", sent=True) from None
            return Answer(e.code, body, e.headers.get("Content-Type", "") if e.headers else "")
        except (urllib.error.URLError, OSError) as e:
            raise TransportError(str(getattr(e, "reason", e)), sent=_maybe_sent(e)) from None
        except http.client.HTTPException as e:
            raise TransportError(f"the answer of the server broke off ({type(e).__name__})", sent=True) from None

    def download(self, path: str, dest, limit: int) -> None:
        import urllib.error
        import urllib.request

        from . import remote

        request = urllib.request.Request(self.url + path, method="GET", headers={"Accept": "application/octet-stream"})
        request.add_unredirected_header("Authorization", f"Bearer {self.token}")
        try:
            with remote._open(request, self.timeout) as response, open(dest, "wb") as out:
                size = 0
                while chunk := response.read(1 << 20):
                    size += len(chunk)
                    if size > limit:
                        raise SyncError(f"the file is larger than {limit} bytes", code="too_large")
                    out.write(chunk)
        except urllib.error.HTTPError as e:
            try:
                body = remote.error_body(e, broken=True)
            except remote.Unbounded as u:
                raise TransportError(f"the refusal of the server broke off: {u}", sent=True) from None
            raise _classify(Answer(e.code, body)) from None
        except (urllib.error.URLError, OSError) as e:
            raise TransportError(str(getattr(e, "reason", e)), sent=True) from None
        except http.client.HTTPException as e:
            raise TransportError(f"the file broke off ({type(e).__name__})", sent=True) from None


def _maybe_sent(e: BaseException) -> bool:
    """Мог ли запрос дойти до сервера: отказ в соединении и ненайденное имя — нет; остальное (тайм-аут, обрыв) — да."""
    import socket
    reason = getattr(e, "reason", e)
    return not isinstance(reason, (ConnectionRefusedError, socket.gaierror))


class _Inflating:
    """Сжатое тело ответа как поток распакованного: read1 отдаёт не больше n байт распакованного за шаг, читая
    сжатое по частям; предел read_bounded поэтому считается по распакованному («Доступ», «Сжатые ответы»), и
    маленький ответ, который разворачивается в гигабайты, обрывается на BODY_MAX, а не заполняет память."""

    def __init__(self, response, limit: int = BODY_MAX):
        import zlib

        self.response = response
        self.inflate = zlib.decompressobj(16 + zlib.MAX_WBITS)     # gzip-обёртка
        self.read = getattr(response, "read1", None) or response.read
        self.done = False
        # сжатое тоже считается: байты после конца потока и пустые блоки распакованного не дают, и без этого
        # счёта read_bounded не увидел бы ни предела, ни срока
        self.limit, self.raw = limit + (64 << 10), 0

    @property
    def length(self):                                  # недочитанное сжатое тело — обрыв (read_bounded)
        return getattr(self.response, "length", None)

    def read1(self, n: int) -> bytes:
        import zlib

        from . import remote

        while not self.done:
            try:
                if self.inflate.unconsumed_tail:
                    out = self.inflate.decompress(self.inflate.unconsumed_tail, n)
                else:
                    chunk = self.read(1 << 16)
                    if not chunk:
                        self.done = True
                        if not self.inflate.eof:
                            raise http.client.IncompleteRead(b"")    # сжатое тело кончилось раньше потока gzip
                        return b""
                    if self.inflate.eof:                             # после конца потока gzip — ничего
                        raise http.client.IncompleteRead(b"")
                    self.raw += len(chunk)
                    if self.raw > self.limit:
                        raise remote.Unbounded("too_large", f"the answer of the server is larger than "
                                                            f"{self.limit} compressed bytes")
                    out = self.inflate.decompress(chunk, n)
                    if self.inflate.eof and self.inflate.unused_data:
                        raise http.client.IncompleteRead(b"")
            except zlib.error:
                raise http.client.IncompleteRead(b"") from None     # битое сжатие — как оборванный ответ
            if out:
                return out
        return b""


def _encoding(response) -> str:
    headers = getattr(response, "headers", None)
    return (headers.get("Content-Encoding", "") if headers is not None else "").strip().lower()


def _inflated(response):
    """Отказ сервера тоже приходит сжатым: тело читается распакованным (без сжатия — как есть)."""
    from . import remote

    return _Inflating(response, remote.ERROR_MAX) if _encoding(response) == "gzip" else response


def _read(response) -> bytes:
    from . import remote

    encoding = _encoding(response)
    if encoding == "gzip":
        response = _Inflating(response)
    elif encoding not in ("", "identity"):
        raise SyncError(f"the server answered with the encoding {encoding!r}, which was not asked for",
                        code="bad_answer")
    try:
        return remote.read_bounded(response, BODY_MAX)
    except remote.Unbounded as e:
        if e.what == "broken":                        # обрыв посреди ответа: связи нет, запрос мог дойти
            raise TransportError(str(e), sent=True) from None
        raise SyncError(f"the answer of the server is larger than {BODY_MAX} bytes", code="page_too_large") from None


def transport_for(conn: psycopg.Connection, name: str) -> Transport:
    row = conn.execute("SELECT url, token FROM remote WHERE name = %s", (name,)).fetchone()
    if row is None:
        raise SyncError(f"no connected crystal {name!r}", code="not_found", status=404)
    return UrlTransport(row[0], row[1])


def within(transport: Transport, seconds: float) -> Transport:
    """Транспорт нажатия: каждого ответа ждёт не дольше seconds. Срок обмена рассчитан на большие порции и файлы, а
    здесь ждёт человек."""
    if hasattr(transport, "timeout"):
        transport.timeout = min(transport.timeout, seconds)
    return transport


# --- режимы записи ---

@contextlib.contextmanager
def local_writes(conn: psycopg.Connection, remote: "Remote | None" = None) -> Iterator[None]:
    """Своя запись в подключённый кристалл (новая без сети, исправление неотправленной, публикация): сторож пускает
    только записи, которых сервер ещё не знает. Вся работа внутри — одна транзакция. С remote источники записей
    становятся объектами копии командного кристалла (objects.TEAM_OBJECTS), а не личными объектами. Агент — только
    в кристалл, который ему открыт на запись (rights.require)."""
    from . import objects, rights
    if remote is not None:
        rights.require(conn, [remote.crystal])
    token = objects.TEAM_OBJECTS.set(remote.id) if remote is not None else None
    try:
        with conn.transaction():
            conn.execute("SELECT set_config('amemo.sync', 'local', true)")
            yield
        # an own write waits for the exchange: the task of that connection goes soon (all of them without a remote)
        look(remote.name) if remote is not None else WAKE.set()
    finally:
        if token is not None:
            objects.TEAM_OBJECTS.reset(token)


# an own write into a connected crystal wakes the exchange loop of the service (amemo/service/app.py), so a new
# record goes out within seconds, not at the next 30-second turn (audit exchange-after-own-write)
WAKE = threading.Event()


@contextlib.contextmanager
def applying(conn: psycopg.Connection, crystal) -> Iterator[None]:
    """A batch of the server: the guard (0059) lets through only rows of this connected crystal."""
    with conn.transaction():
        conn.execute("SELECT set_config('amemo.sync', 'apply', true), set_config('amemo.sync_crystal', %s, true)",
                     (str(crystal),))
        yield


# --- подключённый кристалл ---

@dataclass
class Remote:
    id: uuid.UUID
    name: str
    url: str
    crystal: uuid.UUID | None
    base: uuid.UUID | None
    sync: bool
    cursor: int
    cursor_mark: uuid.UUID | None
    state: str | None
    role: str | None


COLUMNS = "id, name, url, crystal, base, sync, cursor, cursor_mark, sync_state, role"


def _remote(row) -> Remote:
    return Remote(*row)


def get(conn: psycopg.Connection, name: str) -> Remote:
    row = conn.execute(f"SELECT {COLUMNS} FROM remote WHERE name = %s", (name,)).fetchone()
    if row is None:
        raise SyncError(f"no connected crystal {name!r}: amemo remote list", code="not_found", status=404)
    return _remote(row)


def by_crystal(conn: psycopg.Connection, crystal) -> Remote | None:
    row = conn.execute(f"SELECT {COLUMNS} FROM remote WHERE crystal = %s", (crystal,)).fetchone()
    return _remote(row) if row else None


def after_update(conn: psycopg.Connection) -> int:
    """Once after an update (literature 10.5): the list of what this amemo can read grew, or was never kept — every
    crystal stopped at format_newer goes back to the background exchange, which brings what it could not read
    before; nothing to press. A server that is still newer stops it again at that exchange. A later core (the schema of
    the server) counts as one more thing it can read. Returns how many."""
    from .ontology import artifact

    can = {*CLIENT_FEATURES, f"core {artifact.core().version}"}
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (FEATURES_KEY,)).fetchone()
    known = set(row[0]) if row and isinstance(row[0], list) else None
    if known is not None and can <= known:
        return 0
    with conn.transaction():
        lifted = conn.execute("UPDATE remote SET sync_state = NULL, sync_error = NULL "
                              "WHERE sync_state = 'format_newer'").rowcount
        conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = "
                     "EXCLUDED.value", (FEATURES_KEY, Jsonb(sorted(can | (known or set())))))
    return lifted


def set_state(conn: psycopg.Connection, remote_id: uuid.UUID, state: str, error: str | None = None) -> None:
    # a disconnected crystal stays detached: a 401 of its server (its token is gone) does not make it «revoked», and no
    # answer does not make it one in brief
    keep = " AND sync_state IS DISTINCT FROM 'detached'" if state in ("revoked", "offline") else ""
    conn.execute(f"UPDATE remote SET sync_state = %s, sync_error = %s WHERE id = %s{keep}",
                 (state, (error or "")[:2000] or None, remote_id))
    if state in ("revoked", "detached"):
        # доступа больше нет: кэш «Нового» (подписи, полученные, пока он был) не показывается и не хранится
        conn.execute("UPDATE remote SET news = NULL, needs = NULL WHERE id = %s", (remote_id,))


def _classify(answer: Answer) -> SyncError:
    try:
        problem = answer.json() or {}
    except SyncError:
        problem = {}
    detail = (problem.get("detail") or problem.get("title") or "") if isinstance(problem, dict) else ""
    code = problem.get("code") if isinstance(problem, dict) else None
    if answer.status == 401:
        # только отказ во входе: отозванный токен, исключённый участник. 403 — отказ роли в одном действии, не отзыв
        return SyncError(f"access was revoked: {detail}", state="revoked", code="revoked", status=401)
    if answer.status == 413:
        return SyncError(f"the server refused the size: {detail}", state="conflict", code="too_large", status=413)
    if answer.status == 409 and code == "cursor_unknown":
        return SyncError(detail or "the change log of the server is not the one this copy follows",
                         state="history_changed", code="history_changed")
    if answer.status >= 500 or answer.status in (408, 429):
        # 408 — сервер не дождался тела на медленной линии: временный сбой, как 429 и 5xx, а не отказ единице
        return SyncError(f"the server answered {answer.status}: {detail}", state="offline", code="unreachable",
                         status=503)
    return SyncError(f"the server answered {answer.status}: {detail}", state="conflict", code=code or "sync_conflict")


def _call(transport: Transport, method: str, path: str, **kw) -> Answer:
    try:
        answer = transport.request(method, path, **kw)
    except TransportError as e:
        raise SyncError(f"no connection: {e}", state="offline", code="unreachable", status=503,
                        sent=getattr(e, "sent", True)) from None
    if answer.status >= 300:
        raise _classify(answer)
    return answer


def server_state(transport: Transport) -> dict:
    """GET /sync/state. Сервер без этого пути (0.1.0a18 и старше: синхронизации ещё нет) отвечает 404 not_found —
    это server_old с понятной причиной, а не «сервер ответил 404» (найдено живой проверкой обновления с 0.1.0a18)."""
    try:
        answer = _call(transport, "GET", "/api/v1/sync/state", params={"features": ",".join(CLIENT_FEATURES)})
    except SyncError as e:
        if e.code in ("not_found", "http_404"):
            raise SyncError("the team server runs an older amemo without synchronisation: ask its administrator to "
                            "update it (docs/team-server.md, Updating)", code="server_old", status=409) from None
        raise
    return _format(answer.json())


def _format(body) -> dict:
    if not isinstance(body, dict):
        raise SyncError("the answer of the server is not an object")
    if body.get("format") != FORMAT:
        raise SyncError(f"the server speaks {str(body.get('format'))[:40]!r}, this amemo speaks {FORMAT}: update amemo",
                        state="format_newer", code="format_newer")
    return body


# --- проверка порции ---

def _uuid(value, what: str) -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except (ValueError, TypeError, AttributeError):
        raise SyncError(f"{what}: not a UUID") from None


def _str(value, what: str, *, null: bool = True, limit: int = STRING_MAX) -> None:
    if value is None and null:
        return
    if not isinstance(value, str) or len(value) > limit:
        raise SyncError(f"{what}: a string up to {limit} characters is required")


def _enum(value, allowed, what: str) -> None:
    if value not in allowed:
        raise SyncError(f"{what}: {str(value)[:40]!r} is not one of {', '.join(map(str, allowed))}")


DIGEST = re.compile(r"sha256:[0-9a-f]{64}")


def _check_batch(batch, remote: Remote) -> list[dict]:
    """Порция целиком до транзакции: формат, база, кристалл, отметка, размер, вид каждого документа. Нарушение —
    SyncError: порция не применяется, отметка стоит (сервер не тот или ответ испорчен)."""
    body = _format(batch)
    if str(body.get("base")) != str(remote.base):
        raise SyncError("the server has another base: it was rebuilt or this is another server — connect again",
                        state="other_server", code="other_server")
    if str(body.get("crystal")) != str(remote.crystal):
        raise SyncError("the batch is for another crystal")
    if body.get("after") != remote.cursor:
        raise SyncError("the batch does not start at the position of this copy")
    if not isinstance(body.get("next"), int) or isinstance(body.get("next"), bool) or body["next"] < remote.cursor:
        raise SyncError("the batch moves the position backwards")
    docs = body.get("documents")
    if not isinstance(docs, list) or len(docs) > DOCS_MAX:
        raise SyncError(f"documents: a list of up to {DOCS_MAX} is required", code="page_too_large")
    if body["next"] != remote.cursor:
        _uuid(body.get("mark"), "mark")
    for d in docs:
        if not isinstance(d, dict) or d.get("type") not in ORDER:
            raise SyncError("a document of an unknown type")
    return docs


def _check_doc(d: dict, remote: Remote, inside: set, objects_: set) -> None:
    """Один документ: перечисления, id, размеры, хэш тела ревизии и все её ссылки — на записи этого кристалла (порции
    или уже известные) и на объекты копии. Нарушение — SyncError: документ откладывается, обмен идёт дальше."""
    def mine(value, what):
        if _uuid(value, what) not in inside:
            raise SyncError(f"{what}: {value} is not a record of the connected crystal")

    t = d["type"]
    if t == "person":
        _uuid(d.get("uid"), "person.uid")
        _str(d.get("name"), "person.name", limit=200)
        _str(d.get("agent"), "person.agent", limit=200)
    elif t == "changeset":
        _uuid(d.get("id"), "changeset.id")
        _str(d.get("agent"), "changeset.agent", null=False, limit=200)
        _enum(d.get("state"), ("approved", "rejected"), "changeset.state")
        if d.get("person") is not None:
            _uuid(d["person"], "changeset.person")
    elif t == "object":
        _uuid(d.get("id"), "object.id")
        _enum(d.get("kind"), ("file", "web", "message"), "object.kind")
        for v in d.get("versions") or []:
            if not isinstance(v, dict) or not isinstance(v.get("n"), int) or v["n"] < 1:
                raise SyncError("object.versions[]: n is required")
            if v.get("digest") is not None and (not isinstance(v["digest"], str) or not DIGEST.fullmatch(v["digest"])):
                raise SyncError("object.versions[].digest: sha256:<64 hex> is required")
            # files_optional (lit-29): how many pages, and whether the server holds the bytes
            if v.get("pages") is not None and (not isinstance(v["pages"], int) or isinstance(v["pages"], bool)
                                               or v["pages"] < 0):
                raise SyncError("object.versions[].pages: a whole number from 0")
            if v.get("stored") is not None and not isinstance(v["stored"], bool):
                raise SyncError("object.versions[].stored: true or false")
    elif t == "folder":
        _str(d.get("path"), "folder.path", null=False, limit=900)
    elif t == "record":
        _uuid(d.get("id"), "record.id")
        if str(d.get("crystal")) != str(remote.crystal):
            raise SyncError(f"the record {d.get('id')} belongs to another crystal")
        _enum(d.get("status"), STATUSES, "record.status")
        _str(d.get("kind"), "record.kind", null=False, limit=200)
        _str(d.get("folder"), "record.folder", limit=900)
        for s in d.get("status_log") or []:
            _uuid(s.get("id"), "status_log.id")
            _enum(s.get("status"), STATUSES, "status_log.status")
        for s in d.get("folder_log") or []:
            _uuid(s.get("id"), "folder_log.id")
    elif t == "revision":
        if "credit" in d:
            try:
                credits.validate(d["credit"])
            except ValueError as exc:
                raise SyncError(str(exc)) from exc
        _uuid(d.get("id"), "revision.id")
        mine(d.get("record"), "revision.record")
        _uuid(d.get("changeset"), "revision.changeset")
        _enum(d.get("review_state"), REVIEW_STATES, "revision.review_state")
        if not isinstance(d.get("n"), int) or isinstance(d.get("n"), bool) or not 1 <= d["n"] <= numbering.N_MAX:
            raise SyncError(f"revision.n: a whole number from 1 to {numbering.N_MAX}")
        payload = d.get("payload")
        if not isinstance(payload, dict) or len(json.dumps(payload, ensure_ascii=False)) > PAYLOAD_MAX:
            raise SyncError(f"revision {d['id']}: the body is missing or larger than {PAYLOAD_MAX}",
                            code="payload_too_large")
        try:
            same = canon.content_hash(payload) == d.get("content_hash")
        except canon.CanonError:
            same = False
        if not same:
            raise SyncError(f"revision {d['id']}: the body does not match its content hash")
        for ref in body_refs(payload):
            prefix, _, rest = ref.partition(":")
            if prefix in ("atm", "ent"):
                mine(rest, "revision body reference")
            elif prefix == "obj" and _uuid(rest, "revision body object") not in objects_:
                raise SyncError(f"revision {d['id']}: the object {rest} is not an object of the cloud crystal")
        for s in d.get("sources") or []:
            if _uuid(s.get("object_id"), "source.object_id") not in objects_:
                raise SyncError(f"revision {d['id']}: the source object {s.get('object_id')} is not an object of "
                                "the cloud crystal")
            if not isinstance(s.get("object_version"), int):
                raise SyncError("source.object_version: a whole number is required")
            if s.get("edition_id") is not None:
                mine(s["edition_id"], "source.edition_id")
    elif t == "link":
        _uuid(d.get("id"), "link.id")
        mine(d.get("src"), "link.src")
        mine(d.get("dst"), "link.dst")
        _str(d.get("rel"), "link.rel", null=False, limit=100)
    elif t == "review":
        _uuid(d.get("id"), "review.id")
        mine(d.get("record"), "review.record")
        _uuid(d.get("revision"), "review.revision")
        _enum(d.get("state"), ITEM_STATES, "review.state")
        _str(d.get("reason"), "review.reason", null=False, limit=40)


def body_refs(payload: dict) -> list[str]:
    """Все ссылки тела ревизии: поля-ссылки схемы (canon.ref_fields — atm:, ent:, obj:) и объекты вложений."""
    out = []
    for path in canon.ref_fields("atom"):
        for _, ref in canon.values_at(payload, path):
            if isinstance(ref, str):
                out.append(ref)
    for a in payload.get("attachments") or []:
        if isinstance(a, dict) and isinstance(a.get("object"), str):
            out.append(a["object"])
    return out


def _order(docs: list[dict]) -> list[dict]:
    rank = {t: i for i, t in enumerate(ORDER)}
    return sorted(docs, key=lambda d: (rank[d["type"]], str(d.get("record") or ""),
                                       d.get("n") if isinstance(d.get("n"), int) else 0))


class _Page:
    """What one statement per kind knows about the rows a page names (the first read brings thousands of new
    records): records of the crystal with these wire ids, ids taken in atom and atom_revision, revisions of the
    crystal, log rows, own records with these ids. Kept up to date with what the page writes; dropped (ok = False)
    when a savepoint rolls back, and then every question goes to the base as before."""

    def __init__(self, conn, crystal, docs):
        recs = {_safe_uuid(d.get("id")) for d in docs if d.get("type") == "record"} - {None}
        revs = {_safe_uuid(d.get("id")) for d in docs if d.get("type") == "revision"} - {None}
        # records a revision of the page names, also those made by an earlier page (a first read brings a record and
        # its revision on different pages)
        named = recs | ({_safe_uuid(d.get("record")) for d in docs if d.get("type") == "revision"} - {None})
        logs = {(t, _safe_uuid(x.get("id"))) for d in docs if d.get("type") == "record"
                for t in ("status_log", "folder_log") for x in (d.get(t) or []) if isinstance(x, dict)}
        logs = {(t, i) for t, i in logs if i is not None}
        self.ok = bool(recs)
        self.new_records: set = set()
        self.new_revs: dict = {}
        self.new_ns: set = set()
        self.absent: set = set()
        self.atom_taken: set = set()
        self.rev_crystal: set = set()
        self.rev_taken: set = set()
        self.logs: dict = {}
        self.scope: set = set()           # existing records whose revisions the page read (see below)
        self.own: dict = {}
        self.waiting: set = set()
        self.local: dict = {}             # wire id → local row of the crystal, for every record the page names
        self.known_seq: dict = {}         # local row → its sync_known seq (None: a row without seq), until written
        self.unknown: set = set()         # local rows with no sync_known row, until written
        self.last: dict = {}              # record → its greatest n here
        self.top: dict = {}               # record → the greatest number of a confirmed revision on the server
        if not self.ok:
            return
        ids = list(recs)
        self.local = dict(conn.execute("SELECT coalesce(origin, id), id FROM atom WHERE crystal = %s "
                                       "AND coalesce(origin, id) = ANY(%s)", (crystal, list(named))).fetchall())
        found = set(self.local)
        self.absent = recs - found
        if self.local:
            # what a record or revision of an existing record asks one by one, asked once: known refs and their
            # positions, the revisions and numbers in use (the same answers, kept up to date as the page writes)
            existing = list(self.local.values())
            known = dict(conn.execute("SELECT ref, seq FROM sync_known WHERE ref = ANY(%s)", (existing,)).fetchall())
            self.known_seq = known
            self.unknown = set(existing) - set(known)
            for atom, wire, local, n, origin_n, confirmed in conn.execute(
                    "SELECT r.atom_id, coalesce(r.origin, r.id), r.id, r.n, coalesce(r.origin_n, r.n), "
                    "EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = r.id AND k.confirmed) "
                    "FROM atom_revision r WHERE r.atom_id = ANY(%s)", (existing,)).fetchall():
                self.new_revs[(atom, wire)] = local
                self.last[atom] = max(self.last.get(atom, 0), n)
                if confirmed:
                    self.confirm(atom, origin_n)
            self.scope = set(existing)
        self.atom_taken = {r[0] for r in conn.execute("SELECT id FROM atom WHERE id = ANY(%s)", (ids,)).fetchall()}
        from .versions.store import PERSONAL_CRYSTAL
        # own records with these wire ids, at home (the rule of _Apply._pair, exchange-r4-6)
        for mine, wire in conn.execute(
                "SELECT a.id, w.w FROM unnest(%s::uuid[]) w(w) JOIN atom a ON a.id = w.w OR a.origin = w.w "
                f"JOIN crystal cr ON cr.id = a.crystal WHERE {PERSONAL_CRYSTAL} ORDER BY a.id", (ids,)).fetchall():
            self.own.setdefault(wire, []).append(mine)
        self.waiting = {r[0] for r in conn.execute(
            "SELECT wire FROM version_pair WHERE crystal = %s AND cloud IS NULL AND wire = ANY(%s)",
            (crystal, ids)).fetchall()}
        if revs:
            self.rev_crystal = {r[0] for r in conn.execute(
                "SELECT coalesce(r.origin, r.id) FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
                "WHERE a.crystal = %s AND coalesce(r.origin, r.id) = ANY(%s)", (crystal, list(revs))).fetchall()}
            self.rev_taken = {r[0] for r in conn.execute("SELECT id FROM atom_revision WHERE id = ANY(%s)",
                                                         (list(revs),)).fetchall()}
        for table in ("status_log", "folder_log"):
            wanted = [i for t, i in logs if t == table]
            if wanted:
                have = dict(conn.execute(f"SELECT id, record_id FROM {table} WHERE id = ANY(%s)",
                                         (wanted,)).fetchall())
                self.logs.update({(table, i): have.get(i) for i in wanted})

    def created(self, wire, local) -> None:
        self.new_records.add(local)
        self.local[wire] = local
        self.absent.discard(wire)
        self.atom_taken.add(local)

    def confirm(self, record, number: int) -> None:
        self.new_ns.add((record, number))
        self.top[record] = max(self.top.get(record, 0), number)

    def drop(self) -> None:
        self.ok = False


class _Apply:
    """Применение документов одной порции в транзакции вызывающего (amemo.sync = 'apply')."""

    def __init__(self, conn, remote: Remote, docs: list[dict]):
        self.conn, self.remote = conn, remote
        self.uids: dict[str, uuid.UUID] = {}          # агент сервера person:… → uid
        for d in docs:
            try:
                if d["type"] == "person" and d.get("agent"):
                    self.uids[d["agent"]] = _uuid(d["uid"], "person.uid")
                elif d["type"] == "changeset" and d.get("agent") and d.get("person"):
                    self.uids.setdefault(d["agent"], _uuid(d["person"], "changeset.person"))
            except SyncError:
                continue                         # испорченный документ отложит его собственная проверка
        self.agents: dict[str, str] = {}
        from .sync_ids import Ids
        self.ids = Ids(conn, remote.id, remote.crystal)     # wire ids of the server ↔ local rows of this crystal
        self._fresh: dict[tuple, uuid.UUID] = {}
        self._agent_cache: dict[tuple, str] = {}
        self.page = _Page(conn, remote.crystal, docs)       # what one statement per page knows (first read)
        for wire, local in self.page.local.items():
            self.ids._records_in[wire] = local
            self.ids._records_out[local] = wire
        self.deferred: dict | None = None    # records to project at the end of the page's one savepoint
        self.seq: int | None = None          # отметка журнала, с которой пришёл применяемый документ
        self.page_next: int | None = None    # отметка, до которой дойдёт копия с этой порцией
        self.touched: set[uuid.UUID] = set()  # local rows whose record or text this page changed (family.settle)
        got = conn.execute("SELECT r.complete, r.member, ARRAY(SELECT w.uid FROM person_was w WHERE w.uid <> r.member) "
                           "FROM remote r WHERE r.id = %s", (remote.id,)).fetchone() or (False, None, [])
        self.complete = bool(got[0])           # false — первое полное чтение (net-11, «без подписи»)
        self.me, self.was = got[1], set(got[2])

    def _now(self, uid: uuid.UUID | None) -> uuid.UUID | None:
        """Id сменили, и сервер называет прежний (person_was): это я, участник этого кристалла."""
        return self.me if uid in self.was else uid

    def agent(self, server_agent: str | None) -> str | None:
        """Локальное имя агента сервера: человек, у которого здесь своё имя (сам участник), — оно; имя, занятое здесь
        другим человеком, — с приставкой uid; иначе — то же имя. Модели — как есть."""
        if server_agent is None:
            return None
        if server_agent in self.agents:
            return self.agents[server_agent]
        if not isinstance(server_agent, str):
            raise SyncError("agent: a name is required")
        local = self._local_agent(server_agent, self.uids.get(server_agent))
        self.agents[server_agent] = local
        return local

    def _local_agent(self, server_agent, uid):
        key = (server_agent, uid)
        if key not in self._agent_cache:
            self._agent_cache[key] = self._name_agent(server_agent, uid)
        return self._agent_cache[key]

    def _name_agent(self, server_agent, uid):
        local = server_agent
        if server_agent.startswith("person:"):
            own = self.conn.execute("SELECT agent FROM person WHERE uid = %s",
                                    (self._now(uid),)).fetchone() if uid else None
            taken = self.conn.execute("SELECT uid FROM person WHERE agent = %s", (server_agent,)).fetchone()
            if own is not None and own[0]:
                local = own[0]
            elif taken is not None and (uid is None or taken[0] != uid):
                # имя занято здесь другим человеком (или человек сервера неизвестен): не выдавать чужое за своё
                local = f"{server_agent}.{uid.hex[:8] if uid else self.remote.name}"
        return self._agent_row(local, server_agent)

    def _agent_row(self, local, server_agent):
        if len(local) > identity.AGENT_MAX:
            raise SyncError(f"agent {server_agent!r}: not a name")
        try:
            with self.conn.transaction():
                self.conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (local,))
        except psycopg.errors.CheckViolation:
            raise SyncError(f"agent {server_agent!r}: not a name") from None
        return local

    def person(self, d: dict) -> None:
        self._agent_cache.clear()
        # only a person without a name, or one this crystal's server named, takes the server's name (privacy-9)
        self.conn.execute("INSERT INTO person (uid, name, named_by) VALUES (%(u)s, %(n)s, CASE WHEN %(n)s::text IS "
                          "NOT NULL THEN %(c)s::uuid END) ON CONFLICT (uid) DO UPDATE SET name = EXCLUDED.name, "
                          "named_by = EXCLUDED.named_by WHERE person.agent IS NULL AND EXCLUDED.name IS NOT NULL "
                          "AND (person.name IS NULL OR person.named_by = EXCLUDED.named_by)",
                          {"u": d["uid"], "n": d.get("name"), "c": self.remote.crystal})
        if "keys" in d:                          # net-6: каждое утверждение проверяется здесь
            from . import person_keys
            person_keys.take_person_keys(self.conn, _uuid(d["uid"], "person.uid"), self.remote.crystal, d["keys"])

    def changeset(self, d: dict) -> None:
        person = self._now(_uuid(d["person"], "changeset.person")) if d.get("person") is not None else None
        if person is not None:
            self.conn.execute("INSERT INTO person (uid) VALUES (%s) ON CONFLICT (uid) DO NOTHING", (person,))
        self.conn.execute(
            "INSERT INTO changeset (id, agent, reason, state, check_report, created_at, person) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING",
            (d["id"], self.agent(d["agent"]), d.get("reason"), d["state"],
             Jsonb(d["check_report"]) if d.get("check_report") is not None else None, d["created_at"], person))

    def object(self, d: dict) -> None:
        wire = _uuid(d["id"], "object.id")
        local = self.ids.object(wire)
        if local is None:
            # a server object whose id is a personal object (or another server's object) here becomes an object of
            # its own with wire = the server's id: the personal object is never changed and never sent
            local, mark = self.ids.new_object(wire)
            self.conn.execute(
                "INSERT INTO object (id, kind, original_name, media_type, format_puid, url, retrieved_at, created_at) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                (local, d["kind"], d.get("original_name"), d.get("media_type"), d.get("format_puid"), d.get("url"),
                 d.get("retrieved_at"), d["created_at"]))
            self.conn.execute("INSERT INTO sync_object (object_id, remote, origin, wire) VALUES (%s, %s, 'pulled', %s) "
                              "ON CONFLICT (object_id, remote) DO NOTHING", (local, self.remote.id, mark))
        else:
            row = self.conn.execute("SELECT o.kind, so.origin FROM object o JOIN sync_object so ON so.object_id = o.id "
                                    "AND so.remote = %s WHERE o.id = %s", (self.remote.id, local)).fetchone()
            if row[1] != "pulled" and any(v["n"] not in {r[0] for r in self.conn.execute(
                    "SELECT n FROM object_version WHERE object_id = %s", (local,))} for v in d.get("versions") or []):
                # объект этого устройства (заведённый для командной записи или опубликованный личный): сервер не
                # добавляет ему версий — личные записи, которые на него ссылаются, не увидят чужую «последнюю версию»
                raise SyncError(f"the object {wire} was made on this device: the server does not add versions to it")
            if row[0] != d["kind"]:
                raise SyncError(f"the object {wire} is of another kind here")
        for v in d.get("versions") or []:
            have = self.conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                                     (local, v["n"])).fetchone()
            if have is None:
                self.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                                  "VALUES (%s, %s, %s, %s, %s, %s)",
                                  (local, d["kind"], v["n"], v.get("digest"), v.get("size"), v["recorded_at"]))
            elif have[0] != v.get("digest"):
                raise SyncError(f"the object {wire} has another file in version {v['n']} here")
            # what the server says of the file (files_optional, lit-29): applied to a version here already too, so a
            # file sent without bytes shows an honest state and is not asked for
            if d["kind"] == "file" and v.get("digest") and ("stored" in v or "pages" in v):
                # taken_at (lit-31): the server held the bytes and holds them no more — the author took the file
                # back. A copy here stays: only the person's own «Убрать» removes it («Автор забрал файл: N»). The
                # old tick goes too: the next edit of a record citing it does not send the file again (read-9
                # files-import-2); only a new tick does
                taken = self.conn.execute(
                    "INSERT INTO cloud_file (remote, digest, pages, stored) VALUES (%s, %s, %s, %s) "
                    "ON CONFLICT (remote, digest) DO UPDATE SET pages = coalesce(EXCLUDED.pages, cloud_file.pages), "
                    "stored = coalesce(EXCLUDED.stored, cloud_file.stored), taken_at = CASE WHEN EXCLUDED.stored IS "
                    "FALSE AND cloud_file.stored IS TRUE THEN now() ELSE cloud_file.taken_at END, send = CASE WHEN "
                    "EXCLUDED.stored IS FALSE AND cloud_file.stored IS TRUE THEN false ELSE cloud_file.send END "
                    "RETURNING stored IS FALSE",
                    (self.remote.id, v["digest"], v.get("pages"), v.get("stored"))).fetchone()
                if taken and taken[0]:
                    from . import view_cache          # the view cache lets a taken file go at the next exchange
                    view_cache.drop(self.conn, v["digest"])

    def folder(self, d: dict) -> None:
        self.conn.execute("INSERT INTO folder (path, created_at, created_by) VALUES (%s, %s, %s) "
                          "ON CONFLICT (path) DO NOTHING", (d["path"], d["created_at"], self.agent(SYNC_AGENT)))

    def _move_back(self, local) -> bool:
        """A row of this crystal with this id that was moved in from a personal crystal (publish) and that the server
        never accepted goes back to that crystal (plan, part 2 (g)): the server already holds a record with this id,
        so the cloud row is inserted beside it. Its text and history stay as they were."""
        page = self.page
        if page.ok and local in page.known_seq:     # the page read sync_known of its records
            return False
        if not (page.ok and local in page.unknown) and \
                self.conn.execute("SELECT 1 FROM sync_known WHERE ref = %s", (local,)).fetchone():
            return False
        source = self.conn.execute(
            "SELECT l.source FROM crystal_log l WHERE l.atom_id = %s AND l.action IN ('move', 'merge') "
            "AND l.crystal = %s AND l.source IS NOT NULL ORDER BY l.at DESC, l.id DESC LIMIT 1",
            (local, self.remote.crystal)).fetchone()
        home = (home_of(self.conn, source[0]),) if source is not None else None
        if home is None or home[0] is None:
            return False
        if self.conn.execute("SELECT 1 FROM sync_outbox WHERE remote = %s AND state = 'sent' AND %s = ANY(records)",
                             (self.remote.id, local)).fetchone():
            # it left without an answer: the server's record may be this very one — wait for the answer (the document
            # is parked and retried after it, see push)
            raise SyncError(f"the record {local} was sent and the server has not answered yet")
        # its own savepoint: a failure rolls the local mode back with it, and the document is parked (exchange-12)
        with self.conn.transaction():
            self.conn.execute("SELECT set_config('amemo.sync', 'local', true)")
            go_home(self.conn, local, home[0], self.remote.crystal, agent=self.agent(SYNC_AGENT),
                    reason="the server already holds a record with this id")
            self.conn.execute("UPDATE sync_outbox SET state = 'rejected', answered_at = now(), reason = %s "
                              "WHERE remote = %s AND state = 'unsent' AND %s = ANY(records)",
                              (Jsonb(_local_report("id_taken", "the server already holds a record with this id: "
                                                   "the record went back to its crystal; send your version instead")),
                               self.remote.id, local))
            self.conn.execute("SELECT set_config('amemo.sync', 'apply', true)")
        self.ids._records_in.clear()
        self.ids._records_out.clear()
        return True

    def _pair(self, wire, cloud, found: str = "id") -> None:
        """A cloud row met an own row with the same wire id: one pair per own record and cloud crystal (found = id).
        A pair whose cloud row was removed (disconnected, purged) gets the new row, also one whose own record has
        another id (an own version, «Вести свою версию»: loss-good-b). Only while the own record is at home, in a
        personal crystal: a record published to another cloud crystal meanwhile is never the own side of a cloud row
        (exchange-r4-6); the next settle joins them when it comes home. A pair waiting for another wire id is not
        filled with this row (exchange-r4-5): its answers belong to another record."""
        from .versions.store import PERSONAL_CRYSTAL
        page = self.page
        if not page.ok or wire in page.waiting:      # the page read which wire ids have a pair waiting here
            self.conn.execute(
                "UPDATE version_pair p SET cloud = %(cloud)s FROM atom a JOIN crystal cr ON cr.id = a.crystal "
                f"WHERE p.crystal = %(c)s AND p.wire = %(w)s AND p.cloud IS NULL AND a.id = p.mine AND "
                f"{PERSONAL_CRYSTAL}", {"cloud": cloud, "c": self.remote.crystal, "w": wire})
        mines = [(x,) for x in page.own.get(wire, []) if x != cloud] if page.ok else self.conn.execute(
                "SELECT a.id FROM atom a JOIN crystal cr ON cr.id = a.crystal WHERE (a.id = %(w)s OR a.origin = %(w)s) "
                f"AND a.id <> %(cloud)s AND {PERSONAL_CRYSTAL} ORDER BY a.id", {"w": wire, "cloud": cloud}).fetchall()
        for (mine,) in mines:
            self.conn.execute(
                "INSERT INTO version_pair (id, mine, crystal, wire, cloud, found) VALUES (%s, %s, %s, %s, %s, %s) "
                "ON CONFLICT (mine, crystal) DO UPDATE SET cloud = EXCLUDED.cloud WHERE version_pair.cloud IS NULL "
                "AND version_pair.wire = EXCLUDED.wire", (uuid7(), mine, self.remote.crystal, wire, cloud, found))

    def record(self, d: dict) -> None:
        wire = _uuid(d["id"], "record.id")
        page = self.page
        local = None if page.ok and wire in page.absent else self.ids.record(wire)
        moved = local is not None and self._move_back(local)
        if moved:
            local = None
            page.drop()                          # an own record moved home: what the page read is not true now
        if local is None:
            local, origin = self.ids.new_record(wire, taken=(wire in page.atom_taken) if page.ok else None)
            # same (net-2): the marks of the records this one is made of, read only when the record first arrives
            from .versions.family import valid_marks
            from .versions.errors import VersionError
            try:
                marks = valid_marks(d.get("same"), "record.same")
            except VersionError as e:
                raise SyncError(str(e)) from None
            self.conn.execute("INSERT INTO atom (id, kind, status, created_at, status_changed_at, folder, crystal, origin, "
                              "same) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                              (local, d["kind"], d["status"], d["created_at"], d["status_changed_at"],
                               d.get("folder"), self.remote.crystal, origin, marks))
            page.created(wire, local)
            self._pair(wire, local, "publish" if moved else "id")
        else:
            # документ, пришедший с журнала раньше уже применённого (отложенный и применённый позже), не возвращает
            # прежние статус и папку. Порядок — по отметке журнала сервера; время сервера с часами устройства не
            # сравнивается (у устройства с часами впереди иначе не дошёл бы ни один статус сервера)
            if page.ok and local in page.known_seq:
                stored = (page.known_seq[local],)
            elif page.ok and local in page.unknown:
                stored = None
            else:
                stored = self.conn.execute("SELECT seq FROM sync_known WHERE ref = %s", (local,)).fetchone()
            # позиция дальше отметки копии — из другого (прежнего) журнала: она ничего не упорядочивает
            if stored is not None and stored[0] is not None and stored[0] > (self.page_next or 0):
                stored = None
            if stored is None or stored[0] is None or self.seq is None or self.seq >= stored[0]:
                self.conn.execute("UPDATE atom SET status = %s, status_changed_at = %s, folder = %s WHERE id = %s "
                                  "AND (status, status_changed_at, folder) IS DISTINCT FROM (%s, %s::timestamptz, %s)",
                                  (d["status"], d["status_changed_at"], d.get("folder"), local, d["status"],
                                   d["status_changed_at"], d.get("folder")))
        for s in d.get("status_log") or []:
            if (log_id := self._log_id("status_log", s, local, "status", s["status"])) is not None:
                self.conn.execute("INSERT INTO status_log (id, target, record_id, status, agent, reason, changed_at) "
                                  "VALUES (%s, 'atom', %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING",
                                  (log_id, local, s["status"], self.agent(s["agent"]), s.get("reason"),
                                   s["changed_at"]))
        for s in d.get("folder_log") or []:
            if (log_id := self._log_id("folder_log", s, local, "folder_to", s.get("folder_to"))) is not None:
                self.conn.execute("INSERT INTO folder_log (id, target, record_id, folder_from, folder_to, agent, "
                                  "changed_at) VALUES (%s, 'atom', %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING",
                                  (log_id, local, s.get("folder_from"), s.get("folder_to"), self.agent(s["agent"]),
                                   s["changed_at"]))
        self.touched.add(local)
        self.known(local, "atom")

    def _log_id(self, table: str, s: dict, local, column: str, value):
        """Id of a status or folder log row of a received record, or None when it is already here. The server's id
        when it is free; a row with that id that belongs to another record (an own record with the same history)
        does not swallow the cloud row: it gets a new id, and is recognised again by (record, value, time)."""
        wire = _uuid(s.get("id"), f"{table}.id")
        page = self.page
        if page.ok and local in page.new_records and (table, wire) in page.logs:
            row = (page.logs[(table, wire)],) if page.logs[(table, wire)] is not None else None
        else:
            row = self.conn.execute(f"SELECT record_id FROM {table} WHERE id = %s", (wire,)).fetchone()
        if row is None:
            if page.ok:
                page.logs[(table, wire)] = local          # the caller writes it now
            return wire
        if row[0] == local:
            return None
        if self.conn.execute(f"SELECT 1 FROM {table} WHERE record_id = %s AND {column} IS NOT DISTINCT FROM %s "
                             "AND changed_at = %s::timestamptz", (local, value, s["changed_at"])).fetchone():
            return None
        key = (table, wire, local)
        self._fresh.setdefault(key, uuid7())
        return self._fresh[key]

    def known(self, ref, kind: str) -> None:
        # позиция из прежнего журнала (дальше отметки этой порции) заменяется, а не берётся наибольшей
        self.page.known_seq.pop(ref, None)         # written now: the page asks the base again
        self.page.unknown.discard(ref)
        self.conn.execute("INSERT INTO sync_known (ref, remote, kind, seq) VALUES (%s, %s, %s, %s) "
                          "ON CONFLICT (ref) DO UPDATE SET confirmed = true, seq = CASE "
                          "WHEN sync_known.seq IS NULL OR sync_known.seq > %s THEN EXCLUDED.seq "
                          "ELSE greatest(sync_known.seq, EXCLUDED.seq) END",
                          (ref, self.remote.id, kind, self.seq, self.page_next if self.page_next is not None else 0))

    def _credit(self, d, local, *, new=False):
        credit = d.get("credit")
        if credit is None:
            # Older servers attest the operation actor, but not who wrote a transferred edit.
            if new and d["n"] > 1:
                credits.save(self.conn, local, {"writer": None})
            return
        writer, person = credit["writer"], credit.get("person")
        if writer and writer.startswith("person:"):
            uid = _uuid(person["uid"], "credit.person.uid") if person else None
            server_writer, writer = writer, self._local_agent(writer, uid)
            if uid is not None and self._elsewhere(d, local, self._now(uid), writer, new=new):
                # текст под моим uid без признаков, что он мой: не в «Моих» — та же форма, что у имени, занятого
                # другим (решается для каждой ревизии, а не раз на имя)
                writer = self._agent_row(f"{server_writer}.{uid.hex[:8]}", server_writer)
            elif uid in self.was:
                person = {**person, "uid": str(self.me)}
        credits.save(self.conn, local, {**credit, "writer": writer, "person": person})

    def _elsewhere(self, d: dict, local, uid, writer, *, new: bool) -> bool:
        """net-11, «Текст под моим uid»: writer — мой местный агент, а ревизия пришла обменом без признаков, что она
        моя. Ревизия, записанная здесь (не new и без прежнего решения), — моя. Решение — строка none, why elsewhere."""
        from . import text_signatures
        own = self.conn.execute("SELECT agent FROM person WHERE uid = %s", (uid,)).fetchone()
        if own is None or own[0] != writer:
            return False
        if not new and not text_signatures.is_elsewhere(self.conn, local):
            return False
        if text_signatures.elsewhere(self.conn, self.remote.crystal, local, uid=uid, changeset=d.get("changeset"),
                                     recorded_at=d.get("recorded_at")):
            text_signatures.mark_elsewhere(self.conn, local, uid)
            return True
        text_signatures.clear_elsewhere(self.conn, local)
        return False

    def _signatures(self, d: dict, local, *, new: bool = False) -> None:
        """net-11: подписи текста из документа ревизии хранятся и проверяются; новая ревизия без подписи — строка
        none («без подписи»), если id человека здесь уже был (решается один раз, при получении)."""
        from . import text_signatures
        if d.get("signatures"):
            text_signatures.take(self.conn, local, d["signatures"])
        if new:
            text_signatures.unsigned(self.conn, self.remote.crystal, local, complete=self.complete)

    def _witnesses(self, d: dict, local) -> None:
        """lit-30a: the witnesses of checks in a revision document, placed by its source rows (witness.take_doc)."""
        if d.get("witnesses"):
            from . import witness
            witness.take_doc(self.conn, local, _uuid(d["id"], "revision.id"), d["witnesses"])

    def revision(self, d: dict) -> None:
        wire = _uuid(d["id"], "revision.id")
        record_id = self.ids.record(d["record"])
        if record_id is None:
            raise SyncError(f"revision {wire}: its record {d['record']} is not here")
        self.touched.add(record_id)
        page = self.page
        # a record made by this page has only the revisions this page wrote, and the revisions of an existing record
        # the page names were read when the page began: what one statement per page read answers the questions below
        # without a statement each (the same answers)
        fast = page.ok and (record_id in page.new_records or record_id in page.scope)
        local = page.new_revs.get((record_id, wire)) if fast else self.ids.revision(record_id, wire)
        if local is None and (wire in page.rev_crystal if fast else self.conn.execute(
                "SELECT 1 FROM atom_revision r JOIN atom a ON a.id = r.atom_id WHERE a.crystal = %s "
                "AND coalesce(r.origin, r.id) = %s", (self.remote.crystal, wire)).fetchone()):
            raise SyncError(f"the revision {wire} differs here: the batch is not applied")
        if local is not None:
            have = self.conn.execute("SELECT coalesce(origin_n, n), payload, content_hash, origin_hash, review_state "
                                     "FROM atom_revision WHERE id = %s", (local,)).fetchone()
            if have[0] != d["n"] or not self.ids.same_body(have[1], have[2], have[3], d["content_hash"]):
                raise SyncError(f"the revision {wire} differs here: the batch is not applied")
            if have[4] == "pending" and d["review_state"] in ("accepted", "declined"):
                self.conn.execute("UPDATE atom_revision SET review_state = %s, reviewed_by = %s, reviewed_at = %s "
                                  "WHERE id = %s", (d["review_state"], self.agent(d["reviewed_by"]),
                                                    d["reviewed_at"], local))
                self.project(record_id)
            self._signatures(d, local)
            self._witnesses(d, local)                   # lit-30a: also to a revision that is already here
            self._credit(d, local)
            self.known(local, "revision")
            page.confirm(record_id, have[0])            # now confirmed: what the page read of its numbers stays true
            return
        # the server's number held by another revision the server confirmed: two histories — not applied
        if ((record_id, d["n"]) in page.new_ns) if fast else self.conn.execute(
                "SELECT 1 FROM atom_revision r JOIN sync_known k ON k.ref = r.id AND k.confirmed "
                "WHERE r.atom_id = %s AND coalesce(r.origin_n, r.n) = %s", (record_id, d["n"])).fetchone():
            raise SyncError(f"the record {d['record']} has another revision {d['n']} here: the batch is not applied")
        n = self._number(record_id, d["n"], fast)
        origin_n = d["n"] if n != d["n"] else None       # the server's number is kept beside another one here
        local, origin = self.ids.fresh("atom_revision", wire,
                                       taken=(wire in page.rev_taken) if fast else None)
        page.new_revs[(record_id, wire)] = local
        page.confirm(record_id, d["n"])                  # coalesce(origin_n, n) of the revision written below
        page.last[record_id] = max(page.last.get(record_id, 0), n)
        page.rev_crystal.add(wire)
        page.rev_taken.add(local)
        body = self.ids.body_in(d["payload"])
        if cards.is_card(body.get("kind"), body) and not (page.ok and record_id in page.new_records):
            body = _with_own_home(self.conn, self.ids, record_id, d, local, body)
        content_hash = d["content_hash"] if body == d["payload"] else canon.content_hash(body)
        parents = d.get("parents")
        parents = [_uuid(p, "revision.parents") for p in parents] if isinstance(parents, list) else None
        # together («Сейчас», «Данные»): a wrong form is dropped, the revision is applied
        together = live.together_ok(d.get("together")) if "together" in d else None
        self.conn.execute(
            "INSERT INTO atom_revision (id, atom_id, n, schema_version, payload, content_hash, changeset_id, "
            "valid_from, valid_to, recorded_at, review_state, reviewed_by, reviewed_at, origin, origin_hash, parents, "
            "origin_n, together) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (local, record_id, n, d["schema_version"], Jsonb(body), content_hash, d["changeset"],
             d.get("valid_from"), d.get("valid_to"), d["recorded_at"], d["review_state"],
             self.agent(d.get("reviewed_by")), d.get("reviewed_at"), origin,
             d["content_hash"] if content_hash != d["content_hash"] else None, parents, origin_n,
             Jsonb(together) if together is not None else None))
        if d.get('ontology') is None:
            self.conn.execute('DELETE FROM revision_ontology WHERE revision=%s', (local,))
        else:
            self.conn.execute('UPDATE revision_ontology SET snapshot=%s WHERE revision=%s', (d['ontology'], local))
        self._signatures(d, local, new=True)
        self._credit(d, local, new=True)
        if d.get("verbatim"):
            self.conn.execute("INSERT INTO revision_verbatim (revision_id, target, strings) VALUES (%s, 'atom', %s)",
                              (local, Jsonb(d["verbatim"])))
        records._project_atom(self.conn, local, body)
        for s in d.get("sources") or []:
            source_id, _ = self.ids.fresh("source", s["id"])
            edition = self.ids.record(s["edition_id"]) if s.get("edition_id") is not None else None
            if s.get("edition_id") is not None and edition is None:
                raise SyncError(f"revision {wire}: the edition {s['edition_id']} is not here")
            obj = self.ids.object(s["object_id"])
            if obj is None:
                raise SyncError(f"revision {wire}: the source object {s['object_id']} is not here")
            self.conn.execute(
                "INSERT INTO source (id, atom_revision_id, position, object_id, object_version, selectors, quote, "
                "edition_id, role, verdict, page, anchor, checked_at) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (source_id, local, s["position"], obj, s["object_version"],
                 Jsonb(s["selectors"]) if s.get("selectors") is not None else None, s.get("quote"),
                 edition, s.get("role"), s.get("verdict"), s.get("page"), s.get("anchor"),
                 s.get("checked_at")))
        # after the sources: a witness is placed by the source rows of its revision (read-7 witness-programs-2)
        self._witnesses(d, local)
        self.project(record_id)
        self.known(local, "revision")

    def _number(self, record_id, number: int, fast: bool) -> int:
        """The number here of a new revision that is `number` on the server: the same one, until a revision the server
        does not have (lost when it was restored from an older backup, …) stands here after its newest one. Then the
        new revision goes after all of them, so its text is seen at once and the lost one stays «есть только у вас»;
        numbers are left free for older revisions of the server that are not here yet (sync_parked). Such an older one
        always goes before the newer ones: it never becomes the main text over them."""
        if fast:
            last, top = self.page.last.get(record_id, 0), self.page.top.get(record_id, 0)
        else:
            last, top = self.conn.execute(
                "SELECT coalesce(max(r.n), 0), coalesce(max(coalesce(r.origin_n, r.n)) FILTER (WHERE k.ref IS NOT "
                "NULL), 0) FROM atom_revision r LEFT JOIN sync_known k ON k.ref = r.id AND k.confirmed "
                "WHERE r.atom_id = %s", (record_id,)).fetchone()
        if top < number:
            return number if last <= top else last + number - top
        at, newer = self.conn.execute(
            "SELECT r.n, coalesce(r.origin_n, r.n) FROM atom_revision r JOIN sync_known k ON k.ref = r.id "
            "AND k.confirmed WHERE r.atom_id = %s AND coalesce(r.origin_n, r.n) > %s ORDER BY r.n LIMIT 1",
            (record_id, number)).fetchone()
        n = at - (newer - number)
        if n < 1 or self.conn.execute("SELECT 1 FROM atom_revision WHERE atom_id = %s AND n = %s",
                                      (record_id, n)).fetchone():
            # 0.1.0a19 left no numbers free for it: the greatest free one before the newer revision
            n = self.conn.execute(
                "SELECT max(r.n) - 1 FROM atom_revision r WHERE r.atom_id = %(a)s AND r.n BETWEEN 2 AND %(at)s "
                "AND NOT EXISTS (SELECT 1 FROM atom_revision p WHERE p.atom_id = r.atom_id AND p.n = r.n - 1)",
                {"a": record_id, "at": at}).fetchone()[0]
        if n is None:
            raise SyncError(f"revision {number} of atm:{record_id} is older than the text here and has no free number "
                            "before it: it stays set aside")
        return n

    def project_all(self, record_ids: list) -> None:
        """project(quick=True) of every record of a page at once: the same rows, read for all of them together
        (records._refresh_many, search.refresh_records); a taken key fails the page as before."""
        from . import search
        records._refresh_many(self.conn, "atom", record_ids)
        search.refresh_records(self.conn, "atom", record_ids)

    def project(self, record_id: uuid.UUID, *, quick: bool = False) -> None:
        """Проекции записи из её текущей ревизии (ключ, вид, редакция, поиск). Ключ, который в кристалле занят
        неотправленной записью, снимается с неё (её тело не меняется; сервер её с этим ключом всё равно не примет);
        занят записью, которую сервер знает, — порция не применяется. Inside
        the one savepoint of a page (deferred is a dict) the record is only noted and projected once at the end of
        the page; quick — without a savepoint of its own: a taken key fails the page, which is then applied document
        by document as before."""
        from . import search
        if self.deferred is not None:
            self.deferred[record_id] = None
            return
        if quick:
            records._refresh(self.conn, "atom", record_id)
            search.refresh_record(self.conn, "atom", record_id)
            return
        for _ in range(2):
            try:
                with self.conn.transaction():
                    records._refresh(self.conn, "atom", record_id)
                break
            except records.RecordError as e:
                key = self.conn.execute("SELECT payload->>'key' FROM atom_current WHERE atom_id = %s",
                                        (record_id,)).fetchone()
                holder = self.conn.execute(
                    "SELECT a.id FROM atom a WHERE a.crystal = %s AND a.key = %s AND a.id <> %s AND NOT EXISTS "
                    "(SELECT 1 FROM sync_known k WHERE k.ref = a.id)",
                    (self.remote.crystal, key[0] if key else None, record_id)).fetchone()
                if holder is None:
                    raise SyncError(f"atm:{record_id}: {e}") from None
                self.conn.execute("UPDATE atom SET key = NULL WHERE id = %s", (holder[0],))
        search.refresh_record(self.conn, "atom", record_id)

    def link(self, d: dict) -> None:
        wire = _uuid(d["id"], "link.id")
        src, dst = self.ids.record(d["src"]), self.ids.record(d["dst"])
        if src is None or dst is None:
            raise SyncError(f"the link {wire}: its records are not here")
        local = self.ids.link(wire)
        if local is None:
            local, origin = self.ids.fresh("link", wire)
            row = {**d, "id": local, "src": src, "dst": dst, "origin": origin}
            try:
                with self.conn.transaction():
                    self._insert_link(row)
            except psycopg.errors.UniqueViolation:
                self._retire_local_duplicate(row)
                self._insert_link(row)
        elif d.get("retired_at") is not None and self.conn.execute(
                "SELECT retired_at IS NULL FROM link WHERE id = %s", (local,)).fetchone()[0]:
            self.conn.execute("UPDATE link SET retired_at = %s, retired_by = %s WHERE id = %s",
                              (d["retired_at"], d["retired_by"], local))
        self.known(local, "link")

    def _insert_link(self, d: dict) -> None:
        self.conn.execute(
            "INSERT INTO link (id, rel, src_atom, dst_atom, note, qualifiers, confidence, changeset_id, agent, "
            "created_at, retired_at, retired_by, origin) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (d["id"], d["rel"], d["src"], d["dst"], Jsonb(d["note"]) if d.get("note") is not None else None,
             Jsonb(d["qualifiers"]) if d.get("qualifiers") is not None else None, d.get("confidence"),
             d["changeset"], self.agent(d["agent"]), d["created_at"], d.get("retired_at"), d.get("retired_by"),
             d.get("origin")))

    def _retire_local_duplicate(self, d: dict) -> None:
        """Та же действующая связь уже есть здесь неотправленной (сделана без сети): она выводится из оборота пакетом
        синхронизации — строка и её пакет остаются, действующей становится связь сервера."""
        row = self.conn.execute(
            "SELECT id FROM link WHERE rel = %s AND retired_at IS NULL AND ((src_atom, dst_atom) = (%s, %s) OR "
            "(src_atom, dst_atom) = (%s, %s)) AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = link.id)",
            (d["rel"], d["src"], d["dst"], d["dst"], d["src"])).fetchone()
        if row is None:
            raise SyncError(f"the link {d['id']} clashes with a link here: the batch is not applied")
        cs = records.new_changeset(self.conn, agent=self.agent(SYNC_AGENT),
                                   reason=f"sync: the same link came from the server as {d['id']}")
        self.conn.execute("UPDATE link SET retired_at = greatest(now(), created_at), retired_by = %s WHERE id = %s",
                          (cs, row[0]))

    def _details(self, record_id, d: dict) -> dict:
        """The details of a server review item with its ids made local, as the record and revision are: references
        (atm:, ent:, obj:) in any string, the base revision by id and by the server's number (review exchange-7)."""
        details = d.get("details") or {}
        if not isinstance(details, dict):
            return details
        out = self.ids.body_in(details)
        base = details.get("base_revision_id")
        if isinstance(base, str) and _safe_uuid(base) is not None:
            local = self.ids.revision(record_id, base)
            if local is not None:
                out["base_revision_id"] = str(local)
        n = details.get("base_revision")
        if isinstance(n, int) and not isinstance(n, bool):
            row = self.conn.execute("SELECT n FROM atom_revision WHERE atom_id = %s AND origin_n = %s",
                                    (record_id, n)).fetchone()
            if row is not None:
                out["base_revision"] = row[0]
        return out

    def review(self, d: dict) -> None:
        wire = _uuid(d["id"], "review.id")
        record_id = self.ids.record(d["record"])
        if record_id is None:
            raise SyncError(f"the review item {wire}: its record is not here")
        local = self.ids.review(wire)
        have = self.conn.execute("SELECT state FROM review_item WHERE id = %s", (local,)).fetchone() \
            if local is not None else None
        if have is None:
            revision = self.ids.revision(record_id, d["revision"])
            if revision is None:
                raise SyncError(f"the review item {wire}: its revision {d['revision']} is not here")
            local, origin = self.ids.fresh("review_item", wire)
            self.conn.execute(
                "INSERT INTO review_item (id, target, record_id, atom_revision_id, reason, state, changeset_id, "
                "details, created_at, created_by, origin) VALUES (%s, 'atom', %s, %s, %s, 'queued', %s, %s, %s, %s, %s)",
                (local, record_id, revision, d["reason"], d.get("changeset"), Jsonb(self._details(record_id, d)),
                 d["created_at"], self.agent(d["created_by"]), origin))
            have = ("queued",)
        if have[0] in ("queued", "claimed") and d["state"] != have[0]:
            claimed = d["state"] == "claimed"
            self.conn.execute(
                "UPDATE review_item SET state = %s, claimed_by = %s, claimed_until = %s, closed_at = %s WHERE id = %s",
                (d["state"], self.agent(d.get("claimed_by")) if claimed else None,
                 d.get("claimed_until") if claimed else None, d.get("closed_at"), local))
        v = d.get("verification")
        if v:
            taken = self.conn.execute("SELECT review_item_id FROM verification WHERE id = %s", (v["id"],)).fetchone()
            if taken is None or (taken[0] != local and not self.conn.execute(
                    "SELECT 1 FROM verification WHERE review_item_id = %s AND method = %s AND created_at = "
                    "%s::timestamptz", (local, v["method"], v["created_at"])).fetchone()):
                self.conn.execute(
                    "INSERT INTO verification (id, review_item_id, method, outcome, confidence, agent, note, "
                    "created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING",
                    (v["id"] if taken is None else uuid7(), local, v["method"], v["outcome"], v.get("confidence"),
                     self.agent(v["agent"]), v.get("note"), v["created_at"]))


APPLY_ERRORS = (SyncError, psycopg.errors.IntegrityError, psycopg.errors.DataError, psycopg.errors.RaiseException,
                psycopg.errors.InvalidTextRepresentation, KeyError, TypeError, ValueError, AttributeError)


PARKED_MAX = 10_000                     # отложенных документов на подключение; сверх — остановка conflict


def _identity(d: dict) -> tuple[str, str]:
    """Тождество документа для отложенных: вид и id (у человека — uid, у папки — путь)."""
    kind = str(d.get("type"))
    key = d.get("uid") if kind == "person" else d.get("path") if kind == "folder" else d.get("id")
    if key is None:
        import hashlib
        key = hashlib.sha256(json.dumps(d, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return kind, str(key)[:200]


def _park(conn, remote: Remote, d: dict, reason: str, seq: int) -> None:
    """Отложить документ: одна строка на документ; пришедший позже (seq не меньше) заменяет прежний."""
    kind, ref = _identity(d)
    conn.execute(
        "INSERT INTO sync_parked (remote, kind, ref, seq, doc, reason) VALUES (%s, %s, %s, %s, %s, %s) "
        "ON CONFLICT (remote, kind, ref) DO UPDATE SET doc = EXCLUDED.doc, reason = EXCLUDED.reason, "
        "seq = EXCLUDED.seq, attempts = sync_parked.attempts + 1 WHERE EXCLUDED.seq >= sync_parked.seq",
        (remote.id, kind, ref, seq, Jsonb(d), reason[:2000]))


def apply_batch(conn: psycopg.Connection, remote: Remote, batch: dict, *, retry_parked: bool = False) -> int:
    """Применить порцию в одной транзакции вместе со сдвигом отметки. Порция целиком не та (формат, база, кристалл,
    отметка) — SyncError, ничего не применено. Документ, который нельзя применить (ссылка вне кристалла, чужой id,
    нарушение ограничений), откладывается в sync_parked — это его надёжное хранение — и обмен идёт дальше.

    Отложенные пробуются снова, только когда порция что-то принесла (пустая порция их не трогает): каждая строка —
    сама по себе, применилась — удаляется, нет — у неё растёт число попыток; таблица не переписывается целиком.
    Отложенных больше PARKED_MAX — порция не применяется, SyncError too_many_parked (состояние conflict): копия
    останавливается видимо, а не теряет документы молча. Отметка копии уже не та (порцию применил соседний обмен) —
    ничего. Вернуть число применённых документов."""
    docs = _check_batch(batch, remote)
    seq = batch["next"]
    with applying(conn, remote.crystal):
        # «Хранить кратко» may have come while this page was on its way: a crystal without a copy takes no page
        row = conn.execute("SELECT cursor FROM remote WHERE id = %s AND sync FOR UPDATE", (remote.id,)).fetchone()
        if row is None or row[0] != batch["after"]:
            return 0
        from .ontology import exchange
        package = batch.get('ontology')
        if docs or not retry_parked:
            # a retry of parked documents (retry_parked, empty batch) brings no package: the server's package was
            # verified by pull (_state) and the parked documents when they arrived (review life-1)
            exchange.receive(conn, remote, package)
        verified = package['artifacts'] if package else {}
        for document in docs:
            if document.get('type') == 'revision' and document.get('ontology') is not None:
                checksum = document['ontology']
                if not isinstance(checksum, str) or checksum not in verified:
                    raise SyncError('unverified revision ontology', code='ontology_changed')
        if docs:
            # отложенный документ, который порция принесла заново, устарел: применяется новый, старый — долой
            fresh = [list(_identity(d)) for d in docs]
            conn.execute("DELETE FROM sync_parked p USING jsonb_to_recordset(%s) AS f(kind text, ref text) "
                         "WHERE p.remote = %s AND p.kind = f.kind AND p.ref = f.ref",
                         (Jsonb([{"kind": k, "ref": r} for k, r in fresh]), remote.id))
        parked = conn.execute("SELECT id, doc, seq FROM sync_parked WHERE remote = %s ORDER BY seq, id",
                              (remote.id,)).fetchall() if docs or retry_parked else []
        rank = {t: i for i, t in enumerate(ORDER)}
        seq_of = {pid: pseq for pid, _, pseq in parked}
        everything = [(doc, pid) for pid, doc, _ in parked if isinstance(doc, dict) and doc.get("type") in ORDER] + \
                     [(d, None) for d in docs]
        everything.sort(key=lambda item: (rank[item[0]["type"]], str(item[0].get("record") or ""),
                                          item[0].get("n") if isinstance(item[0].get("n"), int) else 0))
        # wire ids: documents name rows by the server's ids (amemo/sync_ids.py)
        inside = {r[0] for r in conn.execute(
            "SELECT coalesce(a.origin, a.id) FROM sync_known k JOIN atom a ON a.id = k.ref AND a.crystal = %s "
            "WHERE k.remote = %s AND k.kind = 'atom'", (remote.crystal, remote.id)).fetchall()}
        objects_ = {r[0] for r in conn.execute("SELECT coalesce(wire, object_id) FROM sync_object WHERE remote = %s",
                                               (remote.id,)).fetchall()}
        for d, _ in everything:                     # записи и объекты, которые прошли проверку
            if d["type"] in ("record", "object"):
                try:
                    _check_doc(d, remote, inside, objects_)
                    (inside if d["type"] == "record" else objects_).add(_uuid(d["id"], "id"))
                except SyncError:
                    pass
        work = _Apply(conn, remote, [d for d, _ in everything])
        work.page_next = seq
        applied = 0
        applied = _apply_docs(conn, remote, work, everything, seq, seq_of, inside, objects_)
        count = conn.execute("SELECT count(*) FROM sync_parked WHERE remote = %s", (remote.id,)).fetchone()[0]
        if count > PARKED_MAX:
            raise SyncError(f"{count} documents of the server could not be applied (more than {PARKED_MAX}): the "
                            "exchange stops here — nothing is dropped; update amemo or ask the administrator",
                            code="too_many_parked")
        # пустая порция на той же отметке (повтор отложенного) не стирает отпечаток отметки
        end = batch.get("last")
        end = end if isinstance(end, int) and not isinstance(end, bool) and end >= batch["next"] else None
        # the empty retry of what is parked names no end: the end of the read stays as the last page named it
        # (exchange-r4-7)
        conn.execute("UPDATE remote SET cursor = %s, cursor_mark = coalesce(%s, cursor_mark), synced_at = now(), "
                     "journal_end = coalesce(%s::bigint, CASE WHEN %s THEN journal_end END) WHERE id = %s",
                     (batch["next"], batch.get("mark"), end, bool(retry_parked), remote.id))
        settle(conn, remote)
        if work.touched:
            # one record in several crystals (net-2): the families of the rows this page changed
            from .versions import family
            try:
                with conn.transaction():          # a family fault never rolls back the page and its cursor
                    family.settle_first(conn)
                    family.settle(conn, work.touched)
            except psycopg.Error as e:
                log.warning("families of %d rows not settled: %s", len(work.touched), e)
    remote.cursor = batch["next"]
    remote.cursor_mark = batch.get("mark") or remote.cursor_mark
    return applied


def _apply_docs(conn, remote: Remote, work: "_Apply", everything, seq, seq_of, inside, objects_) -> int:
    """The documents of one page (apply_batch), each in its own savepoint; a document that cannot be applied is
    parked. Return how many were applied.

    A page of new documents (nothing parked among them) is tried first in one savepoint: almost always every
    document applies, and one savepoint is one wait instead of one per document. Any failure rolls the whole try back
    and the page is applied again document by document, as before, so what is parked is the same."""
    if len(everything) > 1 and all(pid is None for _, pid in everything):
        try:
            # pipeline mode only for the page's one savepoint: a statement whose result is not read does not wait
            # for its answer, and any error fails the whole try. The road document by document below runs without
            # it, as before: there the answer of a statement must be read where it is written (records._refresh
            # turns a taken key into RecordError, which _Apply.project answers by freeing an unsent holder)
            with conn.pipeline(), conn.transaction():
                # the projections of a record (key, kind, edition, search) once at the end of the page, not after
                # each of its revisions, and without a savepoint of their own: any failure falls back as below
                work.deferred = {}
                for d, _ in everything:
                    _check_doc(d, remote, inside, objects_)
                    work.seq = seq
                    getattr(work, d["type"])(d)
                deferred, work.deferred = work.deferred, None
                work.project_all(list(deferred))
            return len(everything)
        except APPLY_ERRORS:
            work.deferred = None
            work.agents.clear()
            work._agent_cache.clear()
            work._fresh.clear()
            work.ids.forget()
            work.page.drop()
    applied = 0
    for d, pid in everything:
        try:
            _check_doc(d, remote, inside, objects_)
            work.seq = seq_of[pid] if pid is not None else seq
            with conn.transaction():
                getattr(work, d["type"])(d)
            applied += 1
            if pid is not None:
                conn.execute("DELETE FROM sync_parked WHERE id = %s", (pid,))
        except APPLY_ERRORS as e:
            work.agents.clear()                  # агенты, вставленные в откаченной точке сохранения
            work._agent_cache.clear()
            work.page.drop()                     # what the page knew may name rows of the rolled back savepoint
            work.ids.forget()                    # and the local ids chosen there (exchange-13)
            if d["type"] == "record":
                inside.discard(_safe_uuid(d.get("id")))
            if d["type"] == "object":
                objects_.discard(_safe_uuid(d.get("id")))
            reason = getattr(getattr(e, "diag", None), "message_primary", None) or str(e) or type(e).__name__
            if pid is not None:
                conn.execute("UPDATE sync_parked SET reason = %s, attempts = attempts + 1 WHERE id = %s",
                             (reason[:2000], pid))
            else:
                _park(conn, remote, d, reason, seq)
    return applied


def restart(conn: psycopg.Connection, remote: Remote) -> None:
    """Read the server again from the start (its journal is not the one this copy followed): everything known becomes
    unconfirmed, positions and parked documents of the old journal are forgotten. No row of the copy is removed."""
    with conn.transaction():
        conn.execute("UPDATE sync_known SET confirmed = false, seq = NULL WHERE remote = %s", (remote.id,))
        conn.execute("DELETE FROM sync_parked WHERE remote = %s", (remote.id,))
        conn.execute("DELETE FROM sync_fetch WHERE remote = %s", (remote.id,))
        conn.execute("UPDATE remote SET cursor = 0, cursor_mark = NULL, retry = false, complete = false, "
                     "journal_end = NULL WHERE id = %s", (remote.id,))
        from . import people_net                     # список визиток этого сервера — тоже с начала
        people_net.forget(conn, remote.id)


def retry_parked(conn: psycopg.Connection, remote: Remote) -> int:
    """Apply what is parked once more with an empty batch at the position of the copy; clears remote.retry."""
    applied = apply_batch(conn, remote, {"format": FORMAT, "base": str(remote.base), "crystal": str(remote.crystal),
                                         "after": remote.cursor, "next": remote.cursor, "mark": None, "more": False,
                                         "documents": []}, retry_parked=True)
    conn.execute("UPDATE remote SET retry = false WHERE id = %s", (remote.id,))
    return applied


def _safe_uuid(value):
    try:
        return uuid.UUID(str(value))
    except (ValueError, TypeError, AttributeError):
        return None


# --- обмен ---

PUSH_RECORDS, PUSH_LINKS, PUSH_OBJECTS = 200, 500, 200      # пределы единицы на сервере (sync_docs)
UPLOAD_MAX = 256 << 20                                      # файл push и скачиваемый файл копии
FETCH_PAUSE, FETCH_PAUSE_MAX = 60.0, 24 * 3600.0            # с: пауза после неудачного скачивания файла


def _state(conn, remote: Remote, transport: Transport, *, adopt: bool = False) -> dict:
    """GET /sync/state: формат и база сервера — до любого push и pull; роль обновляется (участника могли перевести
    в читатели)."""
    state = server_state(transport)
    if remote.base is not None and str(state.get("base")) != str(remote.base):
        raise SyncError("the server has another base: it was rebuilt or this is another server — connect again",
                        state="other_server", code="other_server")
    if state.get("role") in ("reader", "member", "admin"):
        conn.execute("UPDATE remote SET role = %s WHERE id = %s AND role IS DISTINCT FROM %s",
                     (state["role"], remote.id, state["role"]))
    if remote.crystal and conn.execute('SELECT 1 FROM crystal WHERE id=%s', (remote.crystal,)).fetchone():
        from .ontology import exchange
        exchange.receive(conn, remote, state.get('ontology'), adopt=adopt)
    if remote.crystal is not None and "kinds" in state:
        # разрешённые и личные виды командного кристалла — в строку копии: устройство без сети отказывает той же
        # причиной, что сервер (team_kinds). Прежний сервер поля не шлёт — у копии остаётся умолчание
        from . import team_kinds
        if conn.execute("SELECT 1 FROM crystal WHERE id = %s", (remote.crystal,)).fetchone() is not None:
            team_kinds.from_state(conn, remote.crystal, state["kinds"])
    if remote.crystal is not None:
        remember_features(conn, remote.crystal, state)
        _follow_about(conn, remote, state, transport)
        from . import team_state
        team_state.remember(conn, remote.crystal, state)
    return state


SEEN: dict[str, frozenset] = {}     # crystal → the features of its server from the last state (memory; «Сейчас»)
LOOK: dict[str, threading.Event] = {}   # connection name → «exchange now» (look of the channel, own write)


def look(name: str) -> None:
    """Wake the exchange task of this connection now (the event look of the channel, «Сейчас», «Вход и проверки»)."""
    LOOK.setdefault(name, threading.Event()).set()


def seen(conn: psycopg.Connection, crystal) -> frozenset:
    """The features of the crystal's server: from memory after an exchange, else as the last exchange stored them."""
    key = str(crystal)
    if key not in SEEN:
        row = conn.execute("SELECT value FROM meta WHERE key = %s", (f"versions_features:{crystal}",)).fetchone()
        SEEN[key] = frozenset(row[0] if row and isinstance(row[0], list) else [])
    return SEEN[key]


def cloud_names(conn: psycopg.Connection) -> dict:
    """The cloud crystals here: id → name (the box of the mark names them)."""
    from .versions import store as vstore
    return vstore.cloud_crystals(conn)


def _follow_about(conn, remote: Remote, state: dict, transport: Transport) -> None:
    """The page of the crystal (net-8): read again only when the hash in the state changed, and only from a server
    that names the feature about; a failure leaves the kept page as it is."""
    want = state.get("about")
    if "about" not in (state.get("features") or []) or not isinstance(want, str):
        return
    row = conn.execute("SELECT about->>'hash' FROM remote WHERE id = %s", (remote.id,)).fetchone()
    if row is not None and row[0] == want:
        return
    try:
        answer = transport.request("GET", "/api/v1/about")
    except TransportError:
        return
    if answer.status != 200:
        return
    page = answer.json()
    if isinstance(page, dict):
        from . import about
        about.store(conn, remote.crystal, page)


def server_has(conn: psycopg.Connection, crystal, feature: str) -> bool:
    """The server of the crystal named the feature in its last GET /sync/state (remember_features)."""
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (f"versions_features:{crystal}",)).fetchone()
    return row is not None and isinstance(row[0], list) and feature in row[0]


def remember_features(conn: psycopg.Connection, crystal, state: dict) -> None:
    """What the server of the crystal can do (the features of its GET /sync/state), for the versions view
    (view.server_ok): written by every exchange and by the send preview, which both read the state here; only when it
    changed, so an exchange without changes writes nothing. A state without a list is an old server: an empty list.
    The same list stays in memory (SEEN) for the channel of who edits."""
    features = sorted({str(f) for f in state.get("features") or []})
    SEEN[str(crystal)] = frozenset(features)
    key = f"versions_features:{crystal}"
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (key,)).fetchone()
    if row is None or row[0] != features:
        conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = "
                     "EXCLUDED.value", (key, Jsonb(features)))


def member_key(crystal) -> str:
    return f"member_agent:{crystal}"


def known_member(conn: psycopg.Connection, crystal) -> str | None:
    """The name of this person on the server of the crystal (person:anna), as program_header asked it."""
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (member_key(crystal),)).fetchone()
    return row[0] if row is not None else None


def ask_member(transport: Transport) -> str | None:
    """The name the server gives this person: a server of any version answers it in GET /session (to a token for
    agents — inside the name of its program). None — the answer names nobody."""
    try:
        answer = transport.request("GET", "/api/v1/session")
        found = answer.json() if answer.status == 200 else None
    except TransportError as e:
        raise SyncError(f"no connection: {e}", state="offline", code="unreachable", status=503,
                        sent=getattr(e, "sent", True)) from None
    except SyncError:
        found = None
    agent = found.get("agent") if isinstance(found, dict) else None
    if isinstance(agent, str) and agent.startswith(identity.MEMBER_MODEL):
        agent = identity.PERSON_PREFIX + agent.removeprefix(identity.MEMBER_MODEL)
    return agent if isinstance(agent, str) and settings.PERSON.fullmatch(agent) else None


# a unit the server refused for the name of its program, with no later unit of the same records
_MISNAMED = ("o.remote = %s AND o.state = 'rejected' AND o.reason -> 'issues' -> 0 ->> 'code' IN "
             "('bad_agent', 'model_taken') AND NOT EXISTS (SELECT 1 FROM sync_outbox n WHERE n.remote = o.remote "
             "AND n.created_at > o.created_at AND n.records && o.records)")


def keep_member(conn: psycopg.Connection, remote: Remote, member: str) -> None:
    """Keep the name of this person on the server. Their programs have names of their own there from now on, so what
    the server refused for the name of a program goes again, once."""
    with conn.transaction():
        if conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO NOTHING",
                        (member_key(remote.crystal), Jsonb(member))).rowcount:
            conn.execute("UPDATE sync_outbox o SET state = 'unsent', reason = NULL, answered_at = NULL "
                         f"WHERE {_MISNAMED}", (remote.id,))


def member_there(conn: psycopg.Connection, remote: Remote, transport: Transport) -> str | None:
    """The name of this person on the server, asked once; no connection is a SyncError (offline)."""
    member = known_member(conn, remote.crystal)
    if member is None and (member := ask_member(transport)) is not None:
        keep_member(conn, remote, member)
    return member


def program_header(conn: psycopg.Connection, remote: Remote, transport: Transport, agent: str) -> dict:
    """X-Amemo-Agent of a request to the server: nothing for the person; for a program, its name with the member at
    its end (identity.on_server), so that one program works for every member of a server of any version. The name of
    the member is asked once; no connection is a SyncError (offline)."""
    if agent.startswith(identity.PERSON_PREFIX):
        return {}
    member = member_there(conn, remote, transport)
    return {"X-Amemo-Agent": identity.on_server(agent, member) if member else agent}


FOLDER_BATCH = 500       # records in one POST /records/move (the server takes up to api.MOVE_LIMIT)


def _send_folders(conn: psycopg.Connection, remote: Remote, transport: Transport) -> None:
    """The folder a person gave to a record of the cloud crystal before the server knew it. The unit of push holds no
    folder, and the next page would put the server's empty one here, so it goes by the road of a known record (POST
    /records/move) before the first page after the acceptance: such a record is known and has no position of the
    journal yet. Only a folder given in this crystal leaves: a record published by 0.1.0a19 may still stand in the
    folder of its personal crystal, and that name is not sent. Without an answer nothing is read and the folder waits
    here; a refusal (a folder that is gone from the server) does not stop the exchange."""
    from .sync_ids import Ids
    rows = conn.execute(
        "SELECT a.id, a.folder, f.agent FROM sync_known k JOIN atom a ON a.id = k.ref AND a.crystal = %(c)s "
        "JOIN LATERAL (SELECT l.agent, l.folder_to, l.changed_at FROM folder_log l WHERE l.record_id = a.id "
        "ORDER BY l.changed_at DESC, l.id DESC LIMIT 1) f ON f.folder_to = a.folder "
        "WHERE k.remote = %(r)s AND k.kind = 'atom' AND k.confirmed AND k.seq IS NULL "
        "AND NOT EXISTS (SELECT 1 FROM crystal_log m WHERE m.atom_id = a.id AND m.crystal = a.crystal "
        "AND m.action = 'move' AND m.at >= f.changed_at) ORDER BY a.id",
        {"c": remote.crystal, "r": remote.id}).fetchall()
    if not rows:
        return
    ids = Ids(conn, remote.id, remote.crystal)
    ids.prime(r[0] for r in rows)
    groups: dict[tuple[str, str], list[str]] = {}
    for atom_id, folder, agent in rows:
        groups.setdefault((folder, agent), []).append(f"atm:{ids.record_wire(atom_id)}")
    for (folder, agent), refs in groups.items():
        headers = program_header(conn, remote, transport, agent)
        for i in range(0, len(refs), FOLDER_BATCH):
            try:
                _call(transport, "POST", "/api/v1/records/move", headers=headers,
                      json_body={"refs": refs[i:i + FOLDER_BATCH], "folder": folder})
            except SyncError as e:
                if e.state != "conflict":
                    raise
                log.warning("%s records keep the folder of the server: %s", len(refs[i:i + FOLDER_BATCH]), e.code)


def pull(conn: psycopg.Connection, name: str, transport: Transport, *, store=None, limit: int = 500,
         state: dict | None = None) -> dict:
    """Получить изменения до конца журнала. Ответ сервера больше предела — та же отметка с вдвое меньшей порцией
    (до одной строки журнала). Сбой — состояние связи и SyncError; копия не тронута. state — ответ GET /sync/state,
    который обмен уже получил (loss-30): без него pull спрашивает сам."""
    remote = get(conn, name)
    if not remote.sync:
        return {"applied": 0, "batches": 0}
    try:
        if state is None:
            _state(conn, remote, transport)
        _send_folders(conn, remote, transport)
        applied = batches = 0
        restarted = False
        if conn.execute("SELECT retry FROM remote WHERE id = %s", (remote.id,)).fetchone()[0]:
            # documents parked by an older version (a record whose id is taken here) apply now as cloud rows beside
            # the own ones: one empty batch at the same position retries them (0059 sets the flag)
            retry_parked(conn, remote)
            remote = get(conn, name)
        while True:
            params = {"after": remote.cursor, "limit": limit, "features": ",".join(CLIENT_FEATURES)}
            if remote.cursor:
                params["mark"] = str(remote.cursor_mark)
            try:
                batch = _call(transport, "GET", "/api/v1/sync/changes", params=params).json()
                docs_ok = isinstance(batch, dict) and isinstance(batch.get("documents"), list) and \
                    len(batch["documents"]) <= DOCS_MAX
                if not docs_ok and isinstance(batch, dict) and isinstance(batch.get("documents"), list):
                    raise SyncError("the page has too many documents", code="page_too_large")
            except SyncError as e:
                if e.code == "page_too_large" and limit > 1:
                    limit = max(1, limit // 2)
                    continue
                if e.code == "history_changed" and not restarted:
                    # the server was restored from its backup (same base, another journal): the connection goes on.
                    # The copy reads it again from the start; what the server still has is confirmed again, what
                    # it lost stays here and is sent only on request («есть только у вас», resend_lost)
                    restart(conn, remote)
                    remote, restarted = get(conn, name), True
                    continue
                raise
            applied += apply_batch(conn, remote, batch)
            batches += 1
            remote = get(conn, name)
            if not remote.sync:                      # turned off meanwhile: the copy is gone and is not read again
                return {"applied": applied, "batches": batches}
            if not batch.get("more"):
                conn.execute("UPDATE remote SET complete = true WHERE id = %s", (remote.id,))
                break
    except SyncError as e:
        set_state(conn, remote.id, e.state, str(e))
        raise
    conn.execute("UPDATE remote SET synced_at = now() WHERE id = %s", (remote.id,))
    settle(conn, remote)
    if applied and remote.crystal is not None:
        # versions of one record (decision 3 of round 3): the pairs the new rows make and the outcome of my sent
        # versions are written by the exchange, never by a reading route
        from .versions import store as versions_store
        with conn.transaction():
            versions_store.settle(conn, crystal=remote.crystal)
    if store is not None:
        fetch_files(conn, remote, transport, store)
    return {"applied": applied, "batches": batches}


# the versions fetch_files asks for (v: object_version, so: its sync_object): a file the server holds no bytes of (sent
# without them, lit-29) is not asked for, it would answer not_sent; the file of a document (cited by a source) is not
# fetched by itself any more (lit-31, literature 10.5): «Открыть» brings it into the view cache. Pictures of notes
# (attachments) come as before
_FETCHED = (
    "NOT EXISTS (SELECT 1 FROM cloud_file cf WHERE cf.remote = so.remote AND cf.digest = v.digest "
    "AND cf.stored IS FALSE) "
    "AND (NOT EXISTS (SELECT 1 FROM source s WHERE s.object_id = v.object_id AND s.object_version = v.n) "
    "OR EXISTS (SELECT 1 FROM atom_revision r WHERE r.payload->'attachments' @> jsonb_build_array("
    "jsonb_build_object('object', 'obj:' || v.object_id::text))))")


def brings(conn: psycopg.Connection, object_id, n: int) -> bool:
    """The exchange will still bring the file of this version of a pulled object: fetch_files asks for it."""
    return conn.execute(
        "SELECT EXISTS (SELECT 1 FROM object_version v JOIN sync_object so ON so.object_id = v.object_id "
        f"AND so.origin = 'pulled' WHERE v.object_id = %s AND v.n = %s AND v.digest IS NOT NULL AND {_FETCHED})",
        (object_id, n)).fetchone()[0]


def fetch_files(conn: psycopg.Connection, remote: Remote, transport: Transport, store) -> int:
    """Содержимое файлов копии, которого ещё нет в хранилище (кроме файлов документов, lit-31: их приносит
    «Открыть» в кэш просмотра; картинки заметок — как раньше): GET /sync/objects/{digest} во временный файл, сверка
    sha256 (ObjectStore.add_version считает хэш заново); файл с другим содержимым не сохраняется. Каждый файл — сам
    по себе: неудача одного (нет на сервере, слишком большой, не тот хэш) не мешает остальным и не меняет состояние
    связи; следующая попытка — после паузы, которая растёт (sync_fetch)."""
    import hashlib
    import tempfile
    from pathlib import Path

    from .ocfl_store import StoreError

    rows = conn.execute(
        "SELECT DISTINCT v.object_id, v.n, v.digest, o.original_name FROM object_version v "
        "JOIN object o ON o.id = v.object_id JOIN sync_object so ON so.object_id = v.object_id AND so.remote = %s "
        "WHERE v.digest IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sync_fetch f WHERE f.remote = %s "
        "AND f.digest = v.digest AND f.next_at > now()) "
        f"AND {_FETCHED} "
        # of the person's own object only versions the server holds: those cited by a revision it confirmed. A
        # private edition, never published, is not asked for: its digest does not leave (review lost-7)
        "AND (so.origin = 'pulled' OR EXISTS (SELECT 1 FROM source s JOIN sync_known k ON k.ref = s.atom_revision_id "
        "AND k.remote = so.remote AND k.confirmed WHERE s.object_id = v.object_id AND s.object_version = v.n)) "
        "ORDER BY v.object_id, v.n", (remote.id, remote.id)).fetchall()
    stored = 0
    if rows:
        from . import objects
        with conn.transaction():
            objects._lock(conn)
            # корень хранилища создаётся, только пока у базы не было своих копий (файлы копии ещё не скачаны — их
            # строки есть, а содержимого нет): пустая папка при потерянных копиях — неподключённый том
            try:
                objects.init_store(conn, store, pulled=False)
            except StoreError as e:
                log.warning("sync: the object store is not ready, files are not fetched: %s", e)
                return 0
    from . import objects
    for object_id, n, digest, name in rows:
        # the bytes are here already: a copy, or the person's own file in place (a published file is not fetched
        # back from the server and kept as a copy). Only files this server may know are here count: its own
        # object, the personal file of the pair and files it delivered (_kin, review privacy-3)
        # a received file has its own copy, as before lit-1: only its own copy or the person's own file in place is
        # a reason not to keep one. A kin's copy is copied under this object, so a snapshot finds it and a purge of
        # the kin does not take the bytes away (review lost-1)
        kin_copy = None
        try:
            found, how = objects._find(conn, store, object_id, n, among=_kin(conn, object_id, digest, remote.id))
        except (StoreError, objects.ObjectError, OSError):
            found, how = None, None
        # an object written here into this crystal keeps no copy (lit-3): a kin's copy (0.1.0a18) is enough
        # a file in place that a cloud drive keeps online («Не скачан») is the person's own file in place too
        if how in ("in_place", "not_downloaded") or (
                how == "copy" and (objects._copy_file(store, object_id, n, digest) is not None
                                   or _local(conn, object_id, remote.id))):
            conn.execute("DELETE FROM sync_fetch WHERE remote = %s AND digest = %s", (remote.id, digest))
            continue
        # _find gives a kin's copy before the documents folder: a version kept earlier under its own path (in
        # «Загрузки») is done, not kept again at every exchange (second reading r2-sync-2)
        if how == "copy" and objects._in_docs(conn, store.docs, digest, None, [object_id]) is not None:
            conn.execute("DELETE FROM sync_fetch WHERE remote = %s AND digest = %s", (remote.id, digest))
            continue
        if how == "copy":
            kin_copy = found
        error = None
        if not DIGEST.fullmatch(digest or ""):
            error = "not a sha256 digest"
        else:
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "file"
                try:
                    if kin_copy is not None:
                        path = kin_copy
                    else:
                        transport.download(f"/api/v1/sync/objects/{digest}", path, UPLOAD_MAX)
                    h = hashlib.sha256()
                    with path.open("rb") as f:
                        for chunk in iter(lambda: f.read(1 << 20), b""):
                            h.update(chunk)
                    if "sha256:" + h.hexdigest() != digest:
                        error = "the file from the server does not match its digest"
                    elif store.head(object_id) in (n - 1, n):
                        from . import copies
                        copies.add(conn, store, object_id, n, path, name or "file", digest, user=SYNC_AGENT,
                                   message=f"amemo sync: obj:{object_id}", origin="fetched")
                        stored += 1
                    else:
                        # the store keeps versions in a row: a version that does not follow the last copy goes to
                        # the uploads folder with its own path, so nothing is lost (lit-1)
                        with conn.transaction():
                            at = objects._lock(conn)
                            kept = objects.to_uploads(conn, store.docs, object_id, path, name or "file", digest, at)
                        if kept is None:
                            error = (f"the store has no copy of version {n - 1} and the documents folder is "
                                     "unavailable")
                        else:
                            stored += 1
                except (SyncError, TransportError, StoreError, OSError) as e:
                    error = str(e) or type(e).__name__
        if error is None:
            conn.execute("DELETE FROM sync_fetch WHERE remote = %s AND digest = %s", (remote.id, digest))
            continue
        log.warning("sync: the file obj:%s v%s is not stored: %s", object_id, n, error)
        if DIGEST.fullmatch(digest or ""):
            conn.execute(
                "INSERT INTO sync_fetch (remote, digest, attempts, next_at, error) VALUES (%s, %s, 1, "
                "now() + make_interval(secs => %s), %s) ON CONFLICT (remote, digest) DO UPDATE SET "
                "attempts = sync_fetch.attempts + 1, error = EXCLUDED.error, next_at = now() + make_interval(secs => "
                "least(%s * power(2, sync_fetch.attempts), %s))",
                (remote.id, digest, FETCH_PAUSE, error[:2000], FETCH_PAUSE, FETCH_PAUSE_MAX))
    return stored


def _files_here(conn, store, remote: Remote, files: list) -> None:
    """Publishing refuses, before anything moves, a cited file whose bytes are not here and that the server does not
    hold yet (review lost-8): the server would refuse the unit after the move. Named by its file name."""
    from . import objects
    from .ocfl_store import StoreError
    for object_id, n, digest in files:
        held = conn.execute(
            "SELECT 1 FROM sync_object so WHERE so.object_id = %(o)s AND so.remote = %(r)s AND so.origin = 'pulled' "
            "UNION ALL SELECT 1 FROM source s JOIN sync_known k ON k.ref = s.atom_revision_id AND k.remote = %(r)s "
            "AND k.confirmed WHERE s.object_id = %(o)s AND s.object_version = %(n)s LIMIT 1",
            {"o": object_id, "r": remote.id, "n": n}).fetchone()
        if held is not None:
            continue
        try:
            objects.locate(conn, store, object_id, n, among=_kin(conn, object_id, digest, remote.id))
        except (objects.ObjectError, OSError, StoreError):
            row = conn.execute("SELECT original_name FROM object WHERE id = %s", (object_id,)).fetchone()
            name = (row[0] if row else None) or f"obj:{object_id}"
            raise SyncError(f"the file {name} (version {n}) is not here: cite the edition that is here, or put "
                            "the file back, and publish again", code="file_missing", status=409) from None


def _local(conn, object_id, remote_id) -> bool:
    """The object was written on this computer into the copy of this remote (sync_object, origin local)."""
    return conn.execute("SELECT 1 FROM sync_object WHERE object_id = %s AND remote = %s AND origin = 'local'",
                        (object_id, remote_id)).fetchone() is not None


def _kin(conn, object_id, digest, remote_id) -> list:
    """Objects whose bytes with this digest this server may know are here: a file this server already delivered
    (sync_object, pulled) and the personal file of the pair (the object whose id is this one's wire id: it went to
    the server from here). Any other file is downloaded as before, so the server learns nothing about what else is
    on this computer (review privacy-3).

    An object written on this computer into this crystal (origin local) also takes the bytes of an object that holds
    the live place of its file (lit-3): the place stays with whoever noted the path first (a personal cite, another
    cloud crystal, an object another server delivered), and its digest was taken from the bytes here."""
    return [r[0] for r in conn.execute(
        "SELECT DISTINCT v.object_id FROM object_version v WHERE v.digest = %(d)s AND v.object_id <> %(o)s AND ("
        "EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = v.object_id AND so.remote = %(r)s "
        "AND so.origin = 'pulled') OR v.object_id = (SELECT wire FROM sync_object WHERE object_id = %(o)s "
        "AND remote = %(r)s) OR (" + _HOLDS_PLACE + "))", {"d": digest, "o": object_id, "r": remote_id}).fetchall()]


# the object is local for this remote, and version v holds a live place of a path (lit-3). A holder another server
# delivered counts too: the path's bytes are here, and a local object never takes a version from a server
_HOLDS_PLACE = (
    "EXISTS (SELECT 1 FROM sync_object me WHERE me.object_id = %(o)s AND me.remote = %(r)s AND me.origin = 'local') "
    "AND EXISTS (SELECT 1 FROM object_place q WHERE q.object_id = v.object_id AND q.n = v.n AND q.kind = 'path' "
    "AND q.gone_at IS NULL)")


def _refs_of(conn, revisions: list) -> dict:
    """atom → записи, на которые ссылаются тела этих ревизий (для порядка единиц)."""
    out: dict = {}
    for atom_id, payload in conn.execute("SELECT atom_id, payload FROM atom_revision WHERE id = ANY(%s)",
                                         (revisions,)).fetchall():
        out[atom_id] = {_safe_uuid(r.split(":", 1)[1]) for r in body_refs(payload) if r.startswith(("atm:", "ent:"))}
    return out


def _withdrawn(a: str) -> str:
    """SQL: the record a was withdrawn before it left (an undo of its unsent batch): the server never had it, it is
    retired, and it was retired after it came into its crystal. Such a record never leaves (review-train-1)."""
    return (f"({a}.status = 'deprecated' AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = {a}.id) "
            f"AND NOT EXISTS (SELECT 1 FROM crystal_log l WHERE l.atom_id = {a}.id AND l.action = 'move' "
            f"AND l.crystal = {a}.crystal AND l.at >= {a}.status_changed_at))")


def _drop_withdrawn(conn: psycopg.Connection, remote: Remote) -> None:
    """Take withdrawn records of the crystal out of the units not yet sent. The caller holds the lock of the remote."""
    _take_out(conn, remote.id, {r[0] for r in conn.execute(
        f"SELECT a.id FROM atom a WHERE a.crystal = %s AND {_withdrawn('a')}", (remote.crystal,)).fetchall()})


def withdraw(conn: psycopg.Connection, moved: list[dict]) -> None:
    """Records moved out of a connected crystal before the server had them (crystals.move answers): out of the units
    not yet sent, or the rest of such a unit would never leave (review-train-1)."""
    out: dict = {}
    for m in moved:
        if m["moved"]:
            out.setdefault(uuid.UUID(m["from"]), set()).add(uuid.UUID(m["ref"].removeprefix("atm:")))
    for crystal, atoms in out.items():
        remote = conn.execute("SELECT id FROM remote WHERE crystal = %s FOR UPDATE", (crystal,)).fetchone()
        if remote is not None:
            _take_out(conn, remote[0], atoms)


def _take_out(conn: psycopg.Connection, remote_id, gone: set) -> None:
    """Records gone, their revisions, links touching them and retired links out of the units of remote_id not yet
    sent; a unit left empty goes."""
    for unit_id, recs, revs, links in conn.execute(
            "SELECT id, records, revisions, links FROM sync_outbox WHERE remote = %s AND state = 'unsent'",
            (remote_id,)).fetchall():
        dead = {r[0] for r in conn.execute(
            "SELECT id FROM link WHERE id = ANY(%s) AND (retired_at IS NOT NULL OR src_atom = ANY(%s) "
            "OR dst_atom = ANY(%s))", (list(links), list(gone), list(gone))).fetchall()} if links else set()
        if not dead and not gone & set(recs):
            continue
        keep = [i for i, r in enumerate(recs) if r not in gone]
        rest = [x for x in links if x not in dead]
        if not keep and not rest:
            conn.execute("DELETE FROM sync_outbox WHERE id = %s AND witnesses = '{}'", (unit_id,))
            continue
        conn.execute("UPDATE sync_outbox SET records = %s, revisions = %s, links = %s, reason = NULL WHERE id = %s",
                     ([recs[i] for i in keep], [revs[i] for i in keep], rest, unit_id))


def queue_units(conn: psycopg.Connection, remote: Remote) -> int:
    """Новые записи (их текущая ревизия) и связи кристалла, которых сервер не знает, — в единицы отправки.

    У записи — одна открытая единица: её новая локальная ревизия того же агента заменяет ревизию в ещё не ушедшей
    единице (unsent). Ревизия другого агента (модель правит запись человека или наоборот) не заменяет её: запись
    уходит из той единицы в новую — от агента этой ревизии, и сервер проверяет её как запись этого агента (модель — не
    от имени человека, со своими правилами статуса и очереди). Запись с основанием «author» — слово человека и
    после программы, что поправила в ней букву: уходит от него (authorship.leaves_as_sql);
    запись или связь, которую сервер знал (sync_known, подтверждено или нет), не уходит никогда: после
    переподключения и восстановления сервера то, чего у него нет, отправляет только resend_lost по просьбе человека;
    единица, ушедшая без ответа (sent), не меняется — сторож не даёт править её записи до ответа; после отказа (rejected)
    новая ревизия встаёт новой единицей. Единицы — по агенту и локальному пакету, не больше пределов сервера, в порядке
    ссылок: единица, на записи которой ссылаются тела или связи другой, уходит раньше. Вернуть число новых единиц."""
    from .sync_ids import held
    with conn.transaction():
        conn.execute("SELECT 1 FROM remote WHERE id = %s FOR UPDATE", (remote.id,))
        _drop_withdrawn(conn, remote)
        units = conn.execute("SELECT id, state, records, revisions, links, agent FROM sync_outbox WHERE remote = %s "
                             "AND state <> 'accepted' ORDER BY created_at, id", (remote.id,)).fetchall()
        taken = set()
        open_of: dict = {}
        for unit_id, state, recs, revs, links, unit_agent in units:
            taken |= set(revs) | set(links)
            for i, atom_id in enumerate(recs):
                if state in ("unsent", "sent"):
                    open_of[atom_id] = (unit_id, state, revs[i], unit_agent)
        # the records first, then the current revisions of these records: joined in one statement, the whole view
        # atom_current was compared with every record that waits
        waiting = [r[0] for r in conn.execute(
            "SELECT a.id FROM atom a WHERE a.crystal = %s AND NOT EXISTS "
            f"(SELECT 1 FROM sync_known k WHERE k.ref = a.id) AND NOT {_withdrawn('a')}",
            (remote.crystal,)).fetchall()]
        revs = conn.execute(
            "SELECT c.atom_id, c.id, c.changeset_id, "
            f"coalesce({authorship.leaves_as_sql('c.atom_id', 'c.n', 'c.payload')}, cs.agent) "
            "FROM atom_current c JOIN changeset cs ON cs.id = c.changeset_id WHERE c.atom_id = ANY(%s) "
            "ORDER BY cs.created_at, c.id", (waiting,)).fetchall() if waiting else []
        items: dict = {}
        for atom_id, rev_id, cs, agent in revs:
            if rev_id in taken:
                continue
            if atom_id in open_of:
                unit_id, state, old_rev, unit_agent = open_of[atom_id]
                if state != "unsent":
                    continue                       # ушла без ответа: ждёт ответа
                if unit_agent == agent:            # ещё не уходила, тот же агент: её ревизия — нынешняя
                    conn.execute("UPDATE sync_outbox SET revisions = array_replace(revisions, %s, %s) WHERE id = %s",
                                 (old_rev, rev_id, unit_id))
                    continue
                # другой агент: запись — из той единицы (пустая удаляется) в новую единицу своего агента
                conn.execute("UPDATE sync_outbox SET records = array_remove(records, %s), "
                             "revisions = array_remove(revisions, %s) WHERE id = %s", (atom_id, old_rev, unit_id))
                conn.execute("DELETE FROM sync_outbox WHERE id = %s AND records = '{}' AND links = '{}' "
                             "AND witnesses = '{}'", (unit_id,))
            items.setdefault((agent, cs), {"records": [], "revisions": [], "links": []})
            items[(agent, cs)]["records"].append(atom_id)
            items[(agent, cs)]["revisions"].append(rev_id)
        fresh = conn.execute(
            "SELECT l.id, l.changeset_id, l.agent, l.dst_atom FROM link l JOIN atom a ON a.id = l.src_atom "
            "WHERE a.crystal = %s AND l.retired_at IS NULL AND NOT EXISTS (SELECT 1 FROM sync_known k "
            f"WHERE k.ref = l.id) AND NOT {_withdrawn('a')} AND NOT EXISTS (SELECT 1 FROM atom d "
            f"WHERE d.id = l.dst_atom AND {_withdrawn('d')}) ORDER BY l.created_at, l.id", (remote.crystal,)).fetchall()
        # the same rule as the preview (sync_ids.held): a link leaves only when the crystal holds its other end — a
        # row of the crystal or a record whose version is there; a link to a personal record never leaves
        there = held(conn, remote.crystal, {r[3] for r in fresh})
        stay = links_home(conn, remote.crystal)          # left at home by a publishing: never by themselves
        for link_id, cs, agent, dst in fresh:
            if link_id not in taken and dst in there and link_id not in stay:
                items.setdefault((agent, cs), {"records": [], "revisions": [], "links": []})["links"].append(link_id)
        new = []
        all_links = [link for u in items.values() for link in u["links"]]
        ends = {r[0]: (r[1], r[2]) for r in conn.execute(
            "SELECT id, src_atom, dst_atom FROM link WHERE id = ANY(%s)", (all_links,)).fetchall()}
        known = {r[0] for r in conn.execute(
            "SELECT ref FROM sync_known WHERE confirmed AND ref = ANY(%s)",
            ([end for pair in ends.values() for end in pair],)).fetchall()}
        # a record of another crystal whose version came from the server: the server has it
        known |= set(held(conn, remote.crystal, [dst for _, dst in ends.values()], outside=True))
        groups = []
        for (agent, cs), u in items.items():
            groups.append(((agent, cs), u, [{"agent": agent, "changeset": cs, "records": u["records"][i:i + PUSH_RECORDS],
                                              "revisions": u["revisions"][i:i + PUSH_RECORDS], "links": []}
                                             for i in range(0, len(u["records"]), PUSH_RECORDS)]))
        # записи всех новых единиц этого вызова и ещё не принятых прежних: связь к такой записи едет со своим
        # началом — единица её конца уходит раньше (_in_reference_order, прежние — по порядку очереди), а если её
        # отклонят, зависящая не уходит (push)
        queued_elsewhere = {atom for _, _, parts in groups for part in parts for atom in part["records"]} | set(open_of)
        for (agent, cs), u, parts in groups:          # пределы сервера: длинный пакет — несколько единиц
            # связь — в ту единицу, где её начало, если и конец там же или уже известен серверу: сервер проверяет её
            # вместе с записью (обязательная связь шаблона — supersedes отклонения, план 2026-12-14-amemo-team-work),
            # а связь с концом в другой единице не отклоняет записи этой. Остальные связи — своими единицами
            home = {atom: n for n, part in enumerate(parts) for atom in part["records"]}
            rest = []
            for link in u["links"]:
                src, dst = ends.get(link, (None, None))
                n = home.get(src)
                if n is not None and (dst in known or dst in queued_elsewhere) and len(parts[n]["links"]) < PUSH_LINKS:
                    parts[n]["links"].append(link)
                else:
                    rest.append(link)
            new.extend(parts)
            for i in range(0, len(rest), PUSH_LINKS):
                new.append({"agent": agent, "changeset": cs, "records": [], "revisions": [],
                            "links": rest[i:i + PUSH_LINKS]})
        new = _in_reference_order(conn, new, remote.crystal)
        used: set = set()
        for u in new:
            # id единицы — id локального пакета, если он ещё не занят (у сервера пакет с тем же id); иначе новый
            unit_id = u["changeset"]
            if unit_id in used or conn.execute("SELECT 1 FROM sync_outbox WHERE id = %s", (unit_id,)).fetchone():
                unit_id = uuid7()
            used.add(unit_id)
            # created_at — свой момент у каждой: push идёт по нему, и порядок зависимостей сохраняется
            conn.execute("INSERT INTO sync_outbox (id, remote, changeset, agent, records, revisions, links, state, "
                         "created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, 'unsent', clock_timestamp())",
                         (unit_id, remote.id, u["changeset"], u["agent"], u["records"], u["revisions"], u["links"]))
    return len(new)


def _as_rows(conn, crystal, ids) -> dict:
    """id → строка кристалла, под которой ссылка на него уходит (ids.body_out): своя карточка — её копия, двойник —
    строка кристалла (held). Чего кристалл не держит, остаётся как есть."""
    from .sync_ids import held

    ids = {i for i in ids if i is not None}
    out = {i: i for i in ids}
    wires = held(conn, crystal, ids, outside=True)
    if wires:
        rows = dict(conn.execute("SELECT coalesce(origin, id), id FROM atom WHERE crystal = %s "
                                 "AND coalesce(origin, id) = ANY(%s)", (crystal, sorted(set(wires.values()), key=str)))
                    .fetchall())
        out.update({a: rows[w] for a, w in wires.items() if w in rows})
    return out


def _in_reference_order(conn, units: list[dict], crystal) -> list[dict]:
    """Единицы так, чтобы единица с записями, на которые ссылаются тела или связи другой, шла раньше неё (иначе
    сервер отверг бы ссылку как ведущую вне кристалла). Цикл — порядок создания. Ссылка на свою карточку — ссылка
    на её копию в кристалле (_as_rows)."""
    home = {atom: i for i, u in enumerate(units) for atom in u["records"]}
    refs = _refs_of(conn, [r for u in units for r in u["revisions"]])
    ends = {}
    links = [link for u in units for link in u["links"]]
    for link_id, src, dst in conn.execute("SELECT id, src_atom, dst_atom FROM link WHERE id = ANY(%s)",
                                          (links,)).fetchall():
        ends[link_id] = {src, dst}
    needs = []
    for i, u in enumerate(units):
        wanted = set()
        for atom in u["records"]:
            wanted |= refs.get(atom, set())
        for link_id in u["links"]:
            wanted |= ends.get(link_id, set())
        wanted = set(_as_rows(conn, crystal, wanted).values())
        needs.append({home[a] for a in wanted if a in home and home[a] != i})
    order, state = [], {}

    def visit(i):
        if state.get(i) == 2:
            return
        if state.get(i) == 1:
            return                                 # цикл: порядок создания
        state[i] = 1
        for j in sorted(needs[i]):
            visit(j)
        state[i] = 2
        order.append(i)

    for i in range(len(units)):
        visit(i)
    return [units[i] for i in order]


def batches_there(conn: psycopg.Connection, remote: Remote, changeset) -> list[uuid.UUID]:
    """The batches of the server that hold what the batch changeset wrote here: one for each accepted unit, under the id
    of the unit (usually the id of the batch); a batch that came from the server has the same id there."""
    return [r[0] for r in conn.execute(
        "SELECT id FROM sync_outbox WHERE remote = %s AND changeset = %s AND state = 'accepted' ORDER BY created_at",
        (remote.id, changeset)).fetchall()] or [changeset]


def resend(conn: psycopg.Connection, name: str, atom_id) -> uuid.UUID:
    """«Отправить снова» отклонённую запись: новая единица с её текущей ревизией и новым id (сервер проверит заново)."""
    remote = get(conn, name)
    row = conn.execute("SELECT c.id, c.changeset_id, "
                       f"coalesce({authorship.leaves_as_sql('c.atom_id', 'c.n', 'c.payload')}, cs.agent) "
                       "FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                       "JOIN changeset cs ON cs.id = c.changeset_id WHERE a.id = %s AND a.crystal = %s AND NOT EXISTS "
                       "(SELECT 1 FROM sync_known k WHERE k.ref = a.id AND k.confirmed)",
                       (atom_id, remote.crystal)).fetchone()
    if row is None:
        raise SyncError(f"atm:{atom_id} is not an unsent record of {name}", code="not_found", status=404)
    if conn.execute("SELECT 1 FROM sync_outbox WHERE remote = %s AND state IN ('unsent', 'sent') AND %s = ANY(records)",
                    (remote.id, uuid.UUID(str(atom_id)))).fetchone():
        raise SyncError(f"atm:{atom_id} is already waiting to be sent", code="already_queued", status=409)
    unit = uuid7()
    conn.execute("INSERT INTO sync_outbox (id, remote, changeset, agent, records, revisions, links, state) "
                 "VALUES (%s, %s, %s, %s, %s, %s, '{}', 'unsent')",
                 (unit, remote.id, row[1], row[2], [uuid.UUID(str(atom_id))], [row[0]]))
    return unit


def _unit_body(conn, remote: Remote, unit: dict, *, signing: dict | None = None
               ) -> tuple[dict, list[tuple[uuid.UUID, int, str]], tuple[str, str] | None]:
    """Тело единицы push, файлы для загрузки и отказ (код, текст), если единицу нельзя отправить. Тело каждой
    записи, связи и файла — то, что строит amemo.outgoing для предпросмотра (wire, link_wire, object_wire): поля
    импорта и происхождения не уходят; личная запись, метка <private> (в тексте, заметке связи, имени файла),
    структурная ссылка на личную запись и запись о человеке, перенесённая из личного кристалла, — отказ, и ничего не
    уходит. Уходят только объекты копии командного кристалла (sync_object) и только версии, на которые ссылаются
    источники и вложения ревизий единицы: другие версии и черновики личного объекта с тем же содержимым — никогда.
    wire_hashes — хэш тела на проводе у ревизий, чьё тело отличается от своего (push пишет его в origin_hash).
    signing — ответ GET /sync/state: сервер с signatures получает у каждой записи подпись текста (net-11), над
    готовым телом на проводе; без подписи (нечем, не та роль) запись уходит как прежде."""
    from . import outgoing
    from .sync_ids import Ids, held
    ids = Ids(conn, remote.id, remote.crystal)
    recs = conn.execute("SELECT r.atom_id, r.id, r.n, r.payload, r.content_hash, r.origin_hash, a.kind, "
                        "EXISTS (SELECT 1 FROM crystal_log l WHERE l.atom_id = r.atom_id AND l.action = 'move' "
                        "AND l.crystal = %s), a.status FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
                        "WHERE r.id = ANY(%s) ORDER BY r.id", (remote.crystal, unit["revisions"])).fetchall()
    # the marks of the records (net-2) go only to a server that named the feature same
    marks = dict(conn.execute("SELECT id, same FROM atom WHERE id = ANY(%s) AND same IS NOT NULL",
                              ([r[0] for r in recs],)).fetchall()) if recs and server_has(conn, remote.crystal,
                                                                                         "same") else {}
    links = conn.execute("SELECT id, rel, src_atom, dst_atom, note, qualifiers, confidence FROM link "
                         "WHERE id = ANY(%s) ORDER BY id", (unit["links"],)).fetchall()
    inside = {r[0] for r in recs}
    ids.prime(inside | {end for link in links for end in link[2:4]})
    out_records, hashes = [], {}
    # witnesses of the author (literature 10.6, lit-30a): only to a server that names files_optional
    witnessing, witnesses = server_has(conn, remote.crystal, "files_optional"), []
    known: dict = {}                             # the roles of the signatures, read once for the whole unit
    if signing is not None and recs:
        from . import text_signatures
        known = text_signatures.unit_roles(conn, signing, [r[1] for r in recs])
    for atom_id, rev_id, n, payload, content_hash, origin_hash, kind, moved, status in recs:
        body, _ = outgoing.wire(payload)
        refused, _ = outgoing.refusals(conn, kind=kind, source=payload, body=body, crystal=remote.crystal,
                                       together=inside, person=moved)
        if refused:
            return {}, [], (refused[0], f"atm:{atom_id}: {outgoing.message(refused[0])} — nothing was sent")
        on_wire = ids.body_out(body)
        if on_wire != payload:
            # the hash belongs to this sending (review exchange-r4-3): a record published to one cloud crystal,
            # brought home and published to another leaves with another body here, and the revision that crystal
            # returns has the hash of this body, not of the first one
            wire_hash = canon.content_hash(on_wire)
            if wire_hash not in (content_hash, origin_hash):
                hashes[rev_id] = wire_hash
        record_out = {"id": str(ids.record_wire(atom_id)), "revision": str(ids.revision_wire(rev_id)), "n": n,
                      "payload": on_wire, **({"same": list(marks[atom_id])} if atom_id in marks else {}),
                      # the person marked the card as right (literature 5.7): the server gives it verified. It takes
                      # the mark only from a person and refuses the whole unit of a program that brings one
                      **({"checked": True} if cards.is_card(kind, payload) and status == "verified"
                         and unit.get("agent", identity.PERSON_PREFIX).startswith(identity.PERSON_PREFIX) else {})}
        if signing is not None:
            from . import person_keys, text_signatures
            signature = text_signatures.sign_revision(
                conn, person_keys.HOME[0], signing, revision=rev_id, record_wire=record_out["id"], base_wire=None,
                wire_body=on_wire, ids=ids, crystal=remote.crystal, known=known)
            if signature is not None:
                record_out["signature"] = signature
        if witnessing:
            from . import person_keys, text_signatures, witness
            witnesses += witness.make(conn, person_keys.HOME[0], signing, revision=rev_id,
                                      record_wire=record_out["id"],
                                      text=text_signatures.text_key(conn, remote.crystal, on_wire, ids))
        out_records.append(record_out)
    out_links = []
    there = held(conn, remote.crystal, {dst for _, _, _, dst, _, _, _ in links} - inside)
    for i, rel, src, dst, note, q, c in links:
        fields = outgoing.link_wire(note, q, c)
        if private.marked_fields(fields):
            return {}, [], ("private_mark", f"the link {i} holds a <private> mark in its note: remove it — nothing "
                                            "was sent")
        if dst not in inside and dst not in there:
            return {}, [], ("personal_reference", f"the link {i} ends at the personal record atm:{dst}, which the "
                                                  "cloud crystal does not hold — nothing was sent")
        out_links.append({"id": str(ids.link_wire(i)), "rel": rel, "src": f"atm:{ids.record_wire(src)}",
                          "dst": f"atm:{ids.record_wire(dst)}", **fields})
    cited: set[tuple[uuid.UUID, int]] = set()
    for object_id, n in conn.execute("SELECT object_id, object_version FROM source WHERE atom_revision_id = ANY(%s)",
                                     (unit["revisions"],)).fetchall():
        cited.add((object_id, n))
    by_source = {o for o, _ in cited}
    for rec in recs:
        for a in rec[3].get("attachments") or []:
            if isinstance(a, dict) and isinstance(a.get("object"), str) and isinstance(a.get("object_version"), int):
                cited.add((_safe_uuid(a["object"].removeprefix("obj:")), a["object_version"]))
    objects_, files = [], []
    owned = {r[0] for r in conn.execute("SELECT object_id FROM sync_object WHERE remote = %s AND object_id = ANY(%s)",
                                        (remote.id, sorted({o for o, _ in cited if o}))).fetchall()}
    # an own file whose id the server already has (a bundle keeps file ids; the copy holds it as another object
    # with that wire id, review exchange-4): it leaves under that id when every cited version has the digest of the
    # version there — the server keeps its own; another digest is refused and names the file
    twins: set[uuid.UUID] = set()
    for object_id in sorted({o for o, _ in cited if o and o not in owned}, key=str):
        cloud = ids.object(object_id)
        if cloud is None or cloud == object_id:
            continue
        for n in sorted(n for oid, n in cited if oid == object_id):
            mine, theirs = (conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                                         (o, n)).fetchone() for o in (object_id, cloud))
            if mine is None or theirs is None or mine[0] != theirs[0]:
                name = (outgoing.object_wire(conn, object_id) or {}).get("name") or "file"
                return {}, [], ("personal_file", f"the cloud crystal already holds the file «{name}» "
                                                 f"(obj:{object_id}) with other content in version {n}: compare the "
                                                 "two files and cite the one in the cloud crystal — nothing was sent")
        twins.add(object_id)
    foreign = sorted({str(o) for o, _ in cited if o not in owned and o not in twins})
    if foreign:
        return {}, [], ("personal_file", f"the records cite files that are not files of the cloud crystal "
                                         f"({', '.join(foreign)}): cite them by path again so that the cloud crystal "
                                         "gets its own copy")
    optional = server_has(conn, remote.crystal, "files_optional")
    for object_id in sorted(owned | twins):
        meta = outgoing.object_wire(conn, object_id)
        if private.marked_fields(meta):
            return {}, [], ("private_mark", f"the file obj:{object_id} holds a <private> mark in its name or address "
                                            "— nothing was sent")
        wanted = sorted(n for oid, n in cited if oid == object_id)
        versions = conn.execute(
            "SELECT v.n, v.digest, v.size, f.pages, c.send FROM object_version v "
            "LEFT JOIN object_facts f ON f.digest = v.digest "
            "LEFT JOIN cloud_file c ON c.remote = %s AND c.digest = v.digest "
            "WHERE v.object_id = %s AND v.n = ANY(%s) ORDER BY v.n", (remote.id, object_id, wanted)).fetchall()
        out_versions = []
        for n, dg, sz, pages, send in versions:
            version = {"n": n, "digest": dg, "size": sz}
            if optional and meta["kind"] == "file" and dg:
                # files_optional (lit-29): the number of pages, and stored false for a file the person chose not to
                # send (cloud_file.send, written by the publication) — its bytes stay here
                # A document (cited by a source, or of a document type) without a choice stays here: the rule «a
                # file only with its tick» holds in the service for every road — a record written straight into the
                # crystal by a program, the command line (read-7 files-lists-0)
                version |= {"pages": pages, "stored": send is True or (send is None and not is_document(
                    meta.get("name"), object_id in by_source))}
            elif send is False and dg:
                return {}, [], ("server_too_old", "the server of this cloud crystal is older and cannot take a record "
                                                  "without its file: ask its administrator to update amemo there — "
                                                  "nothing was sent")
            out_versions.append(version)
            if dg and version.get("stored", True):
                files.append((object_id, n, dg))
        objects_.append({"id": str(ids.object_wire(object_id)), "kind": meta["kind"],
                         "original_name": meta["name"], "media_type": meta["media_type"], "url": meta["url"],
                         "retrieved_at": meta["retrieved_at"], "versions": out_versions})
    # wire ids only (amemo/sync_ids.py): rows of this crystal that got a local id leave with the server's id
    if witnessing and unit.get("witnesses"):
        witnesses += _own_witnesses(conn, remote, ids, unit["witnesses"])
    # never more than the server takes in one unit: the records always go, whatever happens to the witnesses
    # (read-7 witness-programs-4)
    witnesses = witnesses[:limits.WITNESSES_UNIT]
    body = {"id": str(unit["id"]), "records": out_records, "links": out_links, "objects": objects_,
            **({"witnesses": witnesses} if witnesses else {})}
    unit["wire_hashes"] = hashes
    return body, files, None


def _own_witnesses(conn, remote: Remote, ids, revisions) -> list[dict]:
    """A unit with witnesses alone (lit-30a): the own source_witness rows of these revisions, as they leave."""
    from . import outgoing, text_signatures, witness
    me = conn.execute("SELECT member FROM remote WHERE id = %s", (remote.id,)).fetchone()
    if me is None or me[0] is None:
        return []
    out = []
    for rev_id, atom_id, payload in conn.execute("SELECT id, atom_id, payload FROM atom_revision WHERE id = ANY(%s)",
                                                 (list(revisions),)).fetchall():
        body, _ = outgoing.wire(payload)
        text = text_signatures.text_key(conn, remote.crystal, ids.body_out(body), ids)
        out += witness.own(conn, ids.revision_wire(rev_id), me[0], record_wire=str(ids.record_wire(atom_id)),
                           text=text)
    return out


def _held_there(conn, remote: Remote, object_id, n) -> bool:
    """The server holds this version already: the object came from it, or a revision it confirmed cites the version
    (the condition of fetch_files): its bytes need not be sent again."""
    return conn.execute(
        "SELECT 1 FROM sync_object so WHERE so.object_id = %s AND so.remote = %s AND (so.origin = 'pulled' OR EXISTS "
        "(SELECT 1 FROM source s JOIN sync_known k ON k.ref = s.atom_revision_id AND k.remote = so.remote "
        "AND k.confirmed WHERE s.object_id = so.object_id AND s.object_version = %s))",
        (object_id, remote.id, n)).fetchone() is not None


def is_document(name: str | None, cited_by_source: bool) -> bool:
    """A file whose bytes go only with its own tick (lit-31, literature 6.9 and 10.1): cited by a source, or of a
    document type by its name (places.DOCUMENT_TYPES). Other attachments (pictures of notes) go as before."""
    from . import places
    from pathlib import PurePosixPath
    return cited_by_source or PurePosixPath(name or "").suffix.lower() in places.DOCUMENT_TYPES


def _same_file(path, digest: str) -> bool:
    """The file at path has these bytes, read in pieces (a unit may cite many large files, reading copies-send-5)."""
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return "sha256:" + h.hexdigest() == digest


def _not_read(conn, remote: Remote, body: dict, object_id, n: int, changed: bool, left: list) -> tuple[str, str] | None:
    """A file of the unit that cannot be sent now: the server holds it — nothing to send; a server with
    files_optional — the version leaves with stored false (lit-29) and its name goes to left; an older server — the
    reason (code, text) the unit waits with (changed in place: cite it again)."""
    from .sync_ids import Ids
    if _held_there(conn, remote, object_id, n):
        return None
    wire = str(Ids(conn, remote.id, remote.crystal).object_wire(object_id))
    version = next((v for o in body.get("objects") or [] if o["id"] == wire for v in o.get("versions") or []
                    if v["n"] == n), None)
    name = (outgoing_name(conn, object_id)) or "file"
    if version is not None and server_has(conn, remote.crystal, "files_optional"):
        version["stored"] = False
        left.append(name)
        return None
    if changed:
        return "file_changed", f"not sent: the file «{name}» changed after it was cited: cite it again"
    return "file_not_here", (f"not sent: the file «{name}» is not on this computer; the record leaves by itself when "
                             "the file is back")


def _bytes_of(conn, remote: Remote, store, body: dict, files: list) -> tuple[list, tuple[str, str] | None, list]:
    """The files a unit sends [(digest, path, object_id, n)], checked before it is marked sent and read one by one
    only at their own PUT, the local reason (code, text) when it has to wait, and the names of the files chosen to be
    sent that leave without their bytes. Only this object's own bytes, the personal file of the pair or files this
    server delivered: never a private file that happens to have the digest (review paths-3). A file not here or
    changed: _not_read."""
    from . import objects
    from .ocfl_store import StoreError
    if store is None:
        return [], None, []
    out, left = [], []
    for object_id, n, digest in files:
        changed = False
        try:
            path = objects.locate(conn, store, object_id, n, among=_kin(conn, object_id, digest, remote.id))
            if _same_file(path, digest):
                out.append((digest, path, object_id, n))
                continue
            changed = True                             # the file changed after it was cited (paths-2)
        except (StoreError, objects.ObjectError, OSError):  # the file is not here; never a MemoryError
            pass
        waiting = _not_read(conn, remote, body, object_id, n, changed, left)
        if waiting is not None:
            return [], waiting, []
    return out, None, left


def _read_same(path, digest: str) -> bytes | None:
    """The bytes of one file just before its PUT, or None when it cannot be read or changed since the check."""
    import hashlib
    try:
        data = path.read_bytes()
    except OSError:
        return None
    return data if "sha256:" + hashlib.sha256(data).hexdigest() == digest else None


def outgoing_name(conn, object_id) -> str | None:
    from . import outgoing
    return (outgoing.object_wire(conn, object_id) or {}).get("name")


def _keep_wire_hashes(conn, remote: Remote, hashes: dict) -> None:
    """The hash of a body that left differently from the own revision (outgoing.wire, translated ids) — in
    origin_hash (0060): the revision the server returns has this hash, and _Apply.revision then sees the same
    revision, not another one. Each sending writes its own hash over the hash of an earlier sending to another cloud
    crystal (review exchange-r4-3); a hash the server already returned for the revision is never replaced, because
    the revision of the crystal it is in is not sent again."""
    if not hashes:
        return
    with applying(conn, remote.crystal):
        for rev_id, wire_hash in hashes.items():
            conn.execute("UPDATE atom_revision SET origin_hash = %s WHERE id = %s AND origin_hash IS DISTINCT FROM %s "
                         "AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = atom_revision.id AND k.confirmed "
                         "AND k.remote = %s)", (wire_hash, rev_id, wire_hash, remote.id))


def _reject_unit(conn, unit_id, report: dict) -> None:
    conn.execute("UPDATE sync_outbox SET state = 'rejected', reason = %s, answered_at = now() WHERE id = %s",
                 (Jsonb(report), unit_id))


def _local_report(code: str, message: str) -> dict:
    return {"schema": "amem.check/1", "issues": [{"level": 0, "severity": "violation", "code": code, "ref": "",
                                                  "message": message}]}


def push(conn: psycopg.Connection, name: str, transport: Transport, *, store=None, state: dict | None = None,
         again: bool = True) -> dict:
    """Отправить единицы unsent и sent (sent — ответа не было: тот же id) по порядку, по агенту пакета (модель —
    заголовком X-Amemo-Agent, как у POST /submit). Ответ — в одной транзакции: accepted — записи, ревизии и связи
    известны серверу; rejected — причина у единицы. Отказ сервера одной единице (4xx, слишком большое тело или файл,
    нет прав) — её отказ, а не остановка обмена. Единица, которая не ушла (нет связи до отправки), снова unsent, если
    и до этой попытки не уходила. state — ответ GET /sync/state, который обмен уже получил (loss-30): без него push
    спрашивает сам."""
    from .sync_ids import Ids, held
    remote = get(conn, name)
    if not remote.sync or remote.state in STOPPED:
        return {"sent": 0}
    # Stage local edits even if the first request to the server fails. Sending
    # still requires the remote ontology check and the current generation.
    queue_units(conn, remote)
    state = state if state is not None else _state(conn, remote, transport)
    if conn.execute(f"SELECT 1 FROM sync_outbox o WHERE {_MISNAMED} LIMIT 1", (remote.id,)).fetchone():
        program_header(conn, remote, transport, authorship.KEEPER_AGENT)        # learns the name: they go again
    rows = conn.execute("SELECT id, agent, records, revisions, links, state, witnesses FROM sync_outbox "
                        "WHERE remote = %s AND state IN ('unsent', 'sent') ORDER BY created_at, id",
                        (remote.id,)).fetchall()
    sent = accepted = rejected = 0
    met = 0                                     # units answered card_exists that wait again with the pair (lit-32)
    later = 0                                   # those whose card there is not in the copy yet: after the next pull
    # записи отклонённых единиц, которые больше нигде не ждут отправки: единица, что на них ссылается, не уходит
    blocked = {r[0] for r in conn.execute(
        "SELECT DISTINCT r FROM sync_outbox o, unnest(o.records) r WHERE o.remote = %(id)s AND o.state = 'rejected' "
        "AND NOT EXISTS (SELECT 1 FROM sync_outbox n WHERE n.remote = %(id)s AND r = ANY(n.records) "
        "AND n.state IN ('unsent', 'sent', 'accepted')) AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = r "
        "AND k.confirmed)", {"id": remote.id}).fetchall()}
    # one that went home because the server already has it (_Apply._move_back) is there: the unit may leave
    blocked -= set(held(conn, remote.crystal, blocked, outside=True))
    for unit_id, agent, recs, revs, links, before, wits in rows:
        waits = _depends_on(conn, recs, revs, links, remote.crystal) & blocked
        if waits:
            conn.execute("UPDATE sync_outbox SET reason = %s WHERE id = %s", (Jsonb(_local_report(
                "depends_on_rejected", "not sent: it refers to a record the server refused (" +
                ", ".join(f"atm:{r}" for r in sorted(waits, key=str)[:5]) + "); fix that record and send it again")),
                unit_id))
            continue
        known = {r[0] for r in conn.execute("SELECT ref FROM sync_known WHERE ref = ANY(%s) AND confirmed",
                                            (list(recs) + list(revs) + list(links),)).fetchall()}
        if not wits and known >= set(recs) | set(revs) | set(links):
            # сервер уже отдал порцией и записи, и именно эти ревизии и связи: принят, ответ потерялся
            conn.execute("UPDATE sync_outbox SET state = 'accepted', answered_at = now() WHERE id = %s", (unit_id,))
            _retry_after_answer(conn, remote)
            continue
        unit = {"id": unit_id, "agent": agent, "revisions": list(revs), "links": list(links), "witnesses": list(wits)}
        body, files, problem = _unit_body(conn, remote, unit, signing=state)
        if problem is None and wits and not recs and not links and not body.get("witnesses"):
            # witnesses alone that cannot leave (an older server, nothing of mine left): nothing to send
            conn.execute("UPDATE sync_outbox SET state = 'accepted', answered_at = now() WHERE id = %s", (unit_id,))
            continue
        if problem is None and "cards" not in (state.get("features") or []) and any(
                cards.is_card(r["payload"].get("kind"), r["payload"]) for r in body["records"]):
            # a new amemo, an older server (literature 10.5): the card does not leave, and the person reads «Обновите
            # сервер.»
            problem = ("server_too_old", "the server of this cloud crystal is older and cannot take document cards: "
                                         "ask its administrator to update amemo there — nothing was sent")
        if problem is not None:
            _reject_unit(conn, unit_id, _local_report(*problem))
            rejected += 1
            continue
        # the bytes, before the unit is marked sent (lit-29; reading of lit-3): a file not here that the server does
        # not hold yet goes without bytes to a server with files_optional; an older server would refuse the unit, so
        # it stays unsent with a reason that names the file and leaves by itself when the file is back
        uploads, waiting, left = _bytes_of(conn, remote, store, body, files)
        if waiting is not None:
            conn.execute("UPDATE sync_outbox SET reason = %s WHERE id = %s",
                         (Jsonb(_local_report(*waiting)), unit_id))
            blocked |= set(recs)
            continue
        _keep_wire_hashes(conn, remote, unit["wire_hashes"])
        # ушла — только если всё ещё ждёт и её записи всё ещё в кристалле (их могли вынести, пока собиралось тело)
        marked = conn.execute(
            "UPDATE sync_outbox o SET state = 'sent', sent_at = now() WHERE o.id = %s AND o.state IN ('unsent', 'sent') "
            "AND NOT EXISTS (SELECT 1 FROM unnest(o.records) r WHERE NOT EXISTS (SELECT 1 FROM atom a WHERE a.id = r "
            f"AND a.crystal = %s AND NOT {_withdrawn('a')}))", (unit_id, remote.crystal)).rowcount
        if not marked:
            continue
        try:
            headers = program_header(conn, remote, transport, agent)
            waiting = None
            for digest, path, object_id, n in uploads:
                # one file in memory at a time: read just before its own PUT and checked again (copies-send-5)
                data = _read_same(path, digest)
                if data is None:
                    waiting = _not_read(conn, remote, body, object_id, n, True, left)
                    if waiting is not None:
                        break
                    continue
                _call(transport, "PUT", f"/api/v1/sync/objects/{digest}", data=data, headers=headers)
                del data
            if waiting is not None:
                # an older server: the unit waits as it would have before it was marked sent
                conn.execute("UPDATE sync_outbox SET state = CASE WHEN %s = 'unsent' THEN 'unsent' ELSE state END, "
                             "reason = %s WHERE id = %s", (before, Jsonb(_local_report(*waiting)), unit_id))
                blocked |= set(recs)
                continue
            # files chosen to be sent that could not be read: the record leaves without them, and the reason names
            # them and stays after the answer (reading copies-send-4)
            left_report = None
            if left:
                report = _local_report("file_left_here", "sent without the file " + ", ".join(
                    f"«{f}»" for f in dict.fromkeys(left)) + ": it could not be read")
                report["issues"][0]["files"] = list(dict.fromkeys(left))     # record_states names them: file_left
                left_report = Jsonb(report)
            answer = _call(transport, "POST", "/api/v1/sync/push", headers=headers,
                           json_body=push_body(conn, remote, [body], state))
            try:
                parsed = answer.json()
            except SyncError:
                parsed = None
            if not isinstance(parsed, dict):
                # 200, но не JSON сервера (прокси, обрыв, подмена): ответ потерян, а не отказ — единица ждёт и уходит
                # снова с тем же id
                raise SyncError("the answer of the server to push is not its JSON: the answer is treated as lost",
                                state="offline", code="unreachable", status=503, sent=True)
            out = _format(parsed)
        except SyncError as e:
            # назад в unsent — только единица, которая и до этой попытки не уходила: ушедшая раньше (sent) могла уже
            # быть принята сервером (ответ потерян), и её записи нельзя снова править на месте до ответа
            if before == "unsent" and ((e.state == "offline" and e.sent is False) or e.code == "ontology_changed"):
                conn.execute("UPDATE sync_outbox SET state = 'unsent' WHERE id = %s", (unit_id,))
            if e.code == 'ontology_changed':
                raise
            if e.state == "conflict" and 400 <= (e.status or 0) < 500:
                _reject_unit(conn, unit_id, _local_report(e.code or "refused", str(e)))
                rejected += 1
                continue
            set_state(conn, remote.id, e.state, str(e))
            raise
        sent += 1
        for got in out.get("units") or []:
            if str(got.get("id")) != str(unit_id):
                continue
            with conn.transaction():
                if got.get("state") == "accepted":
                    accepted += 1
                    conn.execute("UPDATE sync_outbox SET state = 'accepted', reason = %s, answered_at = now() "
                                 "WHERE id = %s", (left_report, unit_id))
                    # известны серверу — только записи и ревизии, которые ответ называет: повтор старого ответа на тот
                    # же id (replayed) не делает известной ревизию, которой в единице тогда не было. Ревизия единицы,
                    # которой нет в ответе, остаётся неподтверждённой: обмен показывает её потерянной (lost), она
                    # уходит снова по просьбе человека, а не пропадает молча
                    # the answer names the ids on the wire, which are not the local ones for a twin of the copy
                    # (sync_ids): compared by the wire id of each local record and revision
                    named = [g for g in got.get("records") or [] if isinstance(g, dict)]
                    told_recs = {str(g.get("id")) for g in named}
                    told_revs = {str(g.get("revision")) for g in named}
                    ids = Ids(conn, remote.id, remote.crystal)
                    ids.prime(recs)
                    for kind, refs in (("atom", [r for r in recs if str(ids.record_wire(r)) in told_recs]),
                                       ("revision", [r for r in revs if str(ids.revision_wire(r)) in told_revs]),
                                       ("link", links)):
                        for ref in refs:
                            conn.execute("INSERT INTO sync_known (ref, remote, kind) VALUES (%s, %s, %s) "
                                         "ON CONFLICT (ref) DO UPDATE SET confirmed = true", (ref, remote.id, kind))
                    if recs:
                        _signed_here(conn, ids, unit_id, revs, body, got)
                    _retry_after_answer(conn, remote)
                elif (how := _card_exists(conn, remote, unit_id, recs, revs, links, got.get("report"))) == "met":
                    met += 1                   # one work from two computers: not a refusal (lit-32)
                elif how == "waits":
                    # the card there comes with the pull of this exchange; what cites the card written here waits
                    # with it: alone it would be refused for a record the server does not know
                    later += 1
                    blocked |= set(recs)
                elif how == "refused":
                    rejected += 1              # a card written in the cloud crystal itself (export-lists-2)
                else:
                    rejected += 1
                    report = got.get("report") or _local_report("rejected", "refused")
                    _reject_unit(conn, unit_id, report)
                    # the records the report names stay refused; the rest of the unit goes again by itself
                    blocked |= _split_refused(conn, remote, unit_id, body, recs, revs, links, report)
                    _retry_after_answer(conn, remote)
    if met and again:
        # the unit goes once more at once, without its own copy of the card (literature 10.8)
        more = push(conn, name, transport, store=store, state=state, again=False)
        sent, accepted, rejected = sent + more["sent"], accepted + more["accepted"], rejected + more["rejected"]
        later = more.get("later", 0)
    return {"sent": sent, "accepted": accepted, "rejected": rejected, **({"later": later} if later else {})}


def _card_exists(conn, remote: Remote, unit_id, recs, revs, links, report) -> str | None:
    """lit-32 (литература 10.8): сервер ответил card_exists — у работы уже есть карточка в кристалле. Не отказ: своя
    неушедшая копия карточки уходит из кристалла (весь её текст есть в своей карточке), своя карточка встаёт в пару
    с названной, и единица ждёт снова новой единицей (у прежнего id на сервере есть отказ) без копии: ссылки на
    карточку уходят с id облачной (sync_ids.held). Названной карточки здесь ещё нет — единица целиком ждёт получения
    ("waits"). Своей карточки дома нет (карточка написана прямо в кристалл), а названная уже здесь — единица отказана
    с id названной карточки: иначе она ходила бы по кругу (export-lists-2). Вернуть "met", "waits" или "refused",
    когда ответ — card_exists, иначе None."""
    from . import card_sync
    from .sync_ids import Ids
    issues = [i for i in (report or {}).get("issues") or [] if isinstance(i, dict) and i.get("code") == "card_exists"]
    details = issues[0].get("details") if issues else None
    if not isinstance(details, dict) or not details.get("record") or not details.get("card"):
        return None
    copy = conn.execute("SELECT id FROM atom WHERE id = ANY(%s) AND coalesce(origin, id)::text = %s",
                        (list(recs), str(details["record"]))).fetchone()
    pair = conn.execute("SELECT mine FROM version_pair WHERE cloud = %s AND crystal = %s",
                        (copy[0], remote.crystal)).fetchone() if copy else None
    named = Ids(conn, remote.id, remote.crystal).record(details["card"])
    recs, revs = list(recs), list(revs)
    if copy is not None and pair is None and named is not None:
        # the records cite the card written here; only the person can point them to the card already there
        _reject_unit(conn, unit_id, _local_report(
            "card_exists", f"not sent: the cloud crystal already holds a card of this work, atm:{named}; "
                           f"cite that card in place of atm:{copy[0]} and send again"))
        return "refused"
    # the unit leaves the queue before the copy is retired: while it stands there as sent, the guard of the database
    # refuses every write of its records. The new unit keeps its place in the queue: it goes before the records that
    # cite its card, so the next push pairs the card (or blocks them again) before their bodies are built (read-10
    # exchange-cards-0)
    row = conn.execute("DELETE FROM sync_outbox WHERE id = %s RETURNING changeset, agent, witnesses, created_at",
                       (unit_id,)).fetchone()
    if copy is not None and pair is not None and named is not None:
        with local_writes(conn):
            conn.execute("DELETE FROM version_pair WHERE mine = %s AND crystal = %s", (pair[0], remote.crystal))
            records._ensure_agent(conn, SYNC_AGENT)
            records._lock(conn, "atom", copy[0])
            records.set_status_locked(conn, "atom", copy[0], "deprecated", agent=SYNC_AGENT,
                                      reason="the cloud crystal already holds a card of this work",
                                      at=datetime.now(timezone.utc))
            card_sync.meet(conn, remote.crystal, pair[0], cloud=named)
        gone = {r[0] for r in conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s", (copy[0],)).fetchall()}
        recs = [r for r in recs if r != copy[0]]
        revs = [r for r in revs if r not in gone]
        waits = None
    else:
        waits = _local_report("card_exists", "not sent yet: the cloud crystal already holds a card of this work; "
                                             "it comes with the exchange")
    if recs or links or row[2]:
        conn.execute("INSERT INTO sync_outbox (id, remote, changeset, agent, records, revisions, links, witnesses, "
                     "state, reason, created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'unsent', %s, %s)",
                     (uuid7(), remote.id, row[0], row[1], recs, revs, list(links), row[2],
                      Jsonb(waits) if waits else None, row[3]))
    return "waits" if waits else "met"


def _signed_here(conn, ids, unit_id, revs, body: dict, got: dict) -> None:
    """net-11: единица принята — пакет сервера ушёл отсюда (written_here sent, его id и есть id единицы); подписи,
    которые сервер сохранил (kept), хранятся и у своей ревизии: потерянная правка уйдёт с той же ролью."""
    from . import text_signatures
    text_signatures.written(conn, unit_id, "sent")
    text_signatures.reclaim(conn)                          # запоздавшая строка sent возвращает текст в «Мои»
    kept = got.get("signatures") if isinstance(got.get("signatures"), dict) else {}
    by_wire = {str(ids.revision_wire(r)): r for r in revs}
    for record in body.get("records") or []:
        local = by_wire.get(str(record.get("revision")))
        if local is not None and record.get("signature") and kept.get(str(record.get("revision"))) == "kept":
            text_signatures.take(conn, local, [record["signature"]])


def _split_refused(conn, remote: Remote, unit_id, body: dict, recs, revs, links, report) -> set:
    """A refused unit whose report puts every violation on records of it (@s<i>, items[<i>]: the i-th record the unit
    sent) keeps only those records, their revisions and the links that touch them; the other records, revisions and
    links go into a new unsent unit (loss-26). A violation of the unit as a whole, of a link or of every record
    refuses it all, as before. Return the records that stay refused."""
    issues = [i for i in (report or {}).get("issues") or [] if isinstance(i, dict) and i.get("severity") == "violation"]
    sent = body.get("records") or []
    at: set[int] = set()
    for issue in issues:
        m = _AT_RECORD.match(str(issue.get("where") or ""))
        if m is None or int(m.group(1) or m.group(2)) >= len(sent):
            return set(recs)
        at.add(int(m.group(1) or m.group(2)))
    wires = [str(sent[i].get("id")) for i in at]
    faulty = {r[0] for r in conn.execute("SELECT id FROM atom WHERE id = ANY(%s) AND coalesce(origin, id)::text = "
                                         "ANY(%s)", (list(recs), wires)).fetchall()}
    if not at or not faulty or faulty >= set(recs):
        return set(recs)
    of = dict(conn.execute("SELECT id, atom_id FROM atom_revision WHERE id = ANY(%s)", (list(revs),)).fetchall())
    ends = {i: {s, d} for i, s, d in conn.execute("SELECT id, src_atom, dst_atom FROM link WHERE id = ANY(%s)",
                                                  (list(links),)).fetchall()}
    keep_revs = [r for r in revs if of.get(r) in faulty]
    keep_links = [x for x in links if ends.get(x, set()) & faulty]
    rest = ([r for r in recs if r not in faulty], [r for r in revs if r not in keep_revs],
            [x for x in links if x not in keep_links])
    row = conn.execute("UPDATE sync_outbox SET records = %s, revisions = %s, links = %s WHERE id = %s "
                       "RETURNING changeset, agent", (sorted(faulty, key=str), keep_revs, keep_links, unit_id)).fetchone()
    conn.execute("INSERT INTO sync_outbox (id, remote, changeset, agent, records, revisions, links, state, created_at) "
                 "VALUES (%s, %s, %s, %s, %s, %s, %s, 'unsent', clock_timestamp())",
                 (uuid7(), remote.id, row[0], row[1], *rest))
    return faulty


def _retry_after_answer(conn, remote: Remote) -> None:
    """A document parked while a unit waited for its answer (_Apply._move_back) applies after the answer, accepted
    or rejected: the next pull retries what is parked (review exchange-2, privacy-7, life-14)."""
    conn.execute("UPDATE remote SET retry = true WHERE id = %s AND EXISTS (SELECT 1 FROM sync_parked "
                 "WHERE remote = %s)", (remote.id, remote.id))


BUSY: set[str] = set()                # имена подключений, у которых сейчас идёт обмен (для интерфейса: «обмен идёт»)


def _depends_on(conn, recs, revs, links, crystal) -> set:
    """Записи вне единицы, на которые она ссылается: концы её связей и ссылки тел её ревизий; своя карточка — её
    копия в кристалле (_as_rows)."""
    own = set(recs)
    out = set()
    for src, dst in conn.execute("SELECT src_atom, dst_atom FROM link WHERE id = ANY(%s)", (list(links),)).fetchall():
        out |= {src, dst}
    for refs in _refs_of(conn, list(revs)).values():
        out |= set(refs)
    return set(_as_rows(conn, crystal, out).values()) - own


def exchange(conn: psycopg.Connection, name: str, transport: Transport | None = None, *, store=None) -> dict:
    """Обмен с отметкой «идёт» (BUSY) на время обмена: список кристаллов показывает его как обмен, а не как связь.
    Права агентов его не ограничивают, кто бы его ни начал (rights.exchanging)."""
    from . import rights
    BUSY.add(name)
    try:
        with rights.exchanging(conn):
            return _exchange(conn, name, transport, store=store)
    finally:
        BUSY.discard(name)


def _exchange(conn: psycopg.Connection, name: str, transport: Transport | None = None, *, store=None) -> dict:
    """Обмен: формат и база сервера; отправить своё; получить чужое (и своё принятое — с данными сервера). Сбой
    отправки не мешает получению: копия догоняет сервер, а состояние связи и ошибка отправки остаются видны."""
    transport = transport or transport_for(conn, name)
    remote = get(conn, name)
    if remote.sync and remote.base is None:                # подключён, но копия ещё не заведена (remote.add)
        enable(conn, name, transport, store=store)
    try:
        # one GET /sync/state for the whole exchange: push and pull take this answer (loss-30)
        state = _state(conn, remote, transport)
    except SyncError as e:
        set_state(conn, remote.id, e.state, str(e))
        raise
    _send_name(conn, remote, transport, state)
    # ключи (net-6): до отправки текстов — у читателя тоже; сервер без отметки keys не получает ни одного поля
    from . import person_keys
    person_keys.retry_closing(conn, remote, transport)
    person_keys.send(conn, remote, transport, state)
    # визитки (net-12): после ключей — сервер знает id, своя визитка ложится; без отметки people запросов нет
    from . import people_net
    people_net.exchange(conn, remote, transport, state)
    failed = None
    if remote.cursor == 0 or conn.execute("SELECT 1 FROM sync_known WHERE remote = %s AND NOT confirmed LIMIT 1",
                                          (remote.id,)).fetchone():
        # a new or renewed connection (reconnect, restore, a server at a new address) first reads the server
        # completely: what it still has is confirmed, own twins become cloud rows beside the own ones, and only
        # then anything is queued (plan decision 4)
        pull(conn, name, transport, store=store, state=state)
    try:
        pushed = push(conn, name, transport, store=store, state=state)
    except SyncError as e:
        pushed, failed = {"sent": 0}, e
        # остановиться — только если обмен ждёт человека или связи нет совсем (запрос не ушёл); ответ 5xx, тайм-аут
        # после отправки — сервер жив: получение идёт, ошибка отправки остаётся видна
        if e.state in STOPPED or (e.state == "offline" and e.sent is False):
            raise
    pulled = pull(conn, name, transport, store=store, state=state)
    if pushed.pop("later", 0) and failed is None:
        # the card the server named came with this pull: the records waiting for it leave now, not an exchange later
        try:
            more = push(conn, name, transport, store=store, state=state)
            more.pop("later", None)
            pushed = {**pushed, **{k: pushed.get(k, 0) + v for k, v in more.items()}}
        except SyncError as e:
            failed = e
    refresh_news(conn, get(conn, name), transport)
    refresh_needs(conn, get(conn, name), transport)
    if failed is not None:
        set_state(conn, remote.id, failed.state, str(failed))
        raise failed
    return {"name": name, **pushed, **pulled, "state": get(conn, name).state}


def _send_name(conn: psycopg.Connection, remote: Remote, transport: Transport, state: dict) -> None:
    """Имя на сервере («Доступ», «Имя»), только у сервера с отметкой name. Ждёт отправки (смена с everywhere, имя из
    окна при входе) — PUT /api/v1/team/me; сервер сменил его сам (второй компьютер того же человека), а здесь имя с
    прошлого раза не меняли — новое имя берётся в Профиль и дальше не шлётся. Сбой обмен не останавливает: имя уйдёт
    следующим."""
    if "name" not in (state.get("features") or []):
        return
    row = conn.execute("SELECT p.uid, p.name FROM remote r JOIN person p ON p.uid = r.member "
                       "WHERE r.id = %s AND p.agent IS NOT NULL", (remote.id,)).fetchone()
    if row is None:                           # только владелец этого компьютера: чужой uid сервер не переименует
        return
    theirs = _fair_name(state.get("name"))
    uid, mine = row
    held = identity.name_sent(conn)
    rid = str(remote.id)
    last = held["servers"].get(rid)
    if rid in held["pending"]:
        want = held["pending"][rid] or mine   # подтверждённое строкой «Имя изменится везде.», не позднее
        if want and want != theirs:
            try:
                answer = transport.request("PUT", "/api/v1/team/me", json_body={"name": want})
            except TransportError:
                return
            if answer.status != 200:
                log.info("sync %s: the name was not taken (%s)", remote.name, answer.status)
                if answer.status != 429:          # отказ по существу: больше не пытаться
                    identity.server_name(conn, remote.id, last)
                    _done_name(conn, rid)
                return
            identity.server_name(conn, remote.id, want)
            _done_name(conn, rid)
        elif theirs is not None:
            identity.server_name(conn, remote.id, theirs)
            _done_name(conn, rid)
    elif theirs is None:
        return
    elif last is not None and theirs != last and mine == last:
        with conn.transaction():              # имя сменили на другом компьютере: берём, не рассылая дальше
            conn.execute("UPDATE person SET name = %s WHERE uid = %s", (theirs, uid))
            identity.server_name(conn, remote.id, theirs)
    elif last is None:
        identity.server_name(conn, remote.id, theirs)


def _fair_name(name) -> str | None:
    """Имя из состояния сервера проходит ту же проверку, что новое имя здесь (непустое, не длиннее NAME_MAX, без
    невидимых и управляющих знаков, names.plain); иначе его нет: ни в Профиль, ни в память о сервере."""
    from . import names

    if not isinstance(name, str) or not name.strip() or len(name) > identity.NAME_MAX:
        return None
    try:
        names.plain(name)
    except names.NotPlain:
        return None
    return name


def send_name_now(conn: psycopg.Connection) -> None:
    """Кристаллам без обмена (sync выключен) новое имя уходит сразу после сохранения в Профиле: обмена, который
    его отнёс бы, у них нет. Нет связи — имя ждёт в pending."""
    pending = set(identity.name_sent(conn)["pending"])
    for name, rid in conn.execute("SELECT name, id FROM remote WHERE NOT sync AND token <> ''").fetchall():
        if str(rid) not in pending:
            continue
        try:
            transport = transport_for(conn, name)
            _send_name(conn, get(conn, name), transport, server_state(transport))
        except (SyncError, TransportError) as e:
            log.info("sync %s: the name waits: %s", name, e)


def _done_name(conn: psycopg.Connection, rid: str) -> None:
    with conn.transaction():
        held = identity.name_sent(conn)
        held["pending"].pop(rid, None)
        identity._keep_name_sent(conn, held)


def adopt_ontology(conn: psycopg.Connection, name: str, transport: Transport | None = None, *, store=None) -> dict:
    """После остановки ontology_changed: владелец берёт схему сервера. Неотправленные ревизии сохраняют свою схему и
    уходят на проверку сервера (отказ виден у единицы, как всегда); затем — обычный обмен."""
    transport = transport or transport_for(conn, name)
    remote = get(conn, name)
    if remote.state != "ontology_changed":
        raise SyncError("the exchange did not stop on a changed ontology", code="ontology_not_stopped", status=409)
    try:
        _state(conn, remote, transport, adopt=True)
    except SyncError as e:
        set_state(conn, remote.id, e.state, str(e))
        raise
    set_state(conn, remote.id, "partial")
    return exchange(conn, name, transport, store=store)


def forward(conn: psycopg.Connection, remote: Remote, method: str, path: str, body, *, agent: str,
            transport: Transport | None = None, params: dict | None = None, sign_as: str | None = None) -> dict:
    """Действие над записью, которую знает сервер, — на адрес API сервера от имени владельца токена (модель — по
    X-Amemo-Agent). Тело уходит через outgoing.forwarded (без частей <private>, без полей импорта в тексте правки;
    личная запись — отказ private_record); вырезанное — предупреждения private_removed в ответе. Ответ сервера
    возвращается как есть; ошибка — SyncError с кодом и статусом сервера. Агент меняет здесь только кристалл, который
    ему открыт на запись (rights.require); читает (GET) — без этого."""
    from . import outgoing, rights
    from .sync_ids import Ids
    if method != "GET":
        rights.require(conn, [remote.crystal])
    # what leaves is filtered here for every forwarded action (review outgoing-5, -6): no <private> part of any
    # string (an edit, a review note and choices, a merge text, a reason), no import or origin field of a proposed
    # text; a private record does not leave
    try:
        body, warnings = outgoing.forwarded(path, body)
    except outgoing.Refused as e:
        raise SyncError(str(e), code=e.code, status=409) from None
    transport = transport or transport_for(conn, remote.name)
    # local ids of rows that got one on collision go out as the server's ids, and come back as local ids
    ids = Ids(conn, remote.id, remote.crystal)
    if path.rstrip("/").endswith("/submit") and isinstance(body, dict) and isinstance(body.get("proposals"), list):
        # a proposed text names rows of other crystals too (the own card a source cites): they leave as the rows of
        # this crystal that stand for them (its copy), as the exchange sends them (body_out)
        body = {**body, "proposals": [{**p, "payload": ids.body_out(p["payload"])}
                                      if isinstance(p, dict) and isinstance(p.get("payload"), dict) else p
                                      for p in body["proposals"]]}
    path, body, params = ids.outward(path), ids.outward(body), ids.outward(params)
    if sign_as is not None and path == "/api/v1/submit" and isinstance(body, dict):
        try:
            body = _sign_forwarded(conn, remote, transport, ids, body, sign_as, agent=agent)
        except Exception:                               # noqa: BLE001 — подпись не останавливает правку
            logging.getLogger("amemo.keys").info("the edit leaves without a signature", exc_info=True)
    try:
        headers = program_header(conn, remote, transport, agent)
        answer = transport.request(method, path, json_body=body, headers=headers, params=params)
    except (TransportError, SyncError) as e:
        if isinstance(e, SyncError) and e.state != "offline":
            raise
        set_state(conn, remote.id, "offline", str(e))
        raise SyncError(f"no connection to the team server: {e} — changing a record of a cloud crystal needs a "
                        "connection", state="offline", code="needs_connection", status=409) from None
    if answer.status >= 300:
        err = _classify(answer)
        if err.state in ("revoked", "history_changed"):
            set_state(conn, remote.id, err.state, str(err))
        problem = answer.json() if answer.body else {}
        problem = problem if isinstance(problem, dict) else {}
        extra = ids.inward({k: v for k, v in problem.items() if k not in ("type", "title", "status", "code", "detail")})
        if answer.status == 403:
            extra["server"] = remote.name       # the refusal is the server's (a role there), not of this app
        raise SyncError(str(problem.get("detail") or err), state=err.state,
                        code=problem.get("code") or err.code, status=answer.status, extra=extra)
    result = ids.inward(answer.json())
    if warnings and isinstance(result, dict):
        result = {**result, "warnings": [*warnings, *(result.get("warnings") or [])]}
    return result


def _server_n(conn: psycopg.Connection, record, n: int) -> tuple[int, bool]:
    """The server's number for the local revision n of record, and whether that revision is lost: a revision the server
    does not confirm (sync_known), when the copy has read the server to the end or another revision of the record
    already carries the number n from the server, means another text there (a server restored from an older
    backup). Then the newest confirmed revision before it is named, so that the server sees a divergence instead of an
    edit of its own revision n (fixes-storage-4, as resend_lost does)."""
    row = conn.execute(
        "SELECT r.origin_n, EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = r.id AND k.confirmed), "
        "EXISTS (SELECT 1 FROM atom_revision o WHERE o.atom_id = r.atom_id AND o.origin_n = r.n), "
        "coalesce((SELECT m.complete FROM remote m JOIN atom a ON a.crystal = m.crystal WHERE a.id = r.atom_id), "
        "false) FROM atom_revision r WHERE r.atom_id = %s AND r.n = %s", (record, n)).fetchone()
    if row is None:
        return n, False
    origin_n, confirmed, clash, complete = row
    if confirmed:
        return (origin_n or n), False
    if not (clash or complete):
        if conn.execute("SELECT 1 FROM atom_revision r JOIN sync_known k ON k.ref = r.id AND NOT k.confirmed "
                        "WHERE r.atom_id = %s AND r.n = %s", (record, n)).fetchone():
            # known before a reconnect and not confirmed again yet: the server may hold another text under this
            # number (restored from a backup) that has not arrived. Nothing is sent until the first read ends.
            raise SyncError("the first exchange with the server is still running: this record is not read again "
                            "yet — save once it has finished", code="first_read_running", status=409)
        return (origin_n or n), False
    base = conn.execute(
        "SELECT max(coalesce(r.origin_n, r.n)) FROM atom_revision r JOIN sync_known k ON k.ref = r.id AND k.confirmed "
        "WHERE r.atom_id = %s AND r.n < %s", (record, n)).fetchone()[0]
    return (base if base is not None else (origin_n or n)), True


def server_numbers(conn: psycopg.Connection, proposals):
    """Proposals of an edit as the server numbers revisions: base_revision and restore_revision name a local number;
    a revision renumbered here (origin_n, a server restored from an older backup) goes out under the server's number.
    A lost revision (one the server no longer has, _server_n) as a base goes out as the newest confirmed revision
    before it; restoring a lost revision sends its text as an edit from there. Anything else is returned as it is."""
    from . import outgoing
    if not isinstance(proposals, list):
        return proposals
    out = []
    for p in proposals:
        if isinstance(p, dict) and p.get("record_id"):
            p = dict(p)
            record = _safe_uuid(str(p["record_id"]).split(":")[-1])
            for field in ("restore_revision", "base_revision"):
                n = p.get(field)
                if record is None or not isinstance(n, int) or isinstance(n, bool):
                    continue
                number, lost = _server_n(conn, record, n)
                if lost and field == "restore_revision" and "payload" not in p:
                    payload = conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND n = %s",
                                           (record, n)).fetchone()[0]
                    del p["restore_revision"]
                    p["payload"] = outgoing.wire(payload)[0]           # the body every road sends
                    if not isinstance(p.get("base_revision"), int):
                        p["base_revision"] = number
                    continue
                p[field] = number
        out.append(p)
    return out


# --- the fields of a document card that are never sent (literature 10.3, cards.home) ---

def keeps_home(conn: psycopg.Connection, remote: Remote, *, agent: str) -> bool:
    """The server keeps the fields a card edit from a copy leaves out (sync_docs.FEATURES card_home). A remembered
    «no» is asked again: the server may have been updated since the last exchange."""
    if server_has(conn, remote.crystal, "card_home"):
        return True
    state = features(conn, remote, agent=agent)
    remember_features(conn, remote.crystal, state)
    return "card_home" in (state.get("features") or [])


def _sent_form(ids, payload: dict, origin_hash: str | None) -> dict | None:
    """The text of a revision that left from here, as the server got it (its origin_hash is the hash of that form);
    None — the revision came from the server."""
    from . import outgoing
    if origin_hash is None:
        return None
    wired = outgoing.wire(payload)[0]
    sent = ids.body_out(wired)
    # the hash of then: a pair made since names a record of the text otherwise (Ids.same_body)
    if canon.content_hash(sent) == origin_hash \
            or ids.same_body(wired, canon.content_hash(wired), None, origin_hash):
        return sent
    return None


def _text_there(conn: psycopg.Connection, ids, record, revision, payload: dict, origin_hash: str | None) -> dict:
    """The text of a local revision as the server has it, with its ids: without the fields only this copy has."""
    sent = _sent_form(ids, payload, origin_hash)
    if sent is not None:
        return sent
    own = _own_home(conn, ids, record, revision, payload, origin_hash)
    return ids.body_out(cards.without(payload, _written_in(own, revision)))


def home_there(conn: psycopg.Connection, remote: Remote, record, number: int | None = None) -> list[str]:
    """Names of the fields a card never sends that the server holds in its revision `number` of the record (its number
    there), or in the current text. Those only this copy has (_own_home) are not among them."""
    from .sync_ids import Ids
    which = "(SELECT c.id FROM atom_current c WHERE c.atom_id = %(a)s)" if number is None else \
        "(SELECT x.id FROM atom_revision x WHERE x.atom_id = %(a)s AND coalesce(x.origin_n, x.n) = %(n)s ORDER BY " \
        "EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = x.id AND k.confirmed) DESC LIMIT 1)"
    row = conn.execute(f"SELECT r.id, r.payload, r.origin_hash FROM atom_revision r WHERE r.id = {which}",
                       {"a": record, "n": number}).fetchone()
    if row is None or not cards.home(row[1]):
        return []
    return cards.home(_text_there(conn, Ids(conn, remote.id, remote.crystal), record, *row))


# An abstract typed in a new card of the cloud crystal never leaves (cards.wire), and every later text of the card comes
# from the server without it. It stays in the current text of this copy: a received text is written with the fields only
# this copy has (_with_own_home). meta card_home:<record> names them for each such revision, {name: the revision here
# that holds the value}: this very one, or an earlier one while the server's own text stands in its place. So nobody
# takes them for the fields of the server. Under «next» is what the person left of them in an edit on its way there.

def _own_home_key(record) -> str:
    return f"card_home:{record}"


def _said_home(conn: psycopg.Connection, record, revision) -> dict[str, str]:
    row = conn.execute("SELECT value -> %s::text FROM meta WHERE key = %s",
                       (str(revision), _own_home_key(record))).fetchone()
    return (row[0] if row is not None else None) or {}


def _say_own_home(conn: psycopg.Connection, record, revision, said: dict) -> None:
    conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = meta.value || "
                 "EXCLUDED.value", (_own_home_key(record), Jsonb({str(revision): said})))


def _written_in(own: dict[str, str], revision) -> list[str]:
    """Those of the own fields that stand in the text of this very revision."""
    return [name for name, holder in own.items() if holder == str(revision)]


def own_home_said(conn: psycopg.Connection, record, revision) -> list[str]:
    """Names of the fields this copy wrote into a text it received: the server never had them."""
    return _written_in(_said_home(conn, record, revision), revision)


def _own_home(conn: psycopg.Connection, ids, record, revision, payload: dict,
              origin_hash: str | None) -> dict[str, str]:
    """The fields of a card revision that only this copy has, {name: the revision that holds the value}: all of them in
    a text that left from here, else those said when it was written here. Not the cite key: every server keeps its own
    (citekeys.fill)."""
    names = [name for name in cards.home(payload) if name != "citation-key"]
    if names and _sent_form(ids, payload, origin_hash) is not None:
        return dict.fromkeys(names, str(revision))
    return _said_home(conn, record, revision)


def _left_in(conn: psycopg.Connection, record, doc: dict) -> dict[str, str] | None:
    """What the person left of the own fields in the edit this received revision is; None — it is no such edit. Said
    under its id once the server has answered (own_home_saved); a revision that comes before the answer is known by its
    writer and by the number the edit went on from (own_home_left)."""
    row = conn.execute("SELECT value -> %s::text, value -> 'next' FROM meta WHERE key = %s",
                       (str(_uuid(doc["id"], "revision.id")), _own_home_key(record))).fetchone()
    said, coming = row if row is not None else (None, None)
    if said is not None or coming is None or doc["n"] <= coming["n"]:
        return said
    writer = conn.execute("SELECT agent FROM changeset WHERE id = %s", (doc["changeset"],)).fetchone()
    return coming["own"] if writer is not None and writer[0] == coming["agent"] else None


def _with_own_home(conn: psycopg.Connection, ids, record, doc: dict, local, body: dict) -> dict:
    """The text of a card that came from the server, with the fields only this copy has: those of the current text, or
    those the person left in this very edit. A field the server sends itself is taken as it came, and the own one is
    back when the server's goes; one the server sends with the same value is the server's from now on."""
    left = _left_in(conn, record, doc)
    own = left
    if own is None:
        row = conn.execute("SELECT r.id, r.payload, r.origin_hash FROM atom_current c JOIN atom_revision r "
                           "ON r.id = c.id WHERE c.atom_id = %s", (record,)).fetchone()
        own = _own_home(conn, ids, record, *row) if row is not None else {}
    said: dict[str, str] = {}
    for name, holder in own.items():
        row = conn.execute("SELECT payload FROM atom_revision WHERE id = %s", (holder,)).fetchone()
        if row is None or cards.home_same(row[0], body, [name]):
            continue
        full = cards.with_own(row[0], body, [name])
        said[name] = holder if full == body else str(local)
        body = full
    if said or left is not None:
        _say_own_home(conn, record, local, said)
    return body


def own_home_left(conn: psycopg.Connection, remote: Remote, proposals: list, *, agent: str) -> list[str]:
    """Before the edits of a person leave: of the fields only this copy has, a card keeps those the person left in its
    text, or those of the earlier text they bring back. Noted before the request, because the exchange beside may
    bring the new text before the answer is read, and a stored revision never changes. The records noted — for
    own_home_saved."""
    from .sync_ids import Ids
    noted = []
    for p in proposals:
        record = _safe_uuid(str(p.get("record_id")).split(":")[-1]) if isinstance(p, dict) else None
        if record is None or type(p.get("base_revision")) is not int:
            continue
        text, back = p.get("payload"), type(p.get("restore_revision")) is int
        if isinstance(text, dict) and not cards.is_card(text.get("kind"), text):
            continue
        row = conn.execute("SELECT id, payload, origin_hash FROM atom_revision WHERE atom_id = %s AND n = %s",
                           (record, p["restore_revision"] if back else p["base_revision"])).fetchone()
        if row is None or not cards.is_card(row[1].get("kind"), row[1]):
            continue
        own = _own_home(conn, Ids(conn, remote.id, remote.crystal), record, *row)
        if not own and not back:
            continue
        gone = cards.home_gone(own, text) if isinstance(text, dict) else []
        _say_own_home(conn, record, "next", {
            "own": {name: holder for name, holder in own.items() if name not in gone},
            "agent": agent, "n": _server_n(conn, record, p["base_revision"])[0]})
        noted.append(str(record))
    return noted


def own_home_saved(conn: psycopg.Connection, noted: list[str], result) -> None:
    """The edit was answered: what own_home_left noted is now said for the revision the server made, unless the
    exchange has brought it already. An edit that was refused or got no answer (result None) is forgotten, and the
    fields stay on the page. Never an error of the edit: the server has it already."""
    made = {str(r.get("record_id")): r.get("revision_id") for r in (result.get("records") or [])
            if isinstance(r, dict)} if isinstance(result, dict) else {}
    for record in noted:
        wire = _safe_uuid(made.get(record))
        said = "value" if wire is None else "jsonb_build_object(%(w)s::text, value #> '{next,own}') || value"
        try:
            conn.execute(f"UPDATE meta SET value = ({said}) - 'next' WHERE key = %(k)s AND value ? 'next'",
                         {"w": str(wire), "k": _own_home_key(record)})
        except psycopg.Error:
            log.warning("the own fields of the card %s are not noted for its new text", record, exc_info=True)


def would_lose(names: list[str]) -> bool:
    """A server older than card_home would erase one of these fields of a card (names: home_there). The cite key is
    not among them: every server keeps it in cite_key and puts it back (citekeys.fill)."""
    return any(name != "citation-key" for name in names)


def card_home_old() -> SyncError:
    return SyncError("the server of this cloud crystal is older and would erase the fields of this card that never "
                     "leave a computer: ask its administrator to update amemo there — nothing was changed",
                     code="card_home_old", status=409)


def require_card_home(conn: psycopg.Connection, remote: Remote, names: list[str], *, agent: str) -> None:
    """Nothing leaves for a server that would erase these fields of the card (would_lose)."""
    if would_lose(names) and not keeps_home(conn, remote, agent=agent):
        raise card_home_old()


def card_text(conn: psycopg.Connection, proposal: dict) -> dict | None:
    """The text here an edit began from: the revision it brings back, its base_revision, else the current one."""
    record = _safe_uuid(str(proposal.get("record_id")).split(":")[-1])
    if record is None:
        return None
    for n in (proposal.get("restore_revision"), proposal.get("base_revision")):
        if type(n) is int:
            row = conn.execute("SELECT payload FROM atom_revision WHERE atom_id = %s AND n = %s",
                               (record, n)).fetchone()
            if row is not None:
                return row[0]
    row = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (record,)).fetchone()
    return row[0] if row else None


def card_edits(conn: psycopg.Connection, remote: Remote, proposals: list, *, agent: str) -> list:
    """Edits of cards the server knows, before they are renumbered (server_numbers) and cut to their sent form
    (outgoing.forwarded): home_removed names the fields that never leave which the person took out of the text they
    began from; the server keeps the others itself. An older server would erase them all: such an edit does not leave
    (require_card_home). An edit of a program is a patch on every server (check._card_patches): nothing to say."""
    out = []
    for p in proposals:
        if isinstance(p, dict) and "home_removed" in p:         # said here, never by the caller
            p = {k: v for k, v in p.items() if k != "home_removed"}
        out.append(p)
        record = _safe_uuid(str(p.get("record_id")).split(":")[-1]) if isinstance(p, dict) else None
        if record is None or not agent.startswith("person:") or type(p.get("base_revision")) is not int:
            continue
        back = type(p.get("restore_revision")) is int
        text = p["payload"] if "payload" in p else card_text(conn, p)
        if not isinstance(text, dict) or not cards.is_card(text.get("kind"), text):
            continue
        number, lost = _server_n(conn, record, p["restore_revision"] if back else p["base_revision"])
        if back and lost:                        # its text leaves as an edit of the server's newest one before it
            back = False
        names = home_there(conn, remote, record, number)
        require_card_home(conn, remote, names, agent=agent)
        gone = [] if back else cards.home_gone(names, text)
        if gone and keeps_home(conn, remote, agent=agent):
            out[-1] = {**p, "home_removed": gone}
    return out


def features(conn: psycopg.Connection, remote: Remote, *, agent: str, transport: Transport | None = None) -> dict:
    """GET /sync/state сервера — его возможности (features) перед действием, которого прежний сервер не поймёт
    (sync_docs.require_feature)."""
    return forward(conn, remote, "GET", "/api/v1/sync/state", None, agent=agent, transport=transport,
                   params={"features": ",".join(CLIENT_FEATURES)})


def push_body(conn: psycopg.Connection, remote: Remote, units: list[dict], state: dict) -> dict:
    """The body of POST /sync/push on every road. state — the answer of GET /sync/state: the push names the schema the
    server has now, or a crystal with kinds of its own refuses it (ontology.exchange.require_match)."""
    offered = state.get("ontology")
    return {"format": FORMAT, "base": str(remote.base), "crystal": str(remote.crystal), "units": units,
            "features": list(CLIENT_FEATURES),
            **({"installation": inst} if (inst := installation(conn, remote)) else {}),
            **({"ontology": {k: offered[k] for k in ("digest", "generation")}} if offered else {})}


def installation(conn: psycopg.Connection, remote: Remote) -> str | None:
    """Постоянный id этого компьютера для этого сервера (push: installation): версия, предложенная с того же
    компьютера, остаётся одной веткой и после отключения и нового приглашения (server-15). Из id своей базы и id
    облачного кристалла: сервер не может сопоставить один компьютер у двух серверов."""
    from . import crystals
    own = crystals.main_id(conn)
    if own is None or remote.crystal is None:
        return None
    return "sha256:" + hashlib.sha256(f"amemo-installation:{own}:{remote.crystal}".encode()).hexdigest()


# отложено из-за кода, которого эта версия не знает: вид связи или записи (внешний ключ на словарь), значение
# перечня (CHECK-перечень) — копия ждёт обновления amemo, а не человека (рецензия PR #197, L1)
_UNKNOWN_CODE = re.compile(r"concept|_scheme_\w*fkey|_check\b|violates check constraint", re.IGNORECASE)


def needs_update(reasons) -> bool:
    """Отложенные документы говорят, что сервер пишет коды, которых эта версия не знает."""
    return any(isinstance(r, str) and _UNKNOWN_CODE.search(r) for r in reasons)


NEWS_CACHED = 5               # событий «Нового» в кэше remote.news: сводка хука — до пяти строк


def refresh_news(conn: psycopg.Connection, remote: Remote, transport: Transport | None = None) -> dict | None:
    """«Новое» подключённого кристалла для этого человека — в remote.news (сводка хука и счётчик GET /crystals без
    сети). Сбой и прежний сервер без маршрута — кэш не меняется: «Новое» — подсказка, а не условие обмена."""
    if remote.crystal is None:
        return None
    transport = transport or transport_for(conn, remote.name)
    try:
        answer = transport.request("GET", f"/api/v1/crystals/{remote.crystal}/news",
                                   params={"limit": NEWS_CACHED})
    except TransportError:
        return None
    body = answer.json() if answer.status == 200 else None
    if not isinstance(body, dict) or not isinstance(body.get("events"), list) or \
            not isinstance(body.get("unread"), int):
        return None
    from .sync_ids import Ids
    # the events name records by the server's ids: cached with the local ids of this crystal, as forward answers them
    # (review exchange-14: a twin must point to the cloud row, not to the own record)
    events = Ids(conn, remote.id, remote.crystal).inward(body["events"][:NEWS_CACHED])
    cached = {"unread": body["unread"], "events": events, "cursor": body.get("cursor"),
              "fetched_at": datetime.now(timezone.utc).isoformat()}
    conn.execute("UPDATE remote SET news = %s WHERE id = %s", (Jsonb(cached), remote.id))
    return cached


NEEDS_CACHED = 50              # вопросов одного сервера в remote.needs: группа — одна строка


def refresh_needs(conn: psycopg.Connection, remote: Remote, transport: Transport | None = None) -> bool:
    """Вопросы этому человеку с сервера — в remote.needs: страница «Новое» показывает их и без связи (amemo/needs.py).
    Сбой — остаётся прежнее. Сервер без адреса /needs (0.1.0a19 и старше) отвечает 404: вопросов от него нет."""
    if remote.crystal is None:
        return False
    transport = transport or transport_for(conn, remote.name)
    try:
        answer = transport.request("GET", "/api/v1/needs")
        body = answer.json() if answer.status == 200 else None
    except (TransportError, SyncError):
        return False
    if not isinstance(body, dict) or not isinstance(body.get("items"), list):
        return False
    from .sync_ids import Ids
    items = [i for i in body["items"] if isinstance(i, dict) and isinstance(i.get("key"), str)
             and isinstance(i.get("kind"), str)][:NEEDS_CACHED]
    conn.execute("UPDATE remote SET needs = %s WHERE id = %s",
                 (Jsonb({"items": Ids(conn, remote.id, remote.crystal).inward(items)}), remote.id))
    return True


def _local_record(conn, remote: Remote, wire) -> str:
    """The local row of this crystal with wire id `wire` (a parked document names the server's id), else the id."""
    from .sync_ids import Ids

    found = _safe_uuid(wire)
    local = Ids(conn, remote.id, remote.crystal).record(found) if found is not None else None
    return str(local or wire)


def _gaps(conn, remote: Remote) -> list[str]:
    """Чего не хватает копии, которая получила всё: отложенные документы (с главной причиной)."""
    out = []
    parked = conn.execute("SELECT count(*), (SELECT reason FROM sync_parked WHERE remote = %(r)s GROUP BY reason "
                          "ORDER BY count(*) DESC, reason LIMIT 1) FROM sync_parked WHERE remote = %(r)s",
                          {"r": remote.id}).fetchone()
    if parked[0]:
        out.append(f"{parked[0]} documents of the server are set aside and not applied (for example: {parked[1]})")
        if needs_update([parked[1]]):
            out.append("the server writes kinds or values this version of amemo does not know: update amemo, then "
                       "the set-aside documents apply by themselves")
    gone = len(lost_records(conn, remote))
    if gone:
        out.append(f"{gone} records the server had are not on it any more (restored from a backup?): they stay "
                   "here — send them again with amemo remote sync NAME --resend-lost")
    lost = len(lost_revisions(conn, remote))
    if lost:
        out.append(f"{lost} revisions the server had are not on it any more (restored from a backup?): they stay "
                   "here — send them again with amemo remote sync NAME --resend-lost")
    gone_links = len(lost_links(conn, remote))
    if gone_links:
        out.append(f"{gone_links} links the server had are not on it any more (restored from a backup?): they stay "
                   "here — send them again with amemo remote sync NAME --resend-lost")
    return out


def lost_revisions(conn, remote: Remote) -> list[tuple[uuid.UUID, uuid.UUID]]:
    """(запись, ревизия) — последняя по записи ревизия, которую сервер знал до переподключения (sync_known
    confirmed = false), а обмен после него её не принёс: сервер её потерял (пока полный обмен идёт, она может ещё
    прийти — тогда снова confirmed). Сама не отправляется: только resend_lost по просьбе человека."""
    # пока полный обмен после переподключения не дошёл до конца (remote.complete), поздние ревизии записи ещё
    # могут прийти следующими порциями: ничего не считается потерянным (fixes-storage-6, как lost_records)
    if not conn.execute("SELECT complete FROM remote WHERE id = %s", (remote.id,)).fetchone()[0]:
        return []
    # по данным, а не по пометкам: у записи, которую сервер знает, есть ревизия новее всех, что сервер подтвердил —
    # значит, у сервера её нет (потеряна при восстановлении, правка, которая не ушла, …)
    rows = conn.execute(
        "SELECT DISTINCT ON (r.atom_id) r.atom_id, r.id FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
        "JOIN sync_known ka ON ka.ref = a.id AND ka.confirmed AND ka.remote = %(r)s "
        "WHERE a.crystal = %(c)s AND r.review_state <> 'declined' AND NOT EXISTS (SELECT 1 FROM sync_known kr "
        "WHERE kr.ref = r.id AND kr.confirmed) AND r.n > coalesce((SELECT max(r2.n) "
        "FROM atom_revision r2 JOIN sync_known k2 ON k2.ref = r2.id AND k2.confirmed WHERE r2.atom_id = a.id "
        "AND r2.origin_n IS NULL), 0) "
        "ORDER BY r.atom_id, r.n DESC", {"r": remote.id, "c": remote.crystal}).fetchall()
    return [(a, r) for a, r in rows]


def lost_records(conn, remote: Remote) -> list[uuid.UUID]:
    """Records the server knew before reconnecting (sync_known confirmed = false) and did not bring back in the
    complete read after it: the server lost them (restored from an older backup). They stay here as they are, are
    never queued by themselves (queue_units skips every known row) and go back only by resend_lost — «есть только
    у вас». Until the complete read after it has reached the end (remote.complete) nothing counts as lost."""
    if remote.cursor == 0 or not conn.execute("SELECT complete FROM remote WHERE id = %s", (remote.id,)).fetchone()[0]:
        return []
    return [r[0] for r in conn.execute(
        "SELECT a.id FROM atom a JOIN sync_known k ON k.ref = a.id AND k.remote = %s AND NOT k.confirmed "
        "WHERE a.crystal = %s ORDER BY a.id", (remote.id, remote.crystal)).fetchall()]


def lost_links(conn, remote: Remote) -> list[uuid.UUID]:
    """Active links the server knew before reconnecting and did not bring back in the complete read after it, from a
    record the server still has (links of a lost record go with it): «есть только у вас», sent again only by
    resend_lost (review life-12, exchange-10)."""
    if remote.cursor == 0 or not conn.execute("SELECT complete FROM remote WHERE id = %s", (remote.id,)).fetchone()[0]:
        return []
    return [r[0] for r in conn.execute(
        "SELECT l.id FROM link l JOIN atom a ON a.id = l.src_atom AND a.crystal = %(c)s "
        "JOIN sync_known k ON k.ref = l.id AND k.remote = %(r)s AND NOT k.confirmed "
        "JOIN sync_known ka ON ka.ref = a.id AND ka.confirmed WHERE l.retired_at IS NULL ORDER BY l.id",
        {"r": remote.id, "c": remote.crystal}).fetchall()]


def resend_lost(conn: psycopg.Connection, name: str, *, agent: str, transport: Transport | None = None,
                store=None) -> dict:
    """Отправить снова ревизии, которые сервер потерял: все такие тексты записи по порядку, каждый — своей ревизией от
    своего автора. Если сервер ушёл вперёд, уходит только последний — правкой от той ревизии, что у сервера есть (она
    станет ревизией сервера или расхождением). Здесь ревизия остаётся как была (её текст не удаляется) и перестаёт
    числиться потерянной. Версия, которую никто не решил, уходит последней и снова ждёт решения (_waiting_again).
    skipped — записи, у которых здесь остались версии, которых у сервера нет, и та, другая версия которой ушла (resent).

    Whole lost records leave with their files (store, review life-11): resent lists only records whose unit the
    server accepted; failed — the others, each with the code and the sentence of its refusal (a file that could not
    be read here is named by the server's file_missing)."""
    transport = transport or transport_for(conn, name)
    # сначала получить: ревизии, которые сервер ещё не успел подтвердить после переподключения, — не потеряны
    pull(conn, name, transport)
    remote = get(conn, name)
    sent, skipped, failed = [], [], []
    lost = lost_records(conn, remote)
    # a retired record is never queued again (queue_units, _withdrawn once its known row is gone): it stays lost and
    # only here, named in skipped, so nothing promises that a later exchange sends it
    retired = {r[0] for r in conn.execute("SELECT id FROM atom WHERE id = ANY(%s) AND status = 'deprecated'",
                                          (lost,)).fetchall()} if lost else set()
    skipped += [f"atm:{a}" for a in lost if a in retired]
    lost = [a for a in lost if a not in retired]
    links = lost_links(conn, remote)
    if lost or links:
        # whole records and links the server lost: they become unsent again (their rows, revisions and links stay as
        # they are) and leave as new with this exchange — by this click only, with their files
        conn.execute("DELETE FROM sync_known k WHERE k.remote = %(r)s AND NOT k.confirmed AND (k.ref = ANY(%(a)s) "
                     "OR k.ref IN (SELECT id FROM atom_revision WHERE atom_id = ANY(%(a)s)) "
                     "OR k.ref IN (SELECT id FROM link WHERE src_atom = ANY(%(a)s)) OR k.ref = ANY(%(l)s))",
                     {"r": remote.id, "a": lost, "l": links})
        push(conn, name, transport, store=store)
        for a in lost:
            row = conn.execute("SELECT state, reason FROM sync_outbox WHERE remote = %s AND %s = ANY(records) "
                               "ORDER BY created_at DESC, id DESC LIMIT 1", (remote.id, a)).fetchone()
            if row is not None and row[0] == "accepted":
                sent.append(f"atm:{a}")
                continue
            issue = ((row[1] or {}).get("issues") or [{}])[0] if row is not None and row[0] == "rejected" else {}
            failed.append({"ref": f"atm:{a}", "code": issue.get("code") or "not_sent",
                           "message": issue.get("message") or "not sent yet: it waits for the next exchange"})
        # a lost link is named by its source record, once (review life-12, exchange-10)
        took = {r[0] for r in conn.execute("SELECT ref FROM sync_known WHERE remote = %s AND confirmed "
                                           "AND ref = ANY(%s)", (remote.id, links)).fetchall()}
        for link, src in conn.execute("SELECT id, src_atom FROM link WHERE id = ANY(%s) ORDER BY id",
                                      (links,)).fetchall():
            ref = f"atm:{src}"
            if link in took:
                if ref not in sent:
                    sent.append(ref)
            elif not any(f["ref"] == ref for f in failed):
                failed.append({"ref": ref, "code": "not_sent",
                               "message": "a link of this record was not sent yet: it waits for the next exchange"})
    for atom_id, rev_id in lost_revisions(conn, remote):
        n, state = conn.execute("SELECT n, review_state FROM atom_revision WHERE id = %s", (rev_id,)).fetchone()
        texts, ref = _lost_under(conn, atom_id, n) or [rev_id], f"atm:{atom_id}"
        # a version that waits for a decision holds no words of the texts before it: they go first, on their own; the
        # other waiting versions of the record go after it, each alone
        parts = [texts[:-1], texts[-1:]] if state == "pending" and len(texts) > 1 else [texts]
        for part in parts + [[other] for other in _also_waiting(conn, atom_id, rev_id)]:
            for earlier in part[:-1]:
                # each text goes as its own revision; when one cannot, its words leave within the newest one, as before
                if not _resend(conn, remote, transport, atom_id, earlier, agent=agent, moved=False)[0]:
                    break
            done, failure = _resend(conn, remote, transport, atom_id, part[-1], agent=agent)
            into = sent if done else skipped
            if failure is not None:
                failed.append({"ref": ref, **failure})
            elif ref not in into:
                into.append(ref)
    pull(conn, name, transport)
    told = {*skipped, *(f["ref"] for f in failed)}
    skipped += [f"atm:{a}" for a, _ in lost_revisions(conn, remote) if f"atm:{a}" not in told]
    return {"name": name, "resent": sent, "skipped": skipped, "failed": failed}


def _resend(conn, remote: Remote, transport, atom_id, rev_id, *, agent: str,
            moved: bool = True) -> tuple[bool, dict | None]:
    """Send one text the server lost, as its own writer's: (did it go, the refusal {code, message}). A text that may
    not leave, or has no confirmed revision to stand on, stays here without a refusal. Under its own id and number
    while the server has not moved on and makes it the main text, as it is here; under a new id when it waits there
    (_waits_there); else as an edit, which people there decide about. moved=False — the text goes before another one:
    only under its own number, and never one that was not the main text (waiting or declined) or would not become it
    there: the text after it would then stand beside the main one. A version that waits for a decision goes only where
    it waits again, never as the main text. A program marks no card as right: its lost text goes without the mark that
    stands here, and one the server refuses over a checked card stays here with the refusal."""
    from . import outgoing
    payload, n, author, state, mine = conn.execute(
        "SELECT r.payload, r.n, c.agent, r.review_state, c.agent = %s OR c.person = (SELECT m.member FROM remote m "
        "WHERE m.id = %s) FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id WHERE r.id = %s",
        (agent, remote.id, rev_id)).fetchone()
    if not moved and state in ("pending", "declined"):
        return False, None
    # the server took this text after it had lost it: the answer did not arrive, or another member sent it
    if moved and _drop_if_held(conn, remote, atom_id, rev_id, later=True):
        return True, None
    program = author.startswith("model:")
    if state == "pending" and not program and not mine:
        # a waiting version of another member leaves from their own computer: from here it would become the word of
        # the person who sends it
        return False, None
    # the server's numbers (origin_n when renumbered here): its newest revision, and the one the lost revision
    # was made from (the newest confirmed revision before it here). The lost text goes out from its own base, so
    # a server that moved on meanwhile sees a divergence, never a silent overwrite
    server_max, base = conn.execute(
        "SELECT max(coalesce(r.origin_n, r.n)), max(coalesce(r.origin_n, r.n)) FILTER (WHERE r.n < %s) "
        "FROM atom_revision r JOIN sync_known k ON k.ref = r.id AND k.confirmed WHERE r.atom_id = %s",
        (n, atom_id)).fetchone()
    if base is None:
        # у записи нет ни одной ревизии, которую сервер подтвердил: не от чего править — не останавливаться,
        # а сказать (текст остаётся здесь)
        return False, None
    waits = program and state != "pending" and _waits_there(conn, atom_id, base, payload)
    if waits and not moved:
        return False, None
    parent, named, proposal = None, False, False
    if state == "pending":
        began = _began_from(conn, rev_id)
        if began is None:
            return False, None
        # from the text it began from, not from the newest one: over an older text the server keeps it as a divergence
        parent, base, main, named, proposal = began
        if program and main and not _waits_there(conn, atom_id, base, payload):
            return False, None                 # the server would make it the main text
        if program or not (main or proposal):
            parent = None
    # ревизия уходит от своего автора: текст модели — моделью (X-Amemo-Agent), а не от человека у CLI; текст
    # человека — без заголовка (человек на сервере — владелец токена)
    sender = author if program else agent
    headers = program_header(conn, remote, transport, sender)
    # сначала — та же ревизия с её id и номером (сервер не ушёл вперёд: копия и сервер снова совпадают); иначе —
    # обычной правкой от текущей ревизии сервера (станет его ревизией или расхождением)
    # the same body every road sends (outgoing.wire through _unit_body): no import or origin fields, and a
    # revision that may not leave (private record, <private> mark, …) is skipped with its reason
    probe = {"id": uuid7(), "revisions": [rev_id], "links": []}
    built, _, problem = _unit_body(conn, remote, probe)
    if problem is not None:
        return False, None
    # same goes only with a new record, and checked only with the words of a person: a program marks no card as right
    record_out = {k: v for k, v in built["records"][0].items()
                  if k != "same" and not (program and k == "checked")} | {"base": base}
    # the fields a card never sends: the server takes them from its revision `base` (sync_docs._with_home); those
    # the lost text did not have are named, so it comes back as it was. A proposal never has them and cannot name them:
    # a divergence that would go as one stays here, and an older server would erase them when it accepts one
    names = home_there(conn, remote, atom_id, base) if cards.is_card(payload.get("kind"), payload) else []
    if parent is not None and names and not proposal:
        return False, None
    gone = cards.home_gone(names, payload)
    try:
        require_card_home(conn, remote, [name for name in names if parent is not None or name not in gone],
                          agent=agent)
    except SyncError as e:
        if e.code != "card_home_old":
            raise
        return False, {"code": e.code, "message": str(e)}
    if parent is not None:
        return _waiting_again(conn, remote, transport, atom_id, rev_id, parent, base, record_out, agent=agent,
                              named=named)
    filled = bool(names) and keeps_home(conn, remote, agent=agent)
    if filled:
        record_out["home_removed"] = gone
        _expect_filled(conn, remote, probe["wire_hashes"], rev_id, atom_id, base, record_out)
    # the server takes only its next number (records._write_revision). A waiting version goes under a new id: its old
    # question here would stand in the way of the one the server asks now (review_item_open). So does a text that waits
    # there: under its own id it would stay the main text here, whatever people decide there. A card of a program that
    # waits there goes by the edit below: the check there gives it the origins and the cite key again, which never
    # leave, so the text that comes back is this very one
    if state != "pending" and server_max == base == n - 1 and not (
            waits and cards.is_card(payload.get("kind"), payload)):
        there = _state(conn, remote, transport)
        signed = _sign_lost(conn, remote, there, rev_id, atom_id, base, record_out)
        if signed is not None:
            record_out["signature"] = signed
        if waits:
            record_out["revision"] = str(uuid7())
        else:
            _keep_wire_hashes(conn, remote, probe["wire_hashes"])
        unit = {"id": str(uuid7()), "records": [record_out], "links": []}
        answer = _call(transport, "POST", "/api/v1/sync/push", headers=headers,
                       json_body=push_body(conn, remote, [unit], there)).json()
        if any(u.get("state") == "accepted" for u in answer.get("units") or []):
            if waits:
                pull(conn, remote.name, transport)
                _drop_if_held(conn, remote, atom_id, rev_id)
            else:
                conn.execute("INSERT INTO sync_known (ref, remote, kind) VALUES (%s, %s, 'revision') "
                             "ON CONFLICT (ref) DO UPDATE SET confirmed = true", (rev_id, remote.id))
            return True, None
    if not moved:
        return False, None
    body = {"proposals": [{"target": "atom", "record_id": str(atom_id), "base_revision": base,
                           "payload": outgoing.wire(payload)[0],              # forward maps the ids to the server's
                           **({"home_removed": gone} if filled and gone else {})}],
            "reason": f"sent again after the server lost revision {rev_id}",
            "resent": True}                    # an exchange, not a new text of a program (http_v1._write)
    try:
        forward(conn, remote, "POST", "/api/v1/submit", body, agent=sender, transport=transport)
    except SyncError as e:
        if e.status != 422:
            raise
        # the check there refused this text (a program over a card a person marked as right): the others still go
        return False, {"code": e.code, "message": str(e)}
    # сервер ушёл вперёд: текст стал его ревизией или расхождением, которое решает человек. Как только сервер
    # прислал ревизию с тем же телом, местная ревизия с занятым номером не нужна — её снимают, и отложенная
    # ревизия сервера с этим номером применяется: столкновение заканчивается, текст — на сервере
    pull(conn, remote.name, transport)
    _drop_if_held(conn, remote, atom_id, rev_id)
    return True, None


def _also_waiting(conn: psycopg.Connection, atom_id, rev_id) -> list[uuid.UUID]:
    """The versions of a record, but rev_id, whose question was open when the server lost them, the newest first."""
    return [r[0] for r in conn.execute(
        "SELECT r.id FROM atom_revision r WHERE r.atom_id = %s AND r.id <> %s AND r.review_state = 'pending' "
        "AND EXISTS (SELECT 1 FROM review_item i WHERE i.atom_revision_id = r.id AND i.state IN ('queued', 'claimed')) "
        "AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = r.id AND k.confirmed) AND r.n > coalesce(("
        "SELECT max(b.n) FROM atom_revision b JOIN sync_known k ON k.ref = b.id AND k.confirmed "
        "WHERE b.atom_id = r.atom_id AND b.origin_n IS NULL), 0) ORDER BY r.n DESC", (atom_id, rev_id)).fetchall()]


def _began_from(conn: psycopg.Connection, rev_id) -> tuple[uuid.UUID, int, bool, bool, bool] | None:
    """The revision a waiting version goes from: (its id here, its number there, whether it is the main text there,
    whether the question of the version names it as its base, whether the version is a proposal). When the server does
    not have the named one, and for an edit of a program, which names none, it is the newest text before the version
    that the server has."""
    named = ("coalesce(CASE WHEN q.details ? 'base_revision_id' THEN q.details->>'base_revision_id' IN (b.id::text, "
             "b.origin::text) ELSE q.details->>'base_revision' = b.n::text END, false)")
    row = conn.execute(
        "SELECT b.id, coalesce(b.origin_n, b.n), b.id = (SELECT m.id FROM atom_revision m JOIN sync_known k "
        "ON k.ref = m.id AND k.confirmed WHERE m.atom_id = b.atom_id AND m.review_state NOT IN ('pending', 'declined') "
        f"ORDER BY coalesce(m.origin_n, m.n) DESC LIMIT 1), {named}, "
        "coalesce(q.details->>'proposal' = 'true', false) "
        "FROM atom_revision r JOIN atom_revision b ON b.atom_id = r.atom_id "
        "JOIN sync_known kb ON kb.ref = b.id AND kb.confirmed LEFT JOIN LATERAL ("
        "SELECT i.details FROM review_item i WHERE i.atom_revision_id = r.id AND i.reason = 'divergence' "
        "ORDER BY i.created_at DESC, i.id DESC LIMIT 1) q ON true "
        f"WHERE r.id = %s AND ({named} OR b.n < r.n AND b.review_state NOT IN ('pending', 'declined')) "
        "ORDER BY 4 DESC, b.n DESC LIMIT 1", (rev_id,)).fetchone()
    return (row[0], row[1], bool(row[2]), row[3], row[4]) if row is not None else None


def _waiting_again(conn: psycopg.Connection, remote: Remote, transport, atom_id, rev_id, parent, base: int,
                   record_out: dict, *, agent: str, named: bool) -> tuple[bool, dict | None]:
    """Send a waiting version of this person that goes from parent (its number there is base): as a proposal, which a
    member decides about. So goes every version that was one, else it could not be withdrawn any more, and a
    divergence that stands on the main text now: as an edit it would replace that text without a word. An open proposal
    of this person there would be put away for it: then it stays here. named=False — it was made from another text,
    which the server does not have: the words of that text are not signed as this person's."""
    from .sync_ids import Ids
    there = _state(conn, remote, transport)
    if "propose" not in (there.get("features") or []) or conn.execute(
            "SELECT 1 FROM review_item i JOIN sync_known k ON k.ref = i.atom_revision_id AND k.confirmed "
            "JOIN atom_revision r ON r.id = i.atom_revision_id JOIN changeset c ON c.id = r.changeset_id "
            "WHERE i.record_id = %s AND i.reason = 'divergence' AND i.state IN ('queued', 'claimed') "
            "AND i.details->>'proposal' = 'true' AND c.agent = %s", (atom_id, agent)).fetchone():
        return False, None
    ids, again = Ids(conn, remote.id, remote.crystal), uuid7()
    signed = _sign_lost(conn, remote, there, rev_id, atom_id, base, record_out) if named else None
    unit = {"id": str(uuid7()), "reason": f"sent again after the server lost revision {rev_id}", "links": [],
            "records": [{"id": record_out["id"], "revision": str(again), "n": record_out["n"],
                         "payload": record_out["payload"], "propose": True, "parent": str(ids.revision_wire(parent)),
                         **({"signature": signed} if signed is not None else {})}]}
    answer = _call(transport, "POST", "/api/v1/sync/push",
                   json_body=push_body(conn, remote, [unit], there)).json()
    got = next((u for u in answer.get("units") or [] if u.get("id") == unit["id"]), {})
    if got.get("state") != "accepted":
        issue = ((got.get("report") or {}).get("issues") or [{}])[0]
        return False, {"code": issue.get("code") or "not_sent",
                       "message": issue.get("message") or "the server did not take the version"}
    _sent_as(conn, remote, rev_id, again)
    pull(conn, remote.name, transport)
    _drop_if_held(conn, remote, atom_id, rev_id)
    return True, None


def _sent_as(conn: psycopg.Connection, remote: Remote, rev_id, again: uuid.UUID) -> None:
    """My last answer about a pair of versions, «send», that names the lost version rev_id names the one that waits in
    its place from now on (again, its id on the server): its outcome moves my base (versions.store.settle_sent)."""
    from .sync_ids import Ids
    from .versions import store
    was = Ids(conn, remote.id, remote.crystal).revision_wire(rev_id)
    pairs = [r[0] for r in conn.execute("SELECT DISTINCT pair FROM version_answer WHERE proposal = %s",
                                        (was,)).fetchall()]
    for pair_id, said in store.answers(conn, pairs).items():
        last, pair = next((x for x in reversed(said) if x.undone_at is None), None), store.pair_by_id(conn, pair_id)
        if last is not None and last.proposal == was and pair is not None:
            store.answer(conn, pair, "send", agent=last.agent, mine_before=last.mine_before,
                         mine_after=last.mine_after, proposal=again)


def _waits_there(conn: psycopg.Connection, atom_id, base: int, payload: dict) -> bool:
    """Whether the server would keep an edit of a program over its revision base waiting for a person (check._decide):
    the text there is a person's, or the record is checked. A patch of a card goes at once, and so does an edit of a
    rejected record: no question stays open at it."""
    from . import review
    status, owner, was = conn.execute(
        f"SELECT a.status, coalesce({authorship.text_agent_sql('r.atom_id', 'r.n')}, c.agent), r.payload "
        "FROM atom_revision r JOIN atom a ON a.id = r.atom_id JOIN changeset c ON c.id = r.changeset_id "
        "JOIN sync_known k ON k.ref = r.id AND k.confirmed WHERE r.atom_id = %s AND coalesce(r.origin_n, r.n) = %s "
        "ORDER BY r.n DESC LIMIT 1", (atom_id, base)).fetchone()
    if all(cards.is_card(body.get("kind"), body) for body in (payload, was)):
        return False
    return status == "verified" or (owner.startswith(identity.PERSON_PREFIX)
                                    and status not in review.CLOSING_STATUSES)


def _lost_under(conn: psycopg.Connection, record, n: int, *, agent: str | None = None) -> list[uuid.UUID]:
    """The texts of a record the server lost, from the newest one it has up to revision n here, the oldest first. A
    version that waits for a decision, or was declined, is no text of the record: only n itself may be one. Nothing
    when agent wrote all of them: an edit over them holds only the words of its writer."""
    if not _server_n(conn, record, n)[1]:
        return []
    rows = conn.execute(
        "SELECT r.id, c.agent FROM atom_revision r JOIN changeset c ON c.id = r.changeset_id "
        "WHERE r.atom_id = %(a)s AND (r.n = %(n)s OR r.n < %(n)s AND r.review_state NOT IN ('pending', 'declined')) "
        "AND r.n > coalesce((SELECT max(b.n) FROM atom_revision b JOIN sync_known k ON k.ref = b.id AND k.confirmed "
        "WHERE b.atom_id = %(a)s AND b.n < %(n)s), 0) ORDER BY r.n", {"a": record, "n": n}).fetchall()
    return [rev for rev, _ in rows] if any(writer != agent for _, writer in rows) else []


def lost_first(conn: psycopg.Connection, remote: Remote, proposals: list, *, agent: str) -> bool:
    """Before an edit of a person that stands on texts the server lost (restored from an older backup). When others —
    a program, another member — wrote some of them, they go first (_resend): that of a program as the program's, that
    of a member as handed over, and the edit then says only what the person wrote. False — one of them did not go by
    itself (the server moved on, or would keep it waiting): the edit leaves with those words too, and the person
    cannot sign it as its author. A version that waits for
    a decision is not among them: it stays here."""
    from . import rights
    transport, whole = None, True
    try:
        for p in proposals:
            record = _safe_uuid(str(p.get("record_id")).split(":")[-1]) if isinstance(p, dict) else None
            for n in (p.get("base_revision"), p.get("restore_revision")) if record is not None else ():
                if type(n) is not int or not _lost_under(conn, record, n, agent=agent):
                    continue
                with rights.exchanging(conn):
                    if transport is None:      # what the server has not confirmed yet is not lost
                        transport = transport_for(conn, remote.name)
                        pull(conn, remote.name, transport)
                    whole = all(_resend(conn, remote, transport, record, rev, agent=agent, moved=False)[0]
                                for rev in _lost_under(conn, record, n, agent=agent)) and whole
    except SyncError as e:
        if e.state != "offline":
            return False
        raise SyncError(f"no connection to the team server: {e} — changing a record of a cloud crystal needs a "
                        "connection", state="offline", code="needs_connection", status=409) from None
    return whole


def _expect_filled(conn, remote: Remote, hashes: dict, rev_id, atom_id, base: int, record_out: dict) -> None:
    """The hash the server gives to a resent card revision: its text with the fields of revision `base` that a card
    never sends (cards.filled, as sync_docs._with_home writes it). Without it the revision that comes back would
    look like another one (_Apply.revision)."""
    from .sync_ids import Ids
    own, *text = conn.execute(
        "SELECT r.content_hash, b.id, b.payload, b.origin_hash FROM atom_revision r JOIN atom_revision b "
        "ON b.atom_id = r.atom_id JOIN sync_known k ON k.ref = b.id AND k.confirmed WHERE r.id = %s AND b.atom_id = %s "
        "AND coalesce(b.origin_n, b.n) = %s LIMIT 1", (rev_id, atom_id, base)).fetchone()
    there = canon.content_hash(cards.filled(_text_there(conn, Ids(conn, remote.id, remote.crystal), atom_id, *text),
                                            record_out["payload"], record_out["home_removed"]))
    if there == own:
        hashes.pop(rev_id, None)
    else:
        hashes[rev_id] = there


def _sign_forwarded(conn, remote: Remote, transport, ids, body: dict, sign_as: str, *, agent: str) -> dict:
    """net-11: правка облачной записи уходит подписанной — над телом после outgoing.forwarded и Ids.outward, после
    них тело не меняет ничто, кроме одного: правка карточки, которую делает человек, уходит с теми происхождениями и
    тем названием, которые запишет сервер (cards.as_saved), и подпись покрывает записанный текст. Роль передаёт
    api.submit (author — набрал человек, agent — модель, иначе sender); основа — ревизия сервера с номером
    base_revision. Сервер без signatures — тело как есть."""
    from . import person_keys, text_signatures
    try:
        signing = server_state(transport)
    except SyncError:
        return body
    if not text_signatures.can_sign(signing) or not isinstance(body.get("proposals"), list):
        return body
    out = []
    for p in body["proposals"]:
        if isinstance(p, dict) and isinstance(p.get("record_id"), str) and isinstance(p.get("payload"), dict) \
                and not p.get("restore_revision") and type(p.get("base_revision")) is int:
            local = ids.record(p["record_id"])
            row = conn.execute("SELECT r.id, r.payload, r.origin_hash FROM atom_revision r "
                               "JOIN sync_known k ON k.ref = r.id AND k.confirmed "
                               "WHERE r.atom_id = %s AND coalesce(r.origin_n, r.n) = %s LIMIT 1",
                               (local or p["record_id"], p["base_revision"])).fetchone()
            payload = p["payload"]
            if row and agent.startswith(identity.PERSON_PREFIX) and cards.is_card(payload.get("kind"), payload):
                member = member_there(conn, remote, transport)
                if member is not None:
                    payload = cards.as_saved(payload, _text_there(conn, ids, local or p["record_id"], *row), member,
                                             cards.own_file(conn, ids.body_in(payload)))
            envelope = text_signatures.sign(
                conn, person_keys.HOME[0], record=p["record_id"],
                base=str(ids.revision_wire(row[0])) if row else None, as_=sign_as,
                text=text_signatures.text_key(conn, remote.crystal, payload, ids)) if row else None
            if envelope is not None:
                p = {**p, "payload": payload, "signature": envelope}
        out.append(p)
    return {**body, "proposals": out}


def _sign_lost(conn, remote: Remote, signing: dict, rev_id, atom_id, base: int, record_out: dict) -> dict | None:
    """Подпись потерянной сервером ревизии (net-11, строка 11): роль — моей прежней подписи, основа — ревизия
    сервера с номером base. signing — ответ GET /sync/state; сервер без signatures — None."""
    from . import person_keys, text_signatures
    from .sync_ids import Ids
    if not text_signatures.can_sign(signing):
        return None
    row = conn.execute("SELECT r.id FROM atom_revision r JOIN sync_known k ON k.ref = r.id AND k.confirmed "
                       "WHERE r.atom_id = %s AND coalesce(r.origin_n, r.n) = %s LIMIT 1", (atom_id, base)).fetchone()
    if row is None:
        return None
    ids = Ids(conn, remote.id, remote.crystal)
    return text_signatures.sign_revision(conn, person_keys.HOME[0], signing, revision=rev_id,
                                         record_wire=record_out["id"], base_wire=str(ids.revision_wire(row[0])),
                                         wire_body=record_out["payload"], ids=ids, crystal=remote.crystal)


def _drop_if_held(conn, remote: Remote, atom_id, rev_id, *, later: bool = False) -> bool:
    """Снять местную ревизию rev_id, если сервер держит её текст (ревизия записи с тем же content_hash, другим id,
    подтверждённая сервером), и применить отложенное заново; ответ — держит ли. Текст не теряется: он на сервере и в
    копии — ревизией сервера; её называют и вопросы версий, сделанных от rev_id (_began_from), и мой ответ «send»
    (_sent_as), и всё, что Каталист и человек построили на этом тексте (carried.instead). later — только если ревизия
    сервера пришла после rev_id: прежняя с тем же текстом не значит, что сервер получил эту. Триггеры неизменяемости
    выключаются только на эту транзакцию, как у purge."""
    # only the very same text: a revision whose fields did not leave (import path, outgoing.wire) is never dropped
    row = conn.execute("SELECT r.content_hash, r.n, coalesce(r.origin, r.id) FROM atom_revision r "
                       "JOIN atom a ON a.id = r.atom_id WHERE r.id = %s AND r.atom_id = %s AND a.crystal = %s",
                       (rev_id, atom_id, remote.crystal)).fetchone()
    held = conn.execute(
        "SELECT r.id, r.n, coalesce(r.origin, r.id) FROM atom_revision r JOIN sync_known k ON k.ref = r.id "
        "AND k.confirmed WHERE r.atom_id = %s AND r.content_hash = %s AND r.id <> %s AND r.n > %s "
        "ORDER BY r.n DESC LIMIT 1", (atom_id, row[0], rev_id, row[1] if later else 0)).fetchone() if row else None
    if held is None:
        return False
    tables = ("atom_revision", "source", "revision_verbatim", "atom_about", "atom_derived", "review_item",
              "verification")
    from . import carried, search
    try:
        with conn.transaction():
            _sent_as(conn, remote, rev_id, held[2])
            for table in tables:
                conn.execute(f"ALTER TABLE {table} DISABLE TRIGGER USER")
            conn.execute("SELECT 1 FROM atom WHERE id = %s FOR NO KEY UPDATE", (atom_id,))
            carried.instead(conn, atom_id, (rev_id, row[1]), held[:2])
            conn.execute(
                "UPDATE review_item SET details = details || CASE WHEN details ? 'base_revision_id' "
                "THEN jsonb_build_object('base_revision_id', %(held)s::text, 'base_revision', %(held_n)s::int) "
                "ELSE jsonb_build_object('base_revision', %(held_n)s::int) END "
                "WHERE record_id = %(a)s AND reason = 'divergence' AND CASE WHEN details ? 'base_revision_id' "
                "THEN details->>'base_revision_id' IN (%(rev)s::text, %(wire)s::text) "
                "ELSE details->>'base_revision' = %(n)s::text END",
                {"held": held[0], "held_n": held[1], "a": atom_id, "rev": rev_id, "wire": row[2], "n": row[1]})
            conn.execute("DELETE FROM verification WHERE review_item_id IN (SELECT id FROM review_item "
                         "WHERE atom_revision_id = %s)", (rev_id,))
            conn.execute("DELETE FROM review_item WHERE atom_revision_id = %s", (rev_id,))
            for table, column in (("source", "atom_revision_id"), ("revision_verbatim", "revision_id"),
                                  ("atom_about", "revision_id"), ("atom_derived", "revision_id"),
                                  ("atom_property", "revision_id"), ("embedding", "revision_id")):
                conn.execute(f"DELETE FROM {table} WHERE {column} = %s", (rev_id,))
            conn.execute("DELETE FROM sync_known WHERE ref = %s", (rev_id,))
            conn.execute("DELETE FROM atom_revision WHERE id = %s", (rev_id,))
            for table in tables:
                conn.execute(f"ALTER TABLE {table} ENABLE TRIGGER USER")
            with applying(conn, remote.crystal):
                records._refresh(conn, "atom", atom_id)
                search.refresh_record(conn, "atom", atom_id)
    except psycopg.errors.IntegrityError:
        # what still points at it cannot point at the other one (the same text was split twice): both stay here
        log.warning("the lost text %s of atm:%s stays beside the one of the server", rev_id, atom_id, exc_info=True)
        return True
    retry_parked(conn, get(conn, remote.name))
    return True


def settle(conn: psycopg.Connection, remote: Remote) -> str:
    """Состояние связи после удачного обмена: in_sync — копия полная; partial — получено всё, но копия неполная
    (отложенные документы, …): причина — в sync_error. Ошибки обмена ставят свои состояния сами."""
    gaps = _gaps(conn, remote)
    state = "partial" if gaps else "in_sync"
    conn.execute("UPDATE remote SET sync_state = %s, sync_error = %s WHERE id = %s",
                 (state, "; ".join(gaps)[:2000] or None, remote.id))
    remote.state = state
    return state


def summary(conn: psycopg.Connection, crystal) -> dict | None:
    """Поля подключённого кристалла для GET /crystals: роль, состояние, неотправленные, отклонённые, расхождения."""
    remote = by_crystal(conn, crystal)
    if remote is None:
        return None
    visible = rejected_visible = ""
    rejected_params: tuple = (remote.id,)
    if visibility.current() is not None:
        visible = f" AND {visibility.sql('a')}"
        # A refused unit can mix visible and hidden records. Check each id in its current crystal.
        rejected_visible = f" AND EXISTS (SELECT 1 FROM atom a WHERE a.id = r AND a.crystal = %s{visible})"
        rejected_params += (crystal,)
    unsent = conn.execute("SELECT count(*) FROM atom a WHERE a.crystal = %s AND NOT EXISTS "
                          f"(SELECT 1 FROM sync_known k WHERE k.ref = a.id) AND NOT {_withdrawn('a')}{visible}",
                          (crystal,)).fetchone()[0]
    rejected = conn.execute(
        "SELECT count(DISTINCT r) FROM sync_outbox o, unnest(o.records) r WHERE o.remote = %s AND o.state = 'rejected' "
        "AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = r) AND NOT EXISTS (SELECT 1 FROM sync_outbox n "
        f"WHERE n.remote = o.remote AND r = ANY(n.records) AND n.created_at > o.created_at){rejected_visible}",
        rejected_params).fetchone()[0]
    diverged = conn.execute(
        "SELECT count(DISTINCT i.record_id) FROM review_item i JOIN atom a ON a.id = i.record_id "
        f"WHERE a.crystal = %s AND i.reason = 'divergence' AND i.state IN ('queued', 'claimed'){visible}",
        (crystal,)).fetchone()[0]
    parked = conn.execute("SELECT count(*) FROM sync_parked WHERE remote = %s", (remote.id,)).fetchone()[0]
    reasons = [{"reason": r, "count": c} for r, c in conn.execute(
        "SELECT reason, count(*) FROM sync_parked WHERE remote = %s GROUP BY reason ORDER BY count(*) DESC, reason "
        "LIMIT 5", (remote.id,)).fetchall()]
    # записи, которым чего-то не хватает: запись отложенного документа (у ревизии, связи, пункта — их запись)
    incomplete = [r[0] for r in conn.execute(
        "SELECT DISTINCT coalesce(doc->>'record', doc->>'src', CASE WHEN kind = 'record' THEN ref END) AS rec "
        "FROM sync_parked WHERE remote = %s AND coalesce(doc->>'record', doc->>'src', CASE WHEN kind = 'record' "
        "THEN ref END) IS NOT NULL ORDER BY rec LIMIT 50", (remote.id,)).fetchall()]
    row = conn.execute("SELECT synced_at, sync_error, member, token_id, cursor, journal_end FROM remote "
                       "WHERE id = %s", (remote.id,)).fetchone()
    # a read that stopped before the end of the server's journal its last page named (the first exchange, a long
    # one broken off): how far it is; it goes on from that page
    # only while the crystal is synchronised: one switched off reads nothing (exchange-r4-7)
    reading = {"done": row[4], "of": row[5]} if remote.sync and row[5] and row[4] < row[5] else None
    return {"name": remote.name, "url": remote.url, "role": remote.role, "sync": remote.sync,
            "busy": remote.name in BUSY, "member": str(row[2]) if row[2] else None,
            "device": str(row[3]) if row[3] else None,
            "state": remote.state, "error": row[1], "unsent": unsent, "rejected": rejected, "diverged": diverged, "parked": parked,
            "parked_reasons": reasons, "incomplete": [f"atm:{_local_record(conn, remote, r)}" for r in incomplete],
            "reading": reading,
            "needs_update": needs_update([r["reason"] for r in reasons]),
            # revisions and whole records the server lost: «есть только у вас», sent again only on request
            "lost": len(lost_revisions(conn, remote)) + len(lost_records(conn, remote)) +
            len(lost_links(conn, remote)),
            "synced_at": row[0].isoformat() if row[0] else None, "team": _team_state(conn, crystal),
            "key": _key_note(conn, crystal)}


def _key_note(conn: psycopg.Connection, crystal) -> str | None:
    """What the login by key met (net-10): restored — the server waits for its administrator; closed — no more tries."""
    from . import key_join
    return key_join.noted(conn, crystal)


def _team_state(conn: psycopg.Connection, crystal) -> dict | None:
    from . import team_state
    return team_state.read(conn, crystal)


# --- включение, выключение, публикация ---

def enable(conn: psycopg.Connection, name: str, transport: Transport | None = None, *, store=None) -> dict:
    """Включить синхронизацию: база и кристалл — из /sync/state сервера; в своей базе — кристалл с id кристалла
    сервера (имя — как на сервере, при совпадении с другим — с номером); затем порции с начала журнала."""
    transport = transport or transport_for(conn, name)
    crystal = attach(conn, name, transport)
    return {"name": name, "crystal": str(crystal), **pull(conn, name, transport, store=store)}


def attach(conn: psycopg.Connection, name: str, transport: Transport | None = None, *, brief: bool = False) -> uuid.UUID:
    """Первая часть включения: база и кристалл — из /sync/state сервера; в своей базе — кристалл с id кристалла
    сервера (имя — crystal_name подключения, при совпадении с другим — с номером). Записи не скачиваются: их приносит
    обмен (pull). Так кристалл виден в списке сразу после подключения, пока идёт первый обмен."""
    from . import crystals

    transport = transport or transport_for(conn, name)
    remote = get(conn, name)
    state = server_state(transport)
    base, crystal = _uuid(state.get("base"), "base"), _uuid(state.get("crystal"), "crystal")
    if remote.base is not None and remote.base != base:
        set_state(conn, remote.id, "other_server", "the server has another base")
        raise SyncError("the server has another base: it was rebuilt or this is another server — connect again",
                        state="other_server", code="other_server")
    if remote.crystal is not None and remote.crystal != crystal:
        raise SyncError("the server names another crystal than the one connected", code="other_server")
    exists = conn.execute("SELECT 1 FROM crystal WHERE id = %s", (crystal,)).fetchone() is not None
    if exists and not (remote.base is not None and remote.base == base and remote.crystal == crystal):
        # последняя защита (remote.taken проверяет до траты кода): кристалл с этим id здесь уже есть, и это не копия
        # этого подключения (своя база сервера, записанная при её создании) — основной, личный или чужая копия.
        # Взять его значило бы отправить его записи этому серверу первым же обменом
        set_state(conn, remote.id, "conflict", "the server names a crystal of this device: refused")
        raise SyncError(f"the server names the crystal {crystal}, which is a crystal of this device and not this "
                        "connection's copy: refused, nothing is sent", code="crystal_taken", status=409)
    label = conn.execute("SELECT crystal_name FROM remote WHERE id = %s", (remote.id,)).fetchone()[0] or name
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (crystals.CRYSTALS_LOCK,))
        if conn.execute("SELECT 1 FROM crystal WHERE id = %s", (crystal,)).fetchone() is None:
            wanted = crystals.check_name(label[:crystals.NAME_MAX])
            final, n = wanted, 1
            while True:
                try:
                    crystals._free(conn, final)
                    break
                except crystals.CrystalError:
                    n += 1
                    final = f"{wanted[:crystals.NAME_MAX - 6]} ({n})"
            conn.execute("INSERT INTO crystal (id, name) VALUES (%s, %s)", (crystal, final))
        # brief («кратко», net-9): the crystal is set up without a copy, so no exchange takes it (far-5). A new
        # connection has read nothing yet: until its first exchange ends the reading is not complete (net-11)
        conn.execute("UPDATE remote SET base = %s, crystal = %s, sync = %s, sync_state = NULL, sync_error = NULL, "
                     "complete = complete AND cursor > 0, role = coalesce(%s, role) WHERE id = %s",
                     (base, crystal, not brief, state.get("role"), remote.id))
        mirror(conn, remote.id)
        # what the server can do: a crystal kept in brief has no exchange that would read it later (far-0)
        remember_features(conn, crystal, state)
    return crystal


def mirror(conn: psycopg.Connection, remote_id) -> None:
    """The crystal row of a copy names the cloud crystal it follows (0059): it travels in a backup, the remote row
    with its token does not — after a restore the copy is guarded and can be connected again (remote.adopt)."""
    # own keys are added to the former ones (net-8): owner and moved_n of others stay; left is taken away as before;
    # owner changes only to a new known value, an empty one never erases it
    conn.execute("UPDATE crystal c SET mirror = (coalesce(c.mirror, '{}'::jsonb) - 'left') || jsonb_build_object("
                 "'url', r.url, 'base', r.base, 'name', r.crystal_name) || CASE WHEN r.about->'owner'->>'uid' "
                 "IS NOT NULL THEN jsonb_build_object('owner', r.about->'owner'->>'uid') ELSE '{}'::jsonb END "
                 "FROM remote r WHERE r.id = %s AND c.id = r.crystal", (remote_id,))


def _unsent(conn, remote: Remote) -> tuple[list[uuid.UUID], list[uuid.UUID]]:
    atoms = [r[0] for r in conn.execute("SELECT a.id FROM atom a WHERE a.crystal = %s AND NOT EXISTS "
                                        "(SELECT 1 FROM sync_known k WHERE k.ref = a.id) ORDER BY a.id",
                                        (remote.crystal,)).fetchall()]
    links = [r[0] for r in conn.execute(
        "SELECT l.id FROM link l JOIN atom a ON a.id = l.src_atom WHERE a.crystal = %s AND l.retired_at IS NULL "
        "AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = l.id) ORDER BY l.id", (remote.crystal,)).fetchall()]
    return atoms, links


def _cloud(conn, crystal) -> bool:
    # a copy is a crystal with a connection row (a left former copy, mirror without one, is personal again)
    return conn.execute("SELECT EXISTS (SELECT 1 FROM remote r WHERE r.crystal = c.id) "
                        "FROM crystal c WHERE c.id = %s", (crystal,)).fetchone() in (None, (True,))


def home_of(conn: psycopg.Connection, source) -> uuid.UUID | None:
    """The personal crystal a record published from source goes back to: source itself, or the crystal it was merged
    into (crystal.merged_into, followed to an active crystal), else the main crystal (review life-3: no record is ever
    deleted for want of a home). None — source is a cloud crystal (the record was not published from home)."""
    if source is None or _cloud(conn, source):
        return None
    seen, at = set(), source
    while at is not None and at not in seen:
        seen.add(at)
        row = conn.execute("SELECT retired_at IS NULL, merged_into FROM crystal WHERE id = %s", (at,)).fetchone()
        if row is None:
            break
        if row[0]:
            return at if not _cloud(conn, at) else conn.execute("SELECT amemo_main_crystal()").fetchone()[0]
        at = row[1]
    return conn.execute("SELECT amemo_main_crystal()").fetchone()[0]


# own rows of a crystal that carry the wire id of a record of the cloud crystal: the unique index atom_crystal_origin
# would refuse the record's return home
_TWIN_AT_HOME = ("SELECT o.id FROM atom o, atom a WHERE a.id = %(a)s AND o.crystal = %(t)s AND o.id <> a.id "
                 "AND coalesce(o.origin, o.id) = coalesce(a.origin, a.id)")


def go_home(conn: psycopg.Connection, atom_id, target, cloud, *, agent: str, reason: str) -> tuple[bool, str | None]:
    """Move a record of the cloud crystal back to its personal crystal target, in its own savepoint: (moved, note).
    A key the record holds that is taken in target is left off the returning row (the body keeps it), with a note
    (review life-5, exchange-11, -12): it stops nothing. The record lies in its own folder again (folders.come_home)."""
    note = None
    with conn.transaction():
        key = conn.execute("SELECT key FROM atom WHERE id = %s AND crystal = %s", (atom_id, cloud)).fetchone()
        if key is None:
            return False, None
        for (other,) in conn.execute(_TWIN_AT_HOME, {"a": atom_id, "t": target}).fetchall():
            # an own row of target already carries this record's wire id (an own bundle imported beside the published
            # record, fixes-storage-1): both texts stay, the imported one as an own record of its own
            conn.execute("UPDATE atom SET origin = NULL WHERE id = %s", (other,))
            conn.execute("DELETE FROM version_pair WHERE mine = %s AND crystal = %s", (other, cloud))
            note = (f"atm:{atom_id}: its home crystal already holds an imported copy of it, atm:{other} — both texts "
                    "stay there as two records")
        if key[0] is not None and conn.execute("SELECT 1 FROM atom WHERE crystal = %s AND key = %s AND id <> %s",
                                               (target, key[0], atom_id)).fetchone():
            conn.execute("UPDATE atom SET key = NULL WHERE id = %s", (atom_id,))
            note = "; ".join(filter(None, [note, (
                f"atm:{atom_id}: the key {key[0]} is taken in its home crystal — the record came back without "
                "it (its text keeps it)")]))
        conn.execute("UPDATE atom SET crystal = %s WHERE id = %s AND crystal = %s", (target, atom_id, cloud))
        conn.execute("INSERT INTO crystal_log (agent, action, crystal, source, atom_id, detail) "
                     "VALUES (%s, 'move', %s, %s, %s, %s)", (agent, target, cloud, atom_id, Jsonb({"reason": reason})))
        folders.come_home(conn, [atom_id], cloud, agent=agent)
    return True, note


def homes(conn: psycopg.Connection, remote: Remote) -> dict:
    """Records of the copy that were published from a personal crystal: record → the crystal it goes back to (the
    newest move into the cloud crystal, crystal_log; home_of follows a merged crystal). A move from another copy does
    not count."""
    out = {}
    for atom_id, source in conn.execute(
            "SELECT DISTINCT ON (l.atom_id) l.atom_id, l.source FROM crystal_log l "
            "JOIN atom a ON a.id = l.atom_id AND a.crystal = %(c)s WHERE l.crystal = %(c)s "
            "AND l.action IN ('move', 'merge') AND l.source IS NOT NULL ORDER BY l.atom_id, l.at DESC, l.id DESC",
            {"c": remote.crystal}).fetchall():
        target = home_of(conn, source)
        if target is not None:
            out[atom_id] = target
    return out


def disable(conn: psycopg.Connection, name: str, *, confirm: bool, move_to=None, agent: str,
            home: bool = True) -> dict:
    """Выключить синхронизацию и удалить локальную копию. С home (по умолчанию) записи, опубликованные из личного
    кристалла, возвращаются туда с тем же id и всей историей (спецификация версий: «каждый идёт дальше сам»).
    Остальные неотправленные записи — перенести в личный кристалл move_to (иначе отказ unsent_records: их сначала
    отправляют обменом); неотправленные связи известных серверу записей перенести нельзя — отказ unsent_links. Без
    confirm — отказ confirm_required со сводкой того, что удалится."""
    from . import crystals

    remote = get(conn, name)
    if remote.state not in STOPPED and \
            conn.execute("SELECT 1 FROM sync_outbox WHERE remote = %s AND state = 'sent'", (remote.id,)).fetchone():
        # сервер, может быть, уже принял эти записи: перенос их в личный кристалл развёл бы копию с сервером
        raise SyncError(f"records of {name} were sent and the server has not answered yet: exchange first",
                        code="in_flight", status=409)
    atoms, links = _unsent(conn, remote)
    going_home = homes(conn, remote) if home else {}
    atoms = [a for a in atoms if a not in going_home]
    if atoms and move_to is None:
        raise SyncError(f"{len(atoms)} records of {name} are not sent: exchange first, or move them to a personal "
                        "crystal (move_to)", code="unsent_records", status=409)
    if move_to is not None:
        move_to = crystals.as_id(move_to)
        if by_crystal(conn, move_to) is not None:
            raise SyncError("move_to: a personal crystal is required", code="bad_request", status=400)
        crystals.require_active(conn, move_to)
    moving = set(atoms) | set(going_home)
    stuck = [link for link in links if conn.execute("SELECT src_atom FROM link WHERE id = %s",
                                                    (link,)).fetchone()[0] not in moving]
    if stuck:
        raise SyncError(f"{len(stuck)} links of records already on the server are not sent: exchange first",
                        code="unsent_links", status=409)
    if not confirm:
        count = conn.execute("SELECT count(*) FROM atom WHERE crystal = %s", (remote.crystal,)).fetchone()[0]
        raise SyncError(f"turning synchronisation off removes the local copy of {name} ({count} records, "
                        f"{len(atoms)} of them moved to the personal crystal, {len(going_home)} go back to the "
                        "crystals they were published from): confirm", code="confirm_required", status=400)
    moved = []
    if atoms:
        with local_writes(conn):
            moved = crystals.move(conn, move_to, [f"atm:{a}" for a in atoms], agent=agent)
            # единицы вынесенных записей больше не уходят (обмен остановлен — ответа на ушедшие не будет; сервер,
            # если принял, хранит своё); их текст теперь — в личном кристалле
            conn.execute("UPDATE sync_outbox SET state = 'rejected', answered_at = now(), reason = %s "
                         "WHERE remote = %s AND state IN ('unsent', 'sent') AND records && %s::uuid[]",
                         (Jsonb(_local_report("withdrawn", "moved to a personal crystal when synchronisation was "
                                                           "turned off")), remote.id, atoms))
    notes: list[str] = []
    kept = purge(conn, remote, expect_unsent=set(), home=going_home, agent=agent, notes=notes)
    return {"name": name, "moved": len([m for m in moved if m.get("moved")]), "home": len(going_home), "kept": kept,
            "sync": False, **({"notes": notes} if notes else {})}


# a revision r of record a (cloud crystal of remote %(r)s) whose text another connected crystal holds under the same
# wire id: the record and the content hash the server speaks (origin_hash, else content_hash) are equal
_HELD_ELSEWHERE = ("EXISTS (SELECT 1 FROM atom a2 JOIN remote o ON o.crystal = a2.crystal AND o.id <> %(r)s "
                   "JOIN atom_revision r2 ON r2.atom_id = a2.id WHERE coalesce(a2.origin, a2.id) = coalesce(a.origin, "
                   "a.id) AND coalesce(r2.origin_hash, r2.content_hash) = coalesce(r.origin_hash, r.content_hash))")


def only_here(conn: psycopg.Connection, remote: Remote) -> set[uuid.UUID]:
    """Records a server knew whose copy here has a text no server has confirmed and no other connected crystal holds:
    turning the copy off keeps them (purge). After a server was made again from a bundle (remote.rebuild) these are the
    texts the new server lacks. The cards with a field only this copy has are among them."""
    return _cards_only_here(conn, remote) | {r[0] for r in conn.execute(
        "SELECT DISTINCT a.id FROM atom a JOIN atom_revision r ON r.atom_id = a.id WHERE a.crystal = %(c)s "
        "AND EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = a.id) "
        "AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = r.id AND k.confirmed) "
        f"AND NOT {_HELD_ELSEWHERE}", {"r": remote.id, "c": remote.crystal}).fetchall()}


def _cards_only_here(conn: psycopg.Connection, remote: Remote) -> set[uuid.UUID]:
    """Cards of the copy with a field no server has (_own_home): an abstract typed in a new card here."""
    from .sync_ids import Ids
    ids = Ids(conn, remote.id, remote.crystal)
    rows = conn.execute(
        "SELECT r.atom_id, r.id, r.payload, r.origin_hash FROM atom a JOIN atom_current c ON c.atom_id = a.id "
        "JOIN atom_revision r ON r.id = c.id WHERE a.crystal = %s AND a.kind = 'document' AND r.payload ? 'bib' "
        "AND EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = a.id) AND (r.origin_hash IS NOT NULL OR EXISTS "
        "(SELECT 1 FROM meta m WHERE m.key = 'card_home:' || a.id::text))",
        (remote.crystal,)).fetchall()
    return {row[0] for row in rows if _own_home(conn, ids, *row)}


PURGE_TABLES = ("atom", "atom_revision", "link", "changeset", "status_log", "folder_log", "atom_about",
                "atom_derived", "review_item", "verification", "revision_verbatim", "source", "crystal_log",
                "object", "object_version", "object_status", "atom_use")


def _places_go_home(conn: psycopg.Connection, object_id, leaving: set) -> None:
    """Строки объекта копии, которые ссылаются на его версии и держат его удаление (lit-3): места файлов и галочка
    «Для агентов» — до object_version. Живое место пути с тем же отпечатком идёт к объекту, который остаётся (личный
    объект — раньше), остальные места объекта уходят: место, которое держит личный объект, не трогается."""
    from . import objects

    conn.execute("DELETE FROM object_agents WHERE object_id = %s", (object_id,))
    for place_id, digest in conn.execute(
            "SELECT p.id, v.digest FROM object_place p JOIN object_version v ON v.object_id = p.object_id "
            "AND v.n = p.n WHERE p.object_id = %s AND p.kind = 'path' AND p.gone_at IS NULL ORDER BY p.id",
            (object_id,)).fetchall():
        heir = conn.execute(
            "SELECT object_id, n FROM object_version WHERE digest = %s AND NOT (object_id = ANY(%s)) "
            f"ORDER BY {objects.personal_first(conn)}, n DESC LIMIT 1", (digest, list(leaving))).fetchone()
        if heir is not None:
            conn.execute("UPDATE object_place SET object_id = %s, n = %s WHERE id = %s", (heir[0], heir[1], place_id))
    conn.execute("DELETE FROM object_place WHERE object_id = %s", (object_id,))


def purge(conn: psycopg.Connection, remote: Remote, *, expect_unsent: set | None = None, home: dict | None = None,
          agent: str = SYNC_AGENT, notes: list | None = None) -> int:
    """Удалить локальную копию кристалла одной транзакцией (только по явному выключению — disable). Триггеры
    пользователя неизменяемых таблиц выключаются на время этой транзакции и включаются в ней же: другие сессии ждут
    блокировки таблиц до её конца, другой путь удаления не появляется. Сначала — связи из командных записей и
    производное их ревизий; затем каждая запись — в своей точке сохранения: запись, на которую ссылается личная
    (связь, «о чём», «выведено из», редакция, молекула…), остаётся якорем со своими ревизиями. Пакеты и объекты
    удаляются, только если на них больше ничего не ссылается; текст файла — только если его digest не остался ни у
    одной версии (настройка amemo.text_forget — только на это удаление). Места файлов объектов копии уходят вместе с
    ними; живой путь, у которого есть личный объект с тем же отпечатком, переходит к нему (_places_go_home). Вернуть
    число оставшихся записей-якорей.

    Текст, которого нет на сервере, не удаляется никогда: после блокировок неотправленное считается заново (запись,
    появившаяся после проверки disable, — отказ unsent_records, всё откатывается), а запись, у которой есть ревизия,
    не подтверждённая сервером (ранняя отклонённая, известная до переподключения), остаётся целиком, как якорь; так же
    карточка с полем, которое есть только в этой копии (_cards_only_here).

    home — запись → личный кристалл: такие записи сначала возвращаются туда (тот же id, все ревизии, связи из них,
    пункты очереди и своя папка) и не удаляются; связь из такой записи на удаляемую запись копии оставляет ту якорем."""
    crystal = remote.crystal
    with conn.transaction():
        if home:
            # the records go back to their own folders (go_home): the lock of the folders stands before every other
            # one (amemo/folders.py), so a renaming of a folder and this removal do not wait for each other in a ring
            folders._lock_folders(conn, exclusive=False)
        # the row of the connection first, then the tables, as apply_batch does: an exchange that is writing a page ends
        # before, the next one finds sync = false, and neither waits for the other in a ring (read-20 brief-0)
        conn.execute("SELECT 1 FROM remote WHERE id = %s FOR NO KEY UPDATE", (remote.id,))
        for table in PURGE_TABLES:
            conn.execute(f"ALTER TABLE {table} DISABLE TRIGGER USER")
        if home:
            conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
            for atom_id, target in sorted(home.items(), key=lambda pair: str(pair[0])):
                _, note = go_home(conn, atom_id, target, crystal, agent=agent,
                                  reason="synchronisation turned off: back home with its history")
                if note and notes is not None:
                    notes.append(note)
        atoms, links = _unsent(conn, remote)
        if expect_unsent is not None and (set(atoms) | set(links)) - expect_unsent:
            raise SyncError(f"new records of {remote.name} appeared while synchronisation was being turned off: "
                            "nothing is removed — try again", code="unsent_records", status=409)
        # a text another connected crystal holds under the same wire id is proven there (a server made again from a
        # bundle, remote.rebuild): it counts as confirmed
        conn.execute("UPDATE sync_known k SET confirmed = true FROM atom_revision r JOIN atom a ON a.id = r.atom_id "
                     f"WHERE k.ref = r.id AND k.remote = %(r)s AND NOT k.confirmed AND a.crystal = %(c)s AND {_HELD_ELSEWHERE}",
                     {"r": remote.id, "c": crystal})
        unconfirmed = {r[0] for r in conn.execute(
            "SELECT DISTINCT r.atom_id FROM atom_revision r JOIN atom a ON a.id = r.atom_id WHERE a.crystal = %s "
            "AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = r.id AND k.confirmed)", (crystal,)).fetchall()}
        unconfirmed |= _cards_only_here(conn, remote)
        team = [r[0] for r in conn.execute("SELECT id FROM atom WHERE crystal = %s ORDER BY id", (crystal,))
                if r[0] not in unconfirmed]
        revs = [r[0] for r in conn.execute("SELECT id FROM atom_revision WHERE atom_id = ANY(%s)", (team,))]
        changesets = {r[0] for r in conn.execute(
            "SELECT changeset_id FROM atom_revision WHERE id = ANY(%(r)s) UNION SELECT changeset_id FROM link "
            "WHERE src_atom = ANY(%(a)s) UNION SELECT retired_by FROM link WHERE src_atom = ANY(%(a)s) "
            "AND retired_by IS NOT NULL", {"r": revs, "a": team})}
        # только объекты копии: личный объект не удаляется, даже если командная запись на него ссылалась
        objects_ = {r[0] for r in conn.execute(
            "SELECT DISTINCT s.object_id FROM source s JOIN sync_object so ON so.object_id = s.object_id "
            "AND so.remote = %s WHERE s.atom_revision_id = ANY(%s)", (remote.id, revs))}
        # 1. связи из командных записей и производное командных ревизий (проекции, редакции, поиск, векторы):
        #    после этого записи копии ссылаются друг на друга только через источник (edition_id) — его разбирают
        #    повторные проходы ниже. Личные связи и личные проекции на командные записи не трогаются.
        conn.execute("DELETE FROM link WHERE src_atom = ANY(%s) AND EXISTS (SELECT 1 FROM sync_known k "
                     "WHERE k.ref = link.id AND k.confirmed)", (team,))
        for table, column in (("atom_about", "revision_id"), ("atom_derived", "revision_id"),
                              ("atom_property", "revision_id")):
            conn.execute(f"DELETE FROM {table} WHERE {column} = ANY(%s)", (revs,))
        conn.execute("DELETE FROM edition WHERE atom_id = ANY(%s)", (team,))
        for table in ("search_document", "search_code", "record_name"):
            conn.execute(f"DELETE FROM {table} WHERE record_id = ANY(%s)", (team,))
        conn.execute("DELETE FROM embedding WHERE revision_id = ANY(%s)", (revs,))
        for table in ("atom_use", "retrieval_item"):
            conn.execute(f"DELETE FROM {table} WHERE atom_id = ANY(%s)", (team,))
        # 2. каждая запись — в своей точке сохранения; проходы повторяются, пока что-то удаляется
        left = list(team)
        while left:
            kept_now = []
            for atom_id in left:
                try:
                    with conn.transaction():
                        rs = [r[0] for r in conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s",
                                                         (atom_id,))]
                        conn.execute("DELETE FROM source WHERE atom_revision_id = ANY(%s)", (rs,))
                        conn.execute("DELETE FROM revision_verbatim WHERE revision_id = ANY(%s)", (rs,))
                        conn.execute("DELETE FROM verification WHERE review_item_id IN (SELECT id FROM review_item "
                                     "WHERE record_id = %s)", (atom_id,))
                        conn.execute("DELETE FROM review_item WHERE record_id = %s", (atom_id,))
                        conn.execute("DELETE FROM status_log WHERE record_id = %s", (atom_id,))
                        conn.execute("DELETE FROM folder_log WHERE record_id = %s", (atom_id,))
                        conn.execute("DELETE FROM crystal_log WHERE atom_id = %s", (atom_id,))
                        conn.execute("DELETE FROM meta WHERE key = %s", (_own_home_key(atom_id),))
                        conn.execute("DELETE FROM atom_revision WHERE atom_id = %s", (atom_id,))
                        conn.execute("DELETE FROM atom WHERE id = %s", (atom_id,))
                except psycopg.errors.IntegrityError:
                    kept_now.append(atom_id)       # на запись ещё ссылаются: личная запись — якорь
            if len(kept_now) == len(left):
                break
            left = kept_now
        kept = len(left) + len(unconfirmed)
        # 3. якоря остаются целыми: их проекции и поиск строятся заново из их ревизий
        from . import search
        for atom_id in left:
            for rev_id, body in conn.execute("SELECT id, payload FROM atom_revision WHERE atom_id = %s",
                                             (atom_id,)).fetchall():
                records._project_atom(conn, rev_id, body)
            records._refresh(conn, "atom", atom_id)
            search.refresh_record(conn, "atom", atom_id)
        for cs in sorted(changesets):
            try:
                with conn.transaction():
                    conn.execute("DELETE FROM changeset WHERE id = %s", (cs,))
            except psycopg.errors.IntegrityError:
                pass
        for object_id in sorted(objects_):
            try:
                with conn.transaction():
                    _places_go_home(conn, object_id, objects_)
                    conn.execute("DELETE FROM sync_object WHERE object_id = %s AND remote = %s",
                                 (object_id, remote.id))
                    conn.execute("DELETE FROM object_status WHERE object_id = %s", (object_id,))
                    # the copy row of the leaving object (lit-10a) goes before its versions: its bytes are no
                    # longer the copy of any version here
                    if conn.execute("SELECT to_regclass('object_copy')").fetchone()[0] is not None:
                        conn.execute("DELETE FROM object_copy WHERE layout = 'object' AND object_id = %s",
                                     (object_id,))
                    conn.execute("DELETE FROM object_version WHERE object_id = %s", (object_id,))
                    conn.execute("DELETE FROM object WHERE id = %s", (object_id,))
            except psycopg.errors.IntegrityError:
                pass
        # текст страниц — не кэш (0070, amemo_text_guard): с копией уходит только текст, у отпечатка которого не
        # осталось ни одной версии; настройка включена только на это удаление
        conn.execute("SELECT set_config('amemo.text_forget', 'on', true)")
        conn.execute("DELETE FROM object_text t WHERE NOT EXISTS (SELECT 1 FROM object_version v "
                     "WHERE v.digest = t.digest)")
        conn.execute("SELECT set_config('amemo.text_forget', 'off', true)")
        # what this server once confirmed and stays here (anchors, texts it lost) stays known but unconfirmed, as
        # remote.adopt leaves a restored copy: the next full read confirms what the server has, the rest is «only
        # yours» and goes back only by resend_lost, never as new (review life-8, exchange-9)
        conn.execute(
            "DELETE FROM sync_known k WHERE k.remote = %(r)s AND NOT EXISTS (SELECT 1 FROM atom a WHERE a.id = k.ref "
            "AND a.crystal = %(c)s) AND NOT EXISTS (SELECT 1 FROM atom_revision v JOIN atom a ON a.id = v.atom_id "
            "WHERE v.id = k.ref AND a.crystal = %(c)s) AND NOT EXISTS (SELECT 1 FROM link l JOIN atom a "
            "ON a.id = l.src_atom WHERE l.id = k.ref AND a.crystal = %(c)s)", {"r": remote.id, "c": crystal})
        conn.execute("UPDATE sync_known SET confirmed = false, seq = NULL WHERE remote = %s", (remote.id,))
        conn.execute("DELETE FROM sync_outbox WHERE remote = %s", (remote.id,))
        conn.execute("DELETE FROM sync_parked WHERE remote = %s", (remote.id,))
        conn.execute("DELETE FROM sync_fetch WHERE remote = %s", (remote.id,))
        # what this computer knew of the files of the crystal goes with its copy (lit-29)
        conn.execute("DELETE FROM cloud_file WHERE remote = %s", (remote.id,))
        conn.execute("UPDATE remote SET sync = false, cursor = 0, cursor_mark = NULL, sync_state = NULL, "
                     "sync_error = NULL, retry = false, complete = false, journal_end = NULL WHERE id = %s",
                     (remote.id,))
        for table in PURGE_TABLES:
            conn.execute(f"ALTER TABLE {table} ENABLE TRIGGER USER")
    return kept


def _refuse_other_cloud(conn, name: str, start, crystal) -> None:
    """A record of another cloud crystal is never moved out of it by publishing (net-2): its own version is
    published instead, and both crystals keep their row."""
    from .versions import family
    away = family.other_cloud_of(conn, start, crystal)
    if away:
        raise SyncError(f"{', '.join(f'atm:{a}' for a in away[:5])} lies in another cloud crystal: publish your own "
                        f"version of it to {name}", code="cloud_elsewhere", status=409)


# where the links of a record lead, for the chain of a publication and of its preview: a machine link that rests while
# its end is put away or refuted takes nothing along
_SHOWN_ENDS = ("SELECT l.dst_atom FROM link l WHERE l.src_atom = %s AND l.retired_at IS NULL "
               f"AND {link_review.shown_sql()}")


def publish(conn: psycopg.Connection, name: str, refs: list[str], *, with_links: bool, agent: str,
            digest: str | None = None, transport: Transport | None = None, store=None, mark: bool = True,
            files: dict | None = None) -> dict:
    """Опубликовать личные записи в командный кристалл: та же запись (id, ревизии, автор) переходит в кристалл и при
    обмене уходит на сервер как новая. Записи, на которые она ссылается (связи из неё, «о чём», «выведено из»), из
    личных кристаллов: без with_links — отказ chain_required со списком; с with_links — переходят вместе, кроме
    записей о человеке (их не публикуют: ссылка на них — отказ person_in_chain). Вернуть, что перенесено.

    Что уходит, решает amemo.outgoing, как и для предпросмотра: личная запись, запись о человеке и метка <private>
    не публикуются и выбранные прямо (отказ 409 с кодом outgoing). Своя запись остаётся как есть (путь импорта,
    автор, проверки источников, связи): иным уходит только тело на проводе (outgoing.wire, sync.push). Папка — своя:
    в облачный кристалл запись приходит без неё, и она возвращается вместе с записью (crystals._carry). digest —
    отпечаток предпросмотра (publish_preview: digest или digest_with_links), обязателен: другой — отказ
    version_moved. Цепочка, тела, отпечаток и всё, что проверит отправка (файлы, связи), считаются под блокировкой
    записей в той же транзакции, что и перенос: правка в другом окне ждёт её конца или отказывает публикации, и отказ
    оставляет всё как было. files — {отпечаток: да или нет} (lit-29): уходят ли байты файла; выбор пишется в
    cloud_file.send в этой же транзакции, и отправка читает его оттуда, даже после перезапуска службы. Не названный
    отпечаток уходит с байтами, как раньше; предпросмотр с тем же files даёт тот же digest."""
    from . import card_sync, crystals, outgoing
    from .versions import family

    from .sync_ids import held
    if files is not None and (not isinstance(files, dict) or not all(
            isinstance(k, str) and DIGEST.fullmatch(k) and isinstance(v, bool) for k, v in files.items())):
        raise SyncError("files: {sha256:<64 hex>: true or false}", code="bad_request", status=400)

    if not isinstance(digest, str) or not digest:
        raise SyncError("publishing needs the digest of its preview (publish_preview: digest or digest_with_links): "
                        "look at what leaves first", code=outgoing.MOVED, status=409)
    remote = get(conn, name)
    if not remote.sync:
        raise SyncError(f"synchronisation of {name} is off: turn it on first", code="sync_off", status=409)
    if remote.state not in STOPPED:
        # pull first: the server may already hold one of these records (uploaded as a bundle, published from another
        # computer). Without a connection publishing still works; a collision is then settled when the record
        # arrives (_Apply._move_back)
        try:
            pull(conn, name, transport or transport_for(conn, name))
        except SyncError as e:
            if e.state != "offline":
                raise
        remote = get(conn, name)
    start = {records.resolve(conn, ref)[1] for ref in refs}
    with local_writes(conn):
        # one lock for the chain, the bodies, the digest and the move (review outgoing-3): an edit saved between the
        # preview and the click changes the digest and is refused here; one saved after waits for this transaction
        records._lock_many(conn, [("atom", a) for a in sorted(start, key=str)])
        _refuse_other_cloud(conn, name, start, remote.crystal)
        there = sorted(held(conn, remote.crystal, start), key=str)
        if there:
            raise SyncError(f"the crystal {name} already has a version of "
                            f"{', '.join(f'atm:{a}' for a in there[:5])}: compare the versions and send yours "
                            "instead of publishing", code="version_there", status=409)
        # own cards, chosen or cited, leave as copies and stay at home whole (10.8)
        documents: set[uuid.UUID] = cards.card_ids(conn, start)
        chosen = set(start) - documents
        frontier = list(chosen)
        chain: set[uuid.UUID] = set()
        while frontier:
            atom_id = frontier.pop()
            targets = {r[0] for r in conn.execute(_SHOWN_ENDS, (atom_id,))}
            body = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom_id,)).fetchone()
            for ref in body_refs(body[0]) if body else []:          # about, derived_from, edition_of, проект, редакции
                if ref.startswith(("atm:", "ent:")) and _safe_uuid(ref[4:]) is not None:
                    targets.add(_safe_uuid(ref[4:]))
            published = held(conn, remote.crystal, targets - chosen)
            cited_cards = cards.card_ids(conn, targets - chosen - set(published))
            # a record of another cloud crystal never leaves it by a link (net-2): only a link the crystal holds goes
            away = set(family.other_cloud_of(conn, targets - chosen - set(published), remote.crystal))
            for t in targets:
                home = conn.execute("SELECT crystal, kind FROM atom WHERE id = %s", (t,)).fetchone()
                if home is None or t in chosen or t in published or t in away:
                    continue                  # in the cloud crystal or its version is there: counts as published
                if t in cited_cards:
                    documents.add(t)          # a copy leaves, the own card stays at home
                    continue
                if not with_links:
                    chain.add(t)
                    continue
                if home[1] == "person":
                    raise SyncError(f"atm:{t} is a record about a person: it is not published — remove the "
                                    "reference first", code="person_in_chain", status=409)
                records._lock(conn, "atom", t)
                chosen.add(t)
                frontier.append(t)
        if chain:
            raise SyncError(f"the records refer to {len(chain)} personal records: publish the chain (with_links) or "
                            f"remove the references: {', '.join(f'atm:{c}' for c in sorted(chain))}",
                            code="chain_required", status=409)
        crystals.refuse_kinds(conn, chosen, remote.crystal)
        # one work from two computers (lit-32): an own card whose work the cloud crystal holds already gets no copy;
        # it becomes a pair with that card, and the records cite it by that card's id (sync_ids.held)
        documents -= card_sync.meet_all(conn, remote.crystal, documents)
        files = file_choice(conn, remote, chosen | documents, files)
        leaving = outgoing.batch(conn, sorted(chosen), crystal=remote.crystal, documents=documents, files=files)
        try:
            outgoing.require_allowed(leaving["items"])
            outgoing.require_digest(digest, leaving["items"])
        except outgoing.Refused as e:
            raise SyncError(str(e), code=e.code, status=409) from None
        # the mark (net-2): a record that is a version of rows of other cloud crystals carries their marks, before
        # the move, in the same transaction; the server without the feature gets no field (its check would refuse
        # the unit), and an unticked box sends none: marks left from an earlier publishing are cleared, never sent.
        # Its pairs with those crystals sleep while it lies here
        from .versions import family
        marking = mark and server_has(conn, remote.crystal, "same")
        for a in sorted(chosen, key=str):
            marks = family.marks_for(conn, a, remote.crystal) if marking else []
            conn.execute("UPDATE atom SET same = %s WHERE id = %s AND same IS DISTINCT FROM %s",
                         (marks or None, a, marks or None))
        # файлы, на которые ссылаются текущие ревизии опубликованных записей (источники и вложения), публикуются
        # вместе с ними: человек сам выбрал эти записи и видел их имена. Уйдут только версии, на которые они
        # ссылаются (_unit_body), не другие версии объекта. Раньше копий карточек: их тела держат файл, и запись в
        # облачный кристалл без строки sync_object отказывает (records._check_closed)
        cited = sorted({uuid.UUID(o) for item in leaving["items"] for o in outgoing.objects_of(item["body"])}
                       | {r[0] for r in conn.execute(
                           "SELECT DISTINCT s.object_id FROM source s JOIN atom_current c ON c.id = s.atom_revision_id "
                           "WHERE c.atom_id = ANY(%s)", (sorted(chosen),)).fetchall()}, key=str)
        conn.execute("INSERT INTO sync_object (object_id, remote, origin) SELECT o.id, %s, 'local' FROM object o "
                     "WHERE o.id = ANY(%s) ON CONFLICT DO NOTHING", (remote.id, cited))
        # the choice of the files (lit-29), in this transaction: the sending reads it from cloud_file.send
        for chosen_digest, send in sorted((files or {}).items()):
            conn.execute("INSERT INTO cloud_file (remote, digest, send) SELECT %s, %s, %s WHERE EXISTS (SELECT 1 FROM "
                         "object_version v WHERE v.digest = %s AND v.object_id = ANY(%s)) ON CONFLICT (remote, digest) "
                         "DO UPDATE SET send = EXCLUDED.send", (remote.id, chosen_digest, send, chosen_digest, cited))
        # cards are not moved: each gets a copy in the cloud crystal and a pair (literature 10.8)
        copies = [cards.publish_copy(conn, remote.crystal, d, agent=agent) for d in sorted(documents, key=str)]
        moved = crystals.move(conn, remote.crystal, [f"atm:{a}" for a in sorted(chosen)], agent=agent)
        # everything the sending checks, before anything is final (review outgoing-8): a unit that would be refused
        # later refuses the publishing now, and the transaction leaves all as it was
        revisions = [r[0] for r in conn.execute("SELECT id FROM atom_current WHERE atom_id = ANY(%s) ORDER BY atom_id",
                                                (sorted(chosen | set(copies)),)).fetchall()]
        # only the links whose other end leaves too or the crystal holds (the rule of outgoing.links_of and
        # queue_units): a link to a record of another cloud crystal stays at home (net-2, read-8 import-second-6), and
        # so does a machine link that rests while its end is out of use: nobody sees it now (link_review.shown_sql)
        live = conn.execute(f"SELECT l.id, l.dst_atom, {link_review.shown_sql()} FROM link l "
                            "WHERE l.src_atom = ANY(%s) AND l.retired_at IS NULL ORDER BY l.id",
                            (sorted(chosen),)).fetchall()
        ends = held(conn, remote.crystal, {dst for _, dst, _ in live})
        links = [i for i, dst, shown in live if shown and (dst in chosen or dst in documents or dst in ends)]
        body, files, problem = _unit_body(conn, remote, {"id": uuid7(), "revisions": revisions, "links": links})
        if problem is not None:
            raise SyncError(problem[1], code=problem[0], status=409)
        if store is not None:
            _files_here(conn, store, remote, files)
        # what the sending builds is what the preview showed (review exchange-1, life-2, privacy-1): records, every
        # link with its note and qualifiers, every file. Any difference refuses, and the transaction moves nothing
        differs = _sending_differs(conn, remote, leaving["items"], body)
        if differs:
            raise SyncError(f"what would leave differs from the preview ({differs}): look at it again before "
                            "sending", code=outgoing.MOVED, status=409)
        # the links left out stay at home for good (read-9 asks-second-0): when the crystal holds their other end
        # later, queue_units does not send them without a click; a later publishing that takes them drops them here
        _keep_links_home(conn, remote.crystal, add={i for i, _, _ in live} - set(links), drop=set(links))
    from .versions import family
    family.settle(conn, chosen)
    return {"name": name, "published": [m["ref"] for m in moved if m.get("moved")],
            "documents": [f"atm:{c}" for c in copies]}


def _links_home_key(crystal) -> str:
    return f"links_home:{crystal}"


def links_home(conn, crystal) -> set[uuid.UUID]:
    """The live links of the crystal that a publishing left at home: their other end was not there (net-2)."""
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (_links_home_key(crystal),)).fetchone()
    value = row[0] if row is not None and isinstance(row[0], list) else []
    return {u for u in (_safe_uuid(v) for v in value if isinstance(v, str)) if u is not None}


def _keep_links_home(conn, crystal, *, add: set, drop: set) -> None:
    """The row links_home:<crystal>: add and drop ids; an id whose link was retired or whose record went home goes."""
    ids = (links_home(conn, crystal) - drop) | add
    ids = sorted(str(r[0]) for r in conn.execute(
        "SELECT l.id FROM link l JOIN atom a ON a.id = l.src_atom WHERE l.id = ANY(%s) AND a.crystal = %s "
        "AND l.retired_at IS NULL", (sorted(ids), crystal)).fetchall())
    if ids:
        conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = "
                     "EXCLUDED.value", (_links_home_key(crystal), Jsonb(ids)))
    else:
        conn.execute("DELETE FROM meta WHERE key = %s", (_links_home_key(crystal),))


def take_back(conn: psycopg.Connection, name: str, digest: str, *, store=None,
              transport: Transport | None = None) -> dict:
    """«Забрать файл» (lit-31, литература 10.7): байты файла уходят с сервера облачного кристалла; записи и
    свидетельства остаются. Только с сетью; отказ сервера (не отправитель и не администратор — not_yours) — как есть.
    Своя копия и свой файл здесь остаются. Ответ сервера."""
    remote = get(conn, name)
    transport = transport or transport_for(conn, name)
    answer = _call(transport, "DELETE", f"/api/v1/sync/objects/{digest}")
    with conn.transaction():
        # the tick goes with the bytes: an edit of a record citing the file does not send it again, a new tick
        # does (read-9 files-import-2)
        conn.execute("INSERT INTO cloud_file (remote, digest, stored, send) VALUES (%s, %s, false, false) ON CONFLICT "
                     "(remote, digest) DO UPDATE SET stored = false, send = false", (remote.id, digest))
    try:                                           # the others learn it by the journal; here at once
        pull(conn, name, transport, store=store)
    except SyncError:
        pass
    return answer.json()


def file_choice(conn, remote: Remote, ids, files: dict | None) -> dict | None:
    """lit-31 (литература 10.7): файл документа уходит только со своей галочкой, а она выключена. Отпечатки файлов,
    которые цитируют источники текущих ревизий ids и которых выбор files не называет, получают «нет», когда сервер
    принимает версию без байт (files_optional). Старый сервер (0.1.0a18) получает файлы, как раньше; картинки из
    заметок (вложения) — тоже, как раньше. Вернуть выбор для outgoing.batch."""
    if not server_has(conn, remote.crystal, "files_optional"):
        return files
    out = dict(files or {})
    for (digest,) in conn.execute(
            "SELECT DISTINCT v.digest FROM source s JOIN atom_current c ON c.id = s.atom_revision_id "
            "JOIN object_version v ON v.object_id = s.object_id AND v.n = s.object_version "
            "JOIN object o ON o.id = v.object_id WHERE c.atom_id = ANY(%s) AND o.kind = 'file' "
            "AND v.digest IS NOT NULL", (sorted(ids, key=str),)).fetchall():
        out.setdefault(digest, False)
    # a document attached to a note (role «attachment», no source row) is off too; pictures stay on (read-7
    # files-lists-5, literature 6.9: the rule follows the type of the file, not its role)
    for digest, name in conn.execute(
            "SELECT DISTINCT v.digest, o.original_name FROM atom_current c "
            "CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.payload->'attachments') = 'array' "
            "THEN c.payload->'attachments' ELSE '[]'::jsonb END) x "
            "JOIN object_version v ON 'obj:' || v.object_id::text = x->>'object' AND v.n::text = x->>'object_version' "
            "JOIN object o ON o.id = v.object_id WHERE c.atom_id = ANY(%s) AND o.kind = 'file' "
            "AND v.digest IS NOT NULL", (sorted(ids, key=str),)).fetchall():
        if is_document(name, False):
            out.setdefault(digest, False)
    return out or None


def _shown(conn, remote: Remote, items: list[dict]) -> dict:
    """What the preview items say will leave, in wire ids, in the form of a unit body: records (id, payload), links
    (rel, src, dst, note, qualifiers, confidence), files (id and what leaves about them). The recorded sending is
    compared with this (publish; the property test of the outgoing requests)."""
    from .sync_ids import Ids
    ids = Ids(conn, remote.id, remote.crystal)
    records_ = sorted(([str(ids.record_wire(i["record"])), ids.body_out(i["body"])] for i in items), key=_key)
    links = sorted(([link["rel"], f"atm:{ids.record_wire(i['record'])}", f"atm:{ids.record_wire(link['target'])}",
                     *(link[k] for k in ("note", "qualifiers", "confidence"))]
                    for i in items for link in i["links"]), key=_key)
    files = sorted({str(ids.object_wire(f["object"])): [f[k] for k in ("name", "kind", "media_type", "url",
                                                                         "retrieved_at")] + [f.get("send", True)]
                    for i in items for f in i["files"]}.items())
    return {"records": records_, "links": links, "files": files}


def _key(value) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, default=str)


def _sent(body: dict) -> dict:
    """The same form for a unit body as _unit_body builds it."""
    return {"records": sorted(([r["id"], r["payload"]] for r in body.get("records") or []), key=_key),
            "links": sorted(([link["rel"], link["src"], link["dst"],
                              *(link[k] for k in ("note", "qualifiers", "confidence"))]
                             for link in body.get("links") or []), key=_key),
            # a file leaves with its bytes unless every version leaves with stored false (lit-29)
            "files": sorted((o["id"], [o["original_name"], o["kind"], o["media_type"], o["url"], o["retrieved_at"],
                                       not o.get("versions") or any(v.get("stored", True) for v in o["versions"])])
                            for o in body.get("objects") or [])}


def _sending_differs(conn, remote: Remote, items: list[dict], body: dict) -> str:
    """Which parts of a unit body differ from the preview items: '' when none."""
    shown, sent = _shown(conn, remote, items), _sent(body)
    return ", ".join(part for part in ("records", "links", "files") if shown[part] != sent[part])


_BACKOFF: dict[str, tuple[int, float]] = {}      # имя подключения → (сбоев подряд, не раньше этого time.monotonic)


PARALLEL = 3                    # crystals exchanged at once by the background exchange (each on its own connection):
#                                 of the 8 connections of the service's pool, 5 stay for the person


def exchange_all(conn: psycopg.Connection | None, *, store=None, now=None, connect=None) -> bool:
    """Фоновый обмен службы: каждый подключённый кристалл с синхронизацией, кроме ждущих человека (revoked,
    other_server, history_changed, format_newer). У каждого — своя пауза после сбоев (30 с, вдвое, до 15 минут): сбой
    одного не замедляет другие. Любая ошибка обмена одного кристалла (не только SyncError) — его состояние conflict с
    текстом ошибки; остальные обмениваются. connect — фабрика соединений (пул службы, контекстный менеджер): тогда
    каждый кристалл обменивается в своём потоке со своим соединением, не больше PARALLEL сразу, и сервер, который
    не отвечает, не задерживает другие (simple-23); без неё — по очереди на conn. With connect and conn None the
    names are read on a connection of their own that goes back to the pool before any exchange starts: no connection
    is held while the servers are waited for. Вернуть True."""
    import time
    now = time.monotonic() if now is None else now
    _key_rejoin(conn, connect, now)
    query = ("SELECT name FROM remote WHERE sync AND (sync_state IS NULL OR sync_state <> ALL(%s)) ORDER BY name",
             (list(STOPPED),))
    if conn is None:
        with connect() as reader:
            names = [r[0] for r in reader.execute(*query).fetchall()]
    else:
        names = [r[0] for r in conn.execute(*query).fetchall()]
    names = [n for n in names if now >= _BACKOFF.get(n, (0, 0.0))[1] and n not in BUSY]
    if connect is None or len(names) < 2:
        for name in names:
            if connect is None:
                _exchange_one(conn, name, store, now)
            else:
                with connect() as own:
                    _exchange_one(own, name, store, now)
        return True
    from concurrent.futures import ThreadPoolExecutor

    def one(name):
        with connect() as own:
            _exchange_one(own, name, store, now)
    with ThreadPoolExecutor(max_workers=PARALLEL, thread_name_prefix="amemo-sync") as pool:
        for future in [pool.submit(one, n) for n in names]:
            try:
                future.result()
            except Exception as e:                   # noqa: BLE001 — no connection from the pool: the next round tries
                log.warning("sync: %s: %s", type(e).__name__, e)
    return True


def _key_rejoin(conn, connect, now: float) -> None:
    """401 on a connected crystal: the login by key (net-10, key_join.retry_revoked) before the round; a crystal let in
    again leaves the revoked state and exchanges in this round."""
    from . import key_join
    try:
        if conn is None:
            with connect() as own:
                key_join.retry_revoked(own, now)
        else:
            key_join.retry_revoked(conn, now)
    except Exception as e:                           # noqa: BLE001 — the exchange of the others goes on
        log.info("key join: %s: %s", type(e).__name__, e)


def _exchange_one(conn: psycopg.Connection, name: str, store, now: float) -> None:
    """One crystal of exchange_all: its exchange, and its pause after a failure."""
    failures, _ = _BACKOFF.get(name, (0, 0.0))
    if name in BUSY:                              # идёт свой обмен (первый после подключения, «обменяться сейчас»)
        return
    try:
        exchange(conn, name, store=store)
        _BACKOFF.pop(name, None)
    except Exception as e:                       # noqa: BLE001 — обмен одного кристалла не мешает другим
        failures += 1
        _BACKOFF[name] = (failures, now + min(30.0 * 2 ** min(failures, 10), 900.0))
        if not isinstance(e, SyncError):
            log.warning("sync %s: %s: %s", name, type(e).__name__, e)
            try:
                conn.rollback() if not conn.autocommit else None
                row = conn.execute("SELECT id FROM remote WHERE name = %s", (name,)).fetchone()
                if row:
                    set_state(conn, row[0], "conflict", f"{type(e).__name__}: {e}")
            except psycopg.Error:
                pass
        else:
            log.info("sync %s: %s (%s)", name, e, e.state)


# --- для интерфейса: что будет, состояние записей, что тянет за собой публикация ---

def _label(payload) -> str:
    from . import lang

    payload = payload or {}
    return lang.pick(payload.get("label"), lang.current()) or ""


def _labels(conn, ids: list) -> dict:
    if not ids:
        return {}
    return {a: _label(p) for a, p in conn.execute(
        "SELECT atom_id, payload FROM atom_current WHERE atom_id = ANY(%s)", (list(ids),)).fetchall()}


PLAN_LIST = 200          # сколько неотправленных записей план называет поимённо


def plan(conn: psycopg.Connection, name: str, action: str) -> dict:
    """Что сделает выключение синхронизации (disable) или отключение (disconnect), без изменений — ответ службы для
    окна подтверждения: сколько записей в копии, какие записи не отправлены (поимённо, до PLAN_LIST), нужен ли личный
    кристалл для них, и что мешает сделать это сейчас (blocked: in_flight — ушедшее ждёт ответа, unsent_links — связи
    записей сервера не отправлены). Для выключения — ещё сколько записей уйдёт отсюда (removed; из них останутся те, на
    которые ссылаются личные: их находит только само удаление) и сколько вернётся в каждый личный кристалл (homes).
    Считает то же, что disable и remote.remove, теми же запросами."""
    remote = get(conn, name)
    if action not in ("disable", "disconnect"):
        raise SyncError("action: disable or disconnect", code="bad_request", status=400)
    records_ = conn.execute("SELECT count(*) FROM atom WHERE crystal = %s", (remote.crystal,)).fetchone()[0] \
        if remote.crystal else 0
    atoms, links = _unsent(conn, remote) if remote.crystal else ([], [])
    # as disable counts: records published from a personal crystal go back there (home, the default) and do not
    # need move_to; their unsent links go with them (review life-13)
    own = homes(conn, remote) if remote.crystal else {}
    # disconnecting leaves them in the copy: the plan only counts them (home), the screen offers disable first
    going_home = own if action == "disable" else {}
    atoms = [a for a in atoms if a not in going_home]
    labels = _labels(conn, atoms[:PLAN_LIST])
    unsent = [{"ref": f"atm:{a}", "label": labels.get(a, "")} for a in atoms[:PLAN_LIST]]
    blocked = None
    if action == "disable":
        if remote.state not in STOPPED and conn.execute(
                "SELECT 1 FROM sync_outbox WHERE remote = %s AND state = 'sent'", (remote.id,)).fetchone():
            blocked = "in_flight"
        else:
            moving = set(atoms) | set(going_home)
            if any(conn.execute("SELECT src_atom FROM link WHERE id = %s", (link,)).fetchone()[0] not in moving
                   for link in links):
                blocked = "unsent_links"
    # a record going home whose home crystal holds an imported copy of it: both texts stay there (fixes-storage-1)
    twins = sum(1 for atom_id, target in going_home.items()
                if conn.execute(_TWIN_AT_HOME, {"a": atom_id, "t": target}).fetchone())
    stays = only_here(conn, remote) if action == "disable" and remote.crystal else set()
    counts = Counter(going_home.values())
    homes_ = [{"crystal": str(c), "name": title, "count": counts[c]} for c, title in conn.execute(
        "SELECT id, name FROM crystal WHERE id = ANY(%s) ORDER BY name", (list(counts),)).fetchall()]
    return {"name": name, "action": action, "records": records_, "unsent_count": len(atoms), "unsent": unsent,
            "unsent_links": len(links), "move_required": action == "disable" and bool(atoms),
            "copy_kept": action == "disconnect" and records_ > 0, "blocked": blocked, "home": len(own),
            "homes": homes_, "twins": twins, "only_here": len(stays),
            "removed": records_ - len(going_home) - len(atoms) - len(stays - set(going_home))
            if action == "disable" else 0}


def refusal(report: dict | None) -> dict:
    """Why a record was refused, from the report of its unit: reason — the texts of the issues in one line; issues —
    the same ones with their codes, by which a screen says them in its own words. Warnings count only when the report
    has nothing else."""
    issues = [i for i in (report or {}).get("issues") or [] if isinstance(i, dict)]
    issues = [i for i in issues if i.get("severity") in (None, "violation", "error")] or issues
    told = dict.fromkeys((str(i.get("code") or ""), str(i.get("message") or "")) for i in issues)
    text = "; ".join(dict.fromkeys(message or code for code, message in told))
    return {"reason": text[:2000] or None,
            "issues": [{"code": code, "message": message[:500]} for code, message in list(told)[:20]]}


def record_states(conn: psycopg.Connection, crystal) -> list[dict]:
    """Записи подключённого кристалла не в обычном состоянии, для пометок в списках и на странице записи:
    unsent — сервер её не знает (sent — ушла, ответа нет); rejected — сервер отказал, с причиной из отчёта;
    diverged — открыт пункт «расхождение» (item — его id); lost — у записи есть ревизия, которой у сервера больше нет;
    file_left — сервер принял запись без выбранного файла, который не прочитался при обмене (reason — имена файлов).
    Обычные записи (сервер знает, вопросов нет) не перечисляются."""
    remote = by_crystal(conn, crystal)
    if remote is None or remote.crystal is None:
        return []
    out: dict[uuid.UUID, dict] = {}
    for atom_id, state, reason in conn.execute(
            "SELECT a.id, (SELECT o.state FROM sync_outbox o WHERE o.remote = %(r)s AND a.id = ANY(o.records) "
            "ORDER BY o.created_at DESC LIMIT 1), (SELECT o.reason FROM sync_outbox o WHERE o.remote = %(r)s AND "
            "a.id = ANY(o.records) ORDER BY o.created_at DESC LIMIT 1) FROM atom a WHERE a.crystal = %(c)s AND NOT "
            "EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = a.id)", {"r": remote.id, "c": remote.crystal}):
        if state == "rejected":
            out[atom_id] = {"state": "rejected", **refusal(reason)}
        else:
            out[atom_id] = {"state": "sent" if state == "sent" else "unsent", "reason": None}
    for atom_id, item in conn.execute(
            "SELECT DISTINCT ON (i.record_id) i.record_id, i.id FROM review_item i JOIN atom a ON a.id = i.record_id "
            "WHERE a.crystal = %s AND i.reason = 'divergence' AND i.state IN ('queued', 'claimed') "
            "ORDER BY i.record_id, i.created_at", (remote.crystal,)).fetchall():
        out.setdefault(atom_id, {"state": "diverged", "reason": None})["item"] = str(item)
        out[atom_id]["state"] = out[atom_id]["state"] if out[atom_id]["state"] != "unsent" else "diverged"
    for atom_id, _ in lost_revisions(conn, remote):
        out.setdefault(atom_id, {"state": "lost", "reason": None})
    for atom_id in lost_records(conn, remote):
        out.setdefault(atom_id, {"state": "lost", "reason": None})
    for (atom_id,) in conn.execute("SELECT DISTINCT src_atom FROM link WHERE id = ANY(%s)",
                                   (lost_links(conn, remote),)).fetchall():
        out.setdefault(atom_id, {"state": "lost", "reason": None})
    # accepted without a file chosen to go, which could not be read at the exchange (reading copies-files-4): named
    # until the server holds the bytes (a later record citing the file with the tick brings them)
    for atom_id, reason in conn.execute(
            "SELECT a.id, o.reason FROM atom a JOIN LATERAL (SELECT u.state, u.reason FROM sync_outbox u WHERE "
            "u.remote = %(r)s AND a.id = ANY(u.records) ORDER BY u.created_at DESC LIMIT 1) o ON true "
            "WHERE a.crystal = %(c)s AND o.state = 'accepted' AND o.reason -> 'issues' -> 0 ->> 'code' = "
            "'file_left_here' AND EXISTS (SELECT 1 FROM atom_current r JOIN object_version v ON v.digest IS NOT NULL "
            "AND (EXISTS (SELECT 1 FROM source s WHERE s.atom_revision_id = r.id AND s.object_id = v.object_id "
            "AND s.object_version = v.n) OR r.payload -> 'attachments' @> jsonb_build_array(jsonb_build_object("
            "'object', 'obj:' || v.object_id::text))) WHERE r.atom_id = a.id AND NOT EXISTS (SELECT 1 FROM "
            "cloud_file cf WHERE cf.remote = %(r)s AND cf.digest = v.digest AND (cf.stored IS TRUE OR "
            "cf.send IS FALSE)))", {"r": remote.id, "c": remote.crystal}).fetchall():
        issue = ((reason or {}).get("issues") or [{}])[0]
        files = [str(f) for f in issue.get("files") or [] if f]
        out.setdefault(atom_id, {"state": "file_left",
                                 "reason": (", ".join(files) or str(issue.get("message") or ""))[:2000] or None})
    labels = _labels(conn, list(out))
    return [{"ref": f"atm:{a}", "label": labels.get(a, ""), "item": None, **v} for a, v in
            sorted(out.items(), key=lambda kv: str(kv[0]))]


def publish_preview(conn: psycopg.Connection, name: str, refs: list[str], files: dict | None = None) -> dict:
    """Что тянет за собой публикация записей refs, без изменений: records — сами записи; missing — личные записи, на
    которые они ссылаются (связи из них, «о чём», «выведено из»…) и которых нет в refs, каждая с тем, на что ссылается
    она сама (refers), и пометкой person (запись о человеке не публикуется); chain — вся цепочка, которую возьмёт
    with_links. Тот же обход, что у publish."""
    remote = get(conn, name)
    if not remote.sync:
        raise SyncError(f"synchronisation of {name} is off: turn it on first", code="sync_off", status=409)
    from .sync_ids import held
    from .versions import family
    start = [records.resolve(conn, ref)[1] for ref in refs]
    _refuse_other_cloud(conn, name, start, remote.crystal)
    there = sorted(held(conn, remote.crystal, set(start)), key=str)
    if there and set(there) >= set(start):
        # as publish refuses it, but before the last step (flows/F13): the way is «Отправить версию»
        raise SyncError(f"the crystal {name} already has a version of {', '.join(f'atm:{a}' for a in there[:5])}: "
                        "compare the versions and send yours instead of publishing", code="version_there",
                        status=409, extra={"there": [{"ref": f"atm:{a}", "label": label} for a, label in
                                                     sorted(_labels(conn, there).items(), key=lambda kv: str(kv[0]))]})
    # net-2: of several records, those whose version is there already are shown apart with «Отправить версию»; the
    # preview, its digest and the publishing take the others
    start = [a for a in start if a not in set(there)]

    def targets(atom_id) -> set:
        out = {r[0] for r in conn.execute(_SHOWN_ENDS, (atom_id,))}
        body = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom_id,)).fetchone()
        for ref in body_refs(body[0]) if body else []:
            if ref.startswith(("atm:", "ent:")) and _safe_uuid(ref[4:]) is not None:
                out.add(_safe_uuid(ref[4:]))
        # a record of the cloud crystal or whose version is already there counts as published, as in publish
        published = held(conn, remote.crystal, out)
        away = set(family.other_cloud_of(conn, out - set(published), remote.crystal))   # stays there, as in publish
        personal = set()
        for t in out:
            home = conn.execute("SELECT crystal FROM atom WHERE id = %s", (t,)).fetchone()
            if home is not None and t != atom_id and t not in published and t not in away:
                personal.add(t)
        cited[atom_id] = cards.card_ids(conn, personal)       # own cards leave as copies, not as a chain (10.8)
        return personal - cited[atom_id]

    cited: dict[uuid.UUID, set] = {}

    # a chosen own card leaves as a copy too, as in publish (10.8): it is a document, not a record that moves
    own = cards.card_ids(conn, start)
    start = [a for a in start if a not in own]
    chosen = set(start)
    missing = set()
    for a in start:
        missing |= targets(a) - chosen
    chain, frontier = set(chosen), list(chosen)
    while frontier:
        for t in targets(frontier.pop()):
            if t not in chain:
                chain.add(t)
                frontier.append(t)
    from . import crystals
    crystals.refuse_kinds(conn, chain, remote.crystal)
    kinds = dict(conn.execute("SELECT id, kind FROM atom WHERE id = ANY(%s)", (list(chain),)).fetchall())
    labels = _labels(conn, list(chain))

    # the mark (net-2): which records would carry marks of other cloud crystals, and their names for the box
    # «Отметка: есть и в кристалле …»; a server without the feature gets no field and shows no box
    marking = server_has(conn, remote.crystal, "same")
    names = cloud_names(conn) if marking else {}

    def row(a, *, refers: bool = False) -> dict:
        out = {"ref": f"atm:{a}", "label": labels.get(a, ""), "kind": kinds.get(a), "person": kinds.get(a) == "person"}
        if marking:
            also = [names[c] for (c,) in conn.execute(
                "SELECT DISTINCT p.crystal FROM version_pair p WHERE p.mine = %s AND p.crystal <> %s "
                "AND p.cloud IS NOT NULL AND p.different IS NULL", (a, remote.crystal)) if c in names]
            if family.marks_for(conn, a, remote.crystal):
                # the own mark of a record that lay in another cloud crystal names that crystal too
                also += [names[c] for (c,) in conn.execute(
                    f"SELECT DISTINCT cr.id FROM crystal_log l JOIN crystal cr ON cr.id IN (l.crystal, l.source) "
                    f"WHERE l.atom_id = %s AND cr.id <> %s AND {family.store.CLOUD_CRYSTAL}", (a, remote.crystal))
                    if c in names]
                out["same"] = sorted(set(also))
        if refers:
            out["refers"] = [f"atm:{t}" for t in sorted(targets(a), key=str)]
        return out

    # что уйдёт на сервер (amemo.outgoing — та же функция, что у publish): тела записей и цепочки, отказы, новые
    # теги, файлы, упоминания личных записей; digest — отпечаток без цепочки, digest_with_links — с ней
    from . import card_sync, outgoing
    docs_alone = own.union(*(cited.get(a, set()) for a in start))
    docs_chain = own.union(*(cited.get(a, set()) for a in chain))
    doc_labels = _labels(conn, list(docs_chain))
    shown = {"records": [row(a) for a in start],
             "missing": [row(a, refers=True) for a in sorted(missing, key=str)],
             "chain": [row(a, refers=True) for a in sorted(chain - set(start), key=str)]}
    # one work from two computers (lit-32): the pairs publish would make are made here only for the preview and taken
    # back with it, so the bodies, the refusals and the digest are those of publish; such a card does not leave
    with conn.transaction(force_rollback=True):
        met = card_sync.meet_all(conn, remote.crystal, docs_chain)
        docs_alone, docs_chain = docs_alone - met, docs_chain - met
        # files — the choice of the bytes (lit-29, lit-31): each file of outgoing carries send; a document goes only
        # with its own tick, which is off
        files = file_choice(conn, remote, chain | docs_chain, files)
        leaving = outgoing.batch(conn, sorted(chain, key=str), crystal=remote.crystal, documents=docs_chain,
                                 files=files)
    # the own folder stays here (crystals.move) and the person sees it among what stays; an own card is not in chain:
    # it does not move, only its copy leaves. The digest does not count the folder
    filed = {r[0] for r in conn.execute("SELECT id FROM atom WHERE id = ANY(%s) AND folder IS NOT NULL",
                                        (sorted(chain, key=str),)).fetchall()}
    items = [{**i, "removed": [*i["removed"], "folder"]} if i["record"] in filed else i for i in leaving["items"]]
    alone = [i for i in leaving["items"]
             if i["record"] in set(start) or (i.get("document") and i["record"] in docs_alone)]
    # the links that stay at home (asks-second-0): their other end neither leaves nor is there; publish keeps them
    # out for good, so the window names them. chain — only the chain has their record. A card met above is there: its
    # pair is taken back with the preview, but publish makes it and the link leaves (read-11)
    live = conn.execute("SELECT DISTINCT l.src_atom, l.dst_atom FROM link l WHERE l.src_atom = ANY(%s) "
                        f"AND l.retired_at IS NULL AND {link_review.shown_sql()} ORDER BY l.src_atom, l.dst_atom",
                        (sorted(chain, key=str),)).fetchall()
    ends = held(conn, remote.crystal, {dst for _, dst in live})
    home = [(src, dst) for src, dst in live
            if dst not in chain and dst not in docs_chain and dst not in met and dst not in ends]
    home_labels = _labels(conn, [dst for _, dst in home])
    server = conn.execute("SELECT value FROM meta WHERE key = %s",
                          (f"versions_features:{remote.crystal}",)).fetchone()
    there_labels = _labels(conn, there)
    return {"name": name, **shown,
            "there": [{"ref": f"atm:{a}", "label": there_labels.get(a, "")} for a in there],
            "documents": [{"ref": f"atm:{i['record']}", "label": doc_labels.get(i["record"], ""),
                           "stays": i["stays"], "chain": i["record"] not in docs_alone}
                          for i in leaving["items"] if i.get("document")],
            "already_there": [{"ref": f"atm:{d}", "label": doc_labels.get(d, "")} for d in sorted(met, key=str)],
            "home_links": [{"ref": f"atm:{src}", "target": f"atm:{dst}", "label": home_labels.get(dst, ""),
                            "chain": src not in set(start)} for src, dst in home],
            "server_cards": ("cards" in server[0]) if server else None,
            # lit-31: the server takes a file without its bytes, so each file has its tick «Отправить»
            "server_files": server_has(conn, remote.crystal, "files_optional"),
            "outgoing": [outgoing.as_json(i) for i in items],
            "digest": outgoing.batch_digest(alone), "digest_with_links": leaving["digest"], "mark": marking}
