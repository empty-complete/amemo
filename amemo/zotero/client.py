"""Клиент местного API Zotero (спецификация 2026-12-24-amemo-literature-design, разделы 9.1–9.4; план, lit-33).

Только GET: state — есть ли Zotero и какой; pages — элементы страницами; groups — группы человека; versions — ключи и
версии; children — вложения и заметки элемента; file_url — адрес файла вложения; fulltext — текст файла по страницам.
Записи в Zotero здесь нет: «Отправить» — свой модуль (lit-37), запросов PUT, PATCH и DELETE в amemo нет вовсе
(раздел 9.7).

Как зовёт (раздел 9.1):
- адрес — постоянная ZOTERO_URL, 127.0.0.1: Zotero слушает только его, а localhost в Windows сначала пробует ::1 и
  ждёт отказа на каждом запросе; настройки адреса в продукте нет, другой адрес передаёт только тест (параметр base);
- заголовок Host — всегда localhost:23119, на чужой Host Zotero 10 отвечает 400 (живая проверка);
- User-Agent: amemo/<версия>; ни Origin, ни Zotero-Allowed-Request: Zotero обрывает запрос с Origin или с
  User-Agent «Mozilla/…» без ответа, а обходной заголовок amemo не ставит;
- свой открыватель: без прокси (ни HTTP_PROXY, ни настроек Windows: имена книг ушли бы на прокси фирмы) и без
  переадресаций (3xx — ошибка redirect); только http.

Что известно из живой проверки Zotero 10.0.11 (zotero-live-facts.md), а что — из документации, сказано у места.
"""
from __future__ import annotations

import http.client
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass, field

from .. import __version__
from ..remote import Unbounded, read_bounded

ZOTERO_URL = "http://127.0.0.1:23119/api/"
HOST = "localhost:23119"
USER_AGENT = f"amemo/{__version__}"
API_VERSION = "3"
PAGE = 100                      # amemo читает страницами по 100 (раздел 9.2)
TIMEOUT = 10.0                  # на одно действие сокета
DEADLINE = 120.0                # на весь ответ
LOOK = 3.0                      # строка раздела настроек (state): человек ждёт у переключателя, дольше — «не ответил»
ANSWER_MAX = 64 << 20           # текст большой книги — единицы МБ

_KEY = re.compile(r"[A-Z0-9]{8}")
_LIBRARY = re.compile(r"(users|groups)/\d+")
# Готовый список Zotero не просят никогда (раздел 9.7): незнакомый стиль Zotero 10 качает с zotero.org и ставит
_NEVER = {"style", "linkwrap", "locale"}
_NEVER_FORMATS = {"bib", "citation"}


class ZoteroError(Exception):
    """kind: closed — соединения нет; silent — соединение есть, ответа нет или он оборван; forbidden — 403 (доступ
    в Zotero не включён); version — нет Zotero-API-Version: 3; redirect — 3xx; missing — 404; changed — 412;
    other_zotero — не тот Zotero-Server-ID, которого ждали; refused — другой отказ; bad_answer — ответ не тот."""

    def __init__(self, kind: str, message: str = "", *, status: int | None = None, server_id: str | None = None):
        super().__init__(message or kind)
        self.kind = kind
        self.status = status
        self.server_id = server_id


@dataclass(frozen=True)
class State:
    """kind: ready или вид ошибки ZoteroError. У ready — id базы Zotero, его версия и версия схемы."""
    kind: str
    server_id: str | None = None
    zotero_version: str | None = None
    schema_version: str | None = None


@dataclass(frozen=True)
class Page:
    items: list
    start: int
    total: int | None
    library_version: int | None
    server_id: str | None


@dataclass(frozen=True)
class Versions:
    keys: dict
    total: int | None
    library_version: int | None
    server_id: str | None


@dataclass(frozen=True)
class Fulltext:
    """У PDF — indexed_pages и total_pages, страницы в content разделены \\f; у EPUB — indexed_chars и total_chars.
    Прочитан не весь файл (indexed < total) — недостающие страницы берутся из файла (живая проверка)."""
    content: str
    indexed_pages: int | None
    total_pages: int | None
    indexed_chars: int | None
    total_chars: int | None
    version: int | None


@dataclass(frozen=True)
class _Answer:
    status: int
    headers: http.client.HTTPMessage
    body: bytes

    def header(self, name: str) -> str | None:
        return self.headers.get(name)

    def number(self, name: str) -> int | None:
        value = self.header(name)
        try:
            return int(value) if value is not None else None
        except ValueError:
            return None


def _opener() -> urllib.request.OpenerDirector:
    """Голый открыватель: только http, ProxyHandler({}) — без прокси, без обработчика переадресаций и ошибок
    (любой статус возвращается ответом). build_opener добавил бы прокси из окружения, file:// и переходы."""
    opener = urllib.request.OpenerDirector()
    opener.add_handler(urllib.request.ProxyHandler({}))
    opener.add_handler(urllib.request.HTTPHandler())
    return opener


_OPENER = _opener()


def _url(base: str, path: str, params: dict | None) -> str:
    parts = urllib.parse.urlsplit(base)
    if parts.scheme != "http" or not parts.netloc or not parts.path.endswith("/api/") or parts.query:
        raise ValueError(f"not an address of the local Zotero API: {base!r}")
    params = dict(params or {})
    if _NEVER & params.keys() or str(params.get("format", "")) in _NEVER_FORMATS:
        raise ValueError("amemo never asks Zotero for a formatted list")
    query = urllib.parse.urlencode(params)
    return base + path + (f"?{query}" if query else "")


def _get(path: str, params: dict | None = None, *, base: str = ZOTERO_URL, server_id: str | None = None,
         allow: tuple[int, ...] = (), wait: float | None = None) -> _Answer:
    """wait — короткий срок вместо обычных TIMEOUT и DEADLINE."""
    request = urllib.request.Request(_url(base, path, params), method="GET", headers={
        "Host": HOST,                       # urllib не ставит свой Host, когда он задан
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
        "Zotero-API-Version": API_VERSION,  # документация: версия API в заголовке запроса
    })
    try:
        response = _OPENER.open(request, timeout=wait or TIMEOUT)
    except urllib.error.URLError as e:      # соединение не открылось
        raise ZoteroError("closed", f"Zotero is closed ({type(e.reason).__name__})") from None
    except (http.client.HTTPException, OSError) as e:   # открылось, а ответа нет: Zotero молча закрыл соединение
        raise ZoteroError("silent", f"Zotero did not answer ({type(e).__name__})") from None
    with response:
        try:
            body = read_bounded(response, ANSWER_MAX, deadline=time.monotonic() + (wait or DEADLINE))
        except Unbounded as e:
            raise ZoteroError("bad_answer" if e.what == "too_large" else "silent", str(e)) from None
        except OSError as e:
            raise ZoteroError("silent", f"Zotero did not answer ({type(e).__name__})") from None
        answer = _Answer(response.status, response.headers, body)
    status, sid = answer.status, answer.header("Zotero-Server-ID")
    if status == 403:
        raise ZoteroError("forbidden", "access to Zotero is not allowed", status=403)
    if answer.header("Zotero-API-Version") != API_VERSION:
        raise ZoteroError("version", "this Zotero version is not supported", status=status)
    if server_id is not None and sid is not None and sid != server_id:
        raise ZoteroError("other_zotero", "this is another Zotero", status=status, server_id=sid)
    if status in allow:
        return answer
    if 300 <= status < 400:
        raise ZoteroError("redirect", "Zotero answered with a redirect; amemo does not follow it", status=status)
    if status == 404:
        raise ZoteroError("missing", "no such endpoint or item", status=404)
    if status == 412:                       # документация: библиотека изменилась; id ответа решает, тот ли Zotero
        raise ZoteroError("changed", "the library has changed", status=412, server_id=sid)
    if status != 200:
        raise ZoteroError("refused", f"Zotero refused with {status}", status=status, server_id=sid)
    return answer


def _json(answer: _Answer):
    try:
        return json.loads(answer.body)
    except ValueError:
        raise ZoteroError("bad_answer", "the answer of Zotero is not JSON") from None


def _library(library: str) -> str:
    if not _LIBRARY.fullmatch(library):
        raise ValueError(f"not a Zotero library: {library!r}")
    return library


def _key(key: str) -> str:
    if not isinstance(key, str) or not _KEY.fullmatch(key):
        raise ValueError(f"not a Zotero key: {key!r}")
    return key


def state(*, base: str = ZOTERO_URL, wait: float | None = None) -> State:
    """Есть ли Zotero (раздел 9.1). Ничего не бросает: вид ошибки — в State.kind. Тело ответа не важно, важны
    заголовки: Zotero-API-Version, Zotero-Server-ID, X-Zotero-Version, Zotero-Schema-Version (живая проверка)."""
    try:
        answer = _get("", base=base, wait=wait)
    except ZoteroError as e:
        return State(e.kind)
    return State("ready", answer.header("Zotero-Server-ID"), answer.header("X-Zotero-Version"),
                 answer.header("Zotero-Schema-Version"))


def pages(path: str = "items", params: dict | None = None, *, library: str = "users/0", limit: int = PAGE,
          base: str = ZOTERO_URL, server_id: str | None = None) -> Iterator[Page]:
    """Список страницами (limit, start). Страница короче limit — список кончен. Страница длиннее limit — не ошибка:
    местный Zotero предела limit не держит (живая проверка: limit=1000 отдал всё сразу). Сверить число прочитанных с
    Page.total и версию библиотеки между страницами — дело вызывающего."""
    if not 0 < limit:
        raise ValueError("limit must be positive")
    params = {k: v for k, v in (params or {}).items() if k not in ("limit", "start")}
    start = 0
    while True:
        answer = _get(f"{_library(library)}/{path}", {**params, "limit": limit, "start": start}, base=base,
                      server_id=server_id)
        items = _json(answer)
        if not isinstance(items, list):
            raise ZoteroError("bad_answer", "a list of Zotero is not a JSON list")
        yield Page(items, start, answer.number("Total-Results"), answer.number("Last-Modified-Version"),
                   answer.header("Zotero-Server-ID"))
        if len(items) < limit:
            return
        start += len(items)


def groups(*, base: str = ZOTERO_URL, server_id: str | None = None) -> list[dict]:
    """Группы человека: [{id, name}] (документация: /users/<id>/groups). Как местный API пишет одну группу, на
    настоящем Zotero не смотрели: номер и имя берутся из самой строки или из её data, строка без номера пропускается."""
    found: dict[int, str] = {}
    for page in pages("groups", base=base, server_id=server_id):
        before = len(found)
        for row in page.items:
            if not isinstance(row, dict):
                continue
            data = row["data"] if isinstance(row.get("data"), dict) else {}
            number = str(row.get("id") or data.get("id"))
            if re.fullmatch("[0-9]+", number):
                found.setdefault(int(number), str(data.get("name") or row.get("name") or number))
        if len(found) == before:            # start не принят: те же строки пришли бы без конца
            break
    return [{"id": number, "name": name} for number, name in found.items()]


def versions(path: str = "items", *, library: str = "users/0", since: int | None = None, base: str = ZOTERO_URL,
             server_id: str | None = None) -> Versions:
    """Ключи и версии (format=versions; с since — только новое и изменённое). Документация: этот вид списка не
    делится на страницы. Удалённое видно только сравнением полного списка: /deleted у местного Zotero нет (404)."""
    params: dict = {"format": "versions"}
    if since is not None:
        params["since"] = int(since)
    answer = _get(f"{_library(library)}/{path}", params, base=base, server_id=server_id)
    keys = _json(answer)
    if not isinstance(keys, dict) or not all(isinstance(v, int) for v in keys.values()):
        raise ZoteroError("bad_answer", "versions of Zotero are not a JSON object of numbers")
    return Versions(keys, answer.number("Total-Results"), answer.number("Last-Modified-Version"),
                    answer.header("Zotero-Server-ID"))


def children(key: str, *, library: str = "users/0", base: str = ZOTERO_URL, server_id: str | None = None) -> list:
    """Вложения, заметки и выделения элемента (документация: /items/<ключ>/children), все страницы."""
    return [item for page in pages(f"items/{_key(key)}/children", library=library, base=base, server_id=server_id)
            for item in page.items]


def file_url(key: str, *, library: str = "users/0", base: str = ZOTERO_URL,
             server_id: str | None = None) -> str | None:
    """Адрес файла вложения текстом (/items/<ключ>/file/view/url отвечает 200 и file:///…, живая проверка) или None,
    когда файла нет (404). Адресу не верят на слово: его проверяет amemo/zotero/files.py (lit-35)."""
    try:
        answer = _get(f"{_library(library)}/items/{_key(key)}/file/view/url", base=base, server_id=server_id)
    except ZoteroError as e:
        if e.kind == "missing":
            return None
        raise
    try:
        url = answer.body.decode("utf-8").strip()
    except UnicodeDecodeError:
        raise ZoteroError("bad_answer", "the address of a file is not text") from None
    return url or None


def fulltext(key: str, *, library: str = "users/0", base: str = ZOTERO_URL,
             server_id: str | None = None) -> Fulltext | None:
    """Текст файла вложения (/items/<ключ>/fulltext, живая проверка) или None: у нового файла текста ещё нет (404)."""
    try:
        answer = _get(f"{_library(library)}/items/{_key(key)}/fulltext", base=base, server_id=server_id)
    except ZoteroError as e:
        if e.kind == "missing":
            return None
        raise
    data = _json(answer)
    if not isinstance(data, dict) or not isinstance(data.get("content"), str):
        raise ZoteroError("bad_answer", "the text of a file is not there")

    def number(name: str) -> int | None:
        value = data.get(name)
        return value if isinstance(value, int) and not isinstance(value, bool) else None

    return Fulltext(data["content"], number("indexedPages"), number("totalPages"), number("indexedChars"),
                    number("totalChars"), answer.number("Last-Modified-Version"))


# --- запись (lit-37, раздел 9.6): только создание. PUT, PATCH и DELETE в коде нет (9.7) ---
# POST уходит только из «Отправить» и «Передать файлы» (amemo/zotero/send.py, П2.4). Ключ записи живёт в памяти
# вызывающего и нигде не пишется.

MAX_WRITE = 50                  # объектов в одном запросе (документация)
FILE_MAX = 4 << 30              # больше 4 ГБ файл не передаётся (9.6, шаг 10)


class WriteError(ZoteroError):
    """Отказ записи. kind: key — ключ погас или не выдан (401 по документации, 403 прежде: просить новый, не повторять); wait — 429
    (больше пяти окон за минуту); amemo — 428 (в запросе amemo нет нужного заголовка: ошибка amemo); denied — человек
    отказал в окне Zotero; update — нет /api/local/authorize; changed, other_zotero — как у чтения."""


@dataclass(frozen=True)
class Grant:
    """Разрешение записи из окна Zotero: key — только в памяти; remember — Zotero запомнил разрешение (Always Allow)."""
    key: str = field(repr=False)
    remember: bool


def _post(path: str, body: bytes, *, base: str, content_type: str, headers: dict | None = None,
          server_id: str | None = None, url: str | None = None, timeout: float = TIMEOUT) -> _Answer:
    target = url or _url(base, path, None)
    request = urllib.request.Request(target, data=body, method="POST", headers={
        "Host": HOST, "User-Agent": USER_AGENT, "Accept": "application/json", "Zotero-API-Version": API_VERSION,
        "Content-Type": content_type, **(headers or {})})
    try:
        response = _OPENER.open(request, timeout=timeout)
    except urllib.error.URLError as e:
        raise ZoteroError("closed", f"Zotero is closed ({type(e.reason).__name__})") from None
    except (http.client.HTTPException, OSError) as e:
        raise ZoteroError("silent", f"Zotero did not answer ({type(e).__name__})") from None
    with response:
        try:
            data = read_bounded(response, ANSWER_MAX, deadline=time.monotonic() + DEADLINE)
        except (Unbounded, OSError) as e:
            raise ZoteroError("silent", f"Zotero did not answer ({type(e).__name__})") from None
        answer = _Answer(response.status, response.headers, data)
    status, sid = answer.status, answer.header("Zotero-Server-ID")
    if status in (401, 403):
        # documentation of the local API: a write with a spent or unknown key answers 401 — authorize again
        raise WriteError("key", "the write key is spent or refused", status=status)
    if status == 412:
        if server_id is not None and sid is not None and sid != server_id:
            raise WriteError("other_zotero", "this is another Zotero", status=412, server_id=sid)
        raise WriteError("changed", "the library has changed", status=412, server_id=sid)
    if status == 428:
        raise WriteError("amemo", "a precondition header is missing", status=428)
    if status == 429:
        raise WriteError("wait", "Zotero asks to wait", status=429)
    if status == 404:
        raise WriteError("update", "no such endpoint", status=404)
    if not 200 <= status < 300:
        raise WriteError("refused", f"Zotero refused with {status}", status=status, server_id=sid)
    return answer


WINDOW = 300.0      # секунд ждать ответа окна разрешения: ответ приходит только после нажатия человека


def authorize(*, server_id: str, base: str = ZOTERO_URL) -> Grant:
    """Окно разрешения Zotero (POST /api/local/authorize, документация местного API: тело с appName и заголовок
    Zotero-Server-ID, без него 428). Ответ ждёт нажатия человека, поэтому срок — WINDOW, а не обычный. Человек
    отказал — WriteError denied; нет адреса (Zotero старше 10.0.6) — update; больше пяти окон за минуту — wait."""
    try:
        answer = _post("local/authorize", json.dumps({"appName": "amemo"}).encode(), base=base,
                       content_type="application/json", headers={"Zotero-Server-ID": server_id}, timeout=WINDOW)
    except WriteError as e:
        if e.kind == "key" and e.status == 403:
            raise WriteError("denied", "the person refused in Zotero", status=403) from None
        raise
    got = _json(answer)
    if not isinstance(got, dict) or not isinstance(got.get("key"), str):
        raise ZoteroError("bad_answer", "no key in the answer of Zotero")
    return Grant(got["key"], bool(got.get("remember")))


def create(objects: list[dict], *, grant: Grant, server_id: str, version: int | None, library: str = "users/0",
           base: str = ZOTERO_URL) -> tuple[dict, int | None]:
    """Создать элементы (не больше 50, родитель раньше вложения): (ответ success/failed, новая версия библиотеки).
    Каждый запрос несёт Zotero-Server-ID и версию библиотеки (If-Unmodified-Since-Version)."""
    if len(objects) > MAX_WRITE:
        raise ValueError(f"at most {MAX_WRITE} objects in a request")
    headers = {"Zotero-API-Key": grant.key, "Zotero-Server-ID": server_id}
    if version is not None:
        headers["If-Unmodified-Since-Version"] = str(version)
    answer = _post(f"{_library(library)}/items", json.dumps(objects, ensure_ascii=False).encode(), base=base,
                   content_type="application/json", headers=headers, server_id=server_id)
    got = _json(answer)
    if not isinstance(got, dict):
        raise ZoteroError("bad_answer", "the answer of Zotero is not an object")
    return got, answer.number("Last-Modified-Version")


def _local_upload(url: str, base: str) -> str:
    """Адрес выгрузки байт, который назвал Zotero: только порт местного API на этом компьютере, без прокси и
    переходов. Zotero пишет в нём localhost; байты уходят туда же, куда и запросы, — на узел base."""
    want, got = urllib.parse.urlsplit(base), urllib.parse.urlsplit(url)
    if got.scheme != "http" or got.netloc not in (want.netloc, f"localhost:{want.port}", f"127.0.0.1:{want.port}"):
        raise ZoteroError("bad_answer", "Zotero named an upload address outside this computer")
    return got._replace(netloc=want.netloc).geturl()


def upload(item: str, data: bytes, *, md5: str, filename: str, mtime: int, grant: Grant, server_id: str,
           library: str = "users/0", base: str = ZOTERO_URL) -> str:
    """Файл вложения тремя шагами документации: объявить (If-None-Match: * — только новый файл, никогда замена),
    отдать байты, подтвердить. Ответ: exists — у Zotero уже есть этот файл, done — передан."""
    path = f"{_library(library)}/items/{_key(item)}/file"
    headers = {"Zotero-API-Key": grant.key, "Zotero-Server-ID": server_id, "If-None-Match": "*"}
    form = urllib.parse.urlencode({"md5": md5, "filename": filename, "filesize": len(data), "mtime": mtime}).encode()
    got = _json(_post(path, form, base=base, content_type="application/x-www-form-urlencoded", headers=headers,
                      server_id=server_id))
    if isinstance(got, dict) and got.get("exists"):
        return "exists"
    if not isinstance(got, dict) or not isinstance(got.get("url"), str) or not isinstance(got.get("uploadKey"), str):
        raise ZoteroError("bad_answer", "no upload address in the answer of Zotero")
    prefix, suffix = str(got.get("prefix") or "").encode(), str(got.get("suffix") or "").encode()
    _post("", prefix + data + suffix, base=base, url=_local_upload(got["url"], base),
          content_type=str(got.get("contentType") or "application/octet-stream"))
    _post(path, urllib.parse.urlencode({"upload": got["uploadKey"]}).encode(), base=base,
          content_type="application/x-www-form-urlencoded", headers=headers, server_id=server_id)
    return "done"


def item(key: str, *, library: str = "users/0", base: str = ZOTERO_URL, server_id: str | None = None) -> dict:
    """Один элемент (после передачи файла amemo читает md5 вложения и сравнивает со своим)."""
    got = _json(_get(f"{_library(library)}/items/{_key(key)}", base=base, server_id=server_id))
    if not isinstance(got, dict):
        raise ZoteroError("bad_answer", "an item of Zotero is not an object")
    return got
