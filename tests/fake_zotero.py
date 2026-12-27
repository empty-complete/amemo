"""Поддельный местный API Zotero для CI (план литературы, раздел 5.1; спецификация, глава 9).

Маленький настоящий http.server на 127.0.0.1, который отвечает так, как ответил Zotero 10.0.11 в живой проверке
24 декабря 2026 года (zotero-live-facts.md). Где та страница и документация расходятся, права страница. Чего на
странице нет, взято из опубликованной документации веб-API и местного API Zotero и помечено словом «документация».
Из кода и трансляторов Zotero здесь ничего нет.

    with fake_zotero.serve(tmp_path) as fake:
        client.state(base=fake.base)

serve при выходе падает, если за тест подделка получила PUT, PATCH или DELETE, POST вне fake.sending() (П2.4:
POST шлют только «Отправить» и «Передать файлы») или просьбу о готовом списке (style=, format=bib — П9.12).

Библиотека — tests/fixtures/zotero (вымышленная) или big_library(3000). Файлы вложений подделка пишет в свою папку
сама, поэтому md5 вложения равен md5 файла, как в живой проверке.

Выключатели сбоев (атрибуты FakeZotero): closed (close()), drop, status, no_version, zotero_version,
server_id (new_server_id()), short_list, bump_after, redirect_to, no_minus_note, break_after_create, wrong_md5;
запись — window, remembered, windows_per_minute. Группы человека — add_group(): без неё список групп пуст.
"""
from __future__ import annotations

import contextlib
import copy
import hashlib
import http.server
import json
import re
import socket
import threading
import time
import uuid
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

import pymupdf

FIXTURES = Path(__file__).parent / "fixtures" / "zotero"
ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ"    # документация: ключи из 8 знаков этого набора
ALLOWED_HOSTS = {"localhost:23119", "127.0.0.1:23119"}   # документация («Zotero 10 для разработчиков»)
MAX_WRITE = 50                                    # документация: не больше 50 объектов в запросе записи


@dataclass
class Request:
    method: str
    path: str
    query: dict
    headers: dict
    body: bytes = b""


@dataclass
class FakeZotero:
    root: Path
    library: dict
    files: dict
    base: str = ""
    # выключатели сбоев
    drop: bool = False                 # соединение закрыто без ответа (как на Origin и Mozilla/)
    status: int | None = None          # любой запрос получает этот статус (403 — доступ не включён)
    no_version: bool = False           # нет заголовка Zotero-API-Version
    zotero_version: str = ""           # X-Zotero-Version; пусто — из библиотеки
    short_list: bool = False           # Total-Results на один больше, чем есть
    bump_after: int | None = None      # версия библиотеки растёт после стольких списков
    redirect_to: str | None = None     # 302 на этот адрес на каждый запрос
    no_minus_note: bool = False        # itemType=-note «не известен»: отдаются все элементы
    break_after_create: bool = False   # запись проходит, а соединение рвётся до ответа
    wrong_md5: bool = False            # после передачи файла у вложения другой md5
    # запись (документация)
    window: str = "allow"              # что человек нажмёт в окне разрешения: allow, always, deny
    windows_per_minute: int = 5
    # группы (документация): номер группы — её библиотека по тем же адресам под groups/<номер>
    groups: dict = field(default_factory=dict)
    group: int | None = None           # у самой группы — её номер
    requests: list = field(default_factory=list)
    violations: list = field(default_factory=list)
    _lock: threading.Lock = field(default_factory=threading.Lock)
    _sending: int = 0
    _lists: int = 0
    _windows: list = field(default_factory=list)
    _keys: dict = field(default_factory=dict)      # ключ записи -> remember
    _uploads: dict = field(default_factory=dict)
    _server: http.server.ThreadingHTTPServer | None = None

    # --- библиотека

    @property
    def user_id(self) -> int:
        return int(self.library["userID"])

    @property
    def server_id(self) -> str:
        return self.library["serverID"]

    @property
    def version(self) -> int:
        return int(self.library["libraryVersion"])

    def items(self) -> dict:
        return {item["key"]: item for item in self.library["items"]}

    def new_server_id(self) -> str:
        """Другая база Zotero: новый Zotero-Server-ID."""
        self.library["serverID"] = str(uuid.uuid4())
        return self.server_id

    def change(self, key: str, **data) -> None:
        """Изменить элемент в Zotero: его версия и версия библиотеки растут."""
        with self._lock:
            self.library["libraryVersion"] = self.version + 1
            item = self.items()[key]
            item["data"].update(data)
            item["version"] = self.version

    def remove(self, key: str) -> None:
        """Удалить элемент из Zotero насовсем (не в корзину)."""
        with self._lock:
            self.library["libraryVersion"] = self.version + 1
            self.library["items"] = [i for i in self.library["items"] if i["key"] != key]

    def add_group(self, number: int, name: str, items: list | None = None, files: dict | None = None) -> "FakeZotero":
        """Библиотека группы: change, remove и items — как у своей."""
        group = FakeZotero(self.root / "groups" / str(number), {
            "name": name, "libraryVersion": max((i["version"] for i in items or []), default=1), "collections": [],
            "items": copy.deepcopy(items or [])}, copy.deepcopy(files or {}), group=number)
        _write_files(group)
        self.groups[number] = group
        return group

    def file_path(self, key: str) -> Path:
        item = self.items()[key]
        return self.root / "storage" / key / item["data"]["filename"]

    # --- проверка теста

    @contextlib.contextmanager
    def sending(self):
        """POST разрешён только здесь: так тест «Отправить» и «Передать файлы» говорит, что пишет он (П2.4)."""
        with self._lock:
            self._sending += 1
        try:
            yield self
        finally:
            with self._lock:
                self._sending -= 1

    def seen(self, method: str | None = None, path: str | None = None) -> list:
        return [r for r in self.requests
                if (method is None or r.method == method) and (path is None or r.path.startswith(path))]

    def close(self) -> None:
        """Zotero закрыт: порт больше не принимает соединений (base остаётся прежним)."""
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None


# --- сборка библиотеки


def _load(name: str):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def _pdf(path: Path, pages: list) -> None:
    doc = pymupdf.open()
    for text in pages:
        doc.new_page().insert_text((72, 72), text, fontname="helv")   # кириллица без шрифта — не важна для md5
    path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(path)


def _epub(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(zipfile.ZipInfo("mimetype"), "application/epub+zip")
        z.writestr("OEBPS/text.xhtml", f"<html><body><p>{text}</p></body></html>")


def _write_files(fake: FakeZotero) -> None:
    for item in fake.library["items"]:
        data = item["data"]
        if data.get("itemType") != "attachment" or not data.get("filename"):
            continue
        spec = fake.files.get(item["key"], {"pages": [f"{data.get('title', '')}"]})
        path = fake.file_path(item["key"])
        if "chars" in spec:
            _epub(path, spec["chars"])
        else:
            _pdf(path, spec["pages"])
        data["md5"] = hashlib.md5(path.read_bytes()).hexdigest()
        data["mtime"] = int(path.stat().st_mtime * 1000)


def big_library(n: int = 3000) -> tuple[dict, dict]:
    """Вымышленная библиотека в n элементов (П9.4): статьи, у каждой третьей — PDF, у каждой пятой — заметка."""
    items, files, made = [], {}, 0
    version = 1

    def key(i: int) -> str:
        out = ""
        for _ in range(8):
            i, r = divmod(i, len(ALPHABET))
            out = ALPHABET[r] + out
        return out

    i = 0
    while made < n:
        parent = key(i)
        version += 1
        items.append({"key": parent, "version": version, "data": {
            "itemType": "journalArticle", "title": f"Условная статья номер {i}",
            "creators": [{"creatorType": "author", "lastName": f"Автор{i % 97}", "firstName": "Тест"}],
            "date": str(1990 + i % 35), "tags": [], "collections": [], "relations": {}}})
        made += 1
        if made < n and i % 3 == 0:
            att = key(i + 1_000_000)
            version += 1
            items.append({"key": att, "version": version, "data": {
                "itemType": "attachment", "parentItem": parent, "linkMode": "imported_file",
                "title": "Full Text PDF", "contentType": "application/pdf", "filename": f"article-{i}.pdf",
                "tags": [], "relations": {}}})
            files[att] = {"pages": [f"Страница одна статьи {i}."], "indexedPages": 1}
            made += 1
        if made < n and i % 5 == 0:
            version += 1
            items.append({"key": key(i + 2_000_000), "version": version, "data": {
                "itemType": "note", "parentItem": parent, "note": f"<p>Заметка {i}</p>", "tags": [],
                "relations": {}}})
            made += 1
        i += 1
    library = {"userID": 7350142, "serverID": str(uuid.UUID(int=n)), "zoteroVersion": "10.0.11",
               "schemaVersion": 44, "libraryVersion": version, "collections": [], "items": items}
    return library, files


# --- ответы


def _wire(fake: FakeZotero, item: dict, base: str) -> dict:
    """Элемент так, как его шлёт Zotero: пустые поля не присылаются (живая проверка), library, links, meta."""
    data = {k: v for k, v in item["data"].items() if v not in ("", None)}
    data["key"], data["version"] = item["key"], item["version"]
    kind, number, name = ("group", fake.group, fake.library["name"]) if fake.group else ("user", fake.user_id, "fake")
    library = f"{kind}s/{number}"
    out = {"key": item["key"], "version": item["version"],
           "library": {"type": kind, "id": number, "name": name, "links": {}},
           "links": {"self": {"href": f"{base}{library}/items/{item['key']}", "type": "application/json"}},
           "meta": {}, "data": data}
    if data.get("itemType") == "attachment" and data.get("filename"):
        path = fake.file_path(item["key"])
        if path.exists():
            out["links"]["enclosure"] = {"type": data.get("contentType", "application/octet-stream"),
                                         "href": path.as_uri(), "title": data["filename"],
                                         "length": path.stat().st_size}
    if data.get("parentItem"):
        out["links"]["up"] = {"href": f"{base}{library}/items/{data['parentItem']}", "type": "application/json"}
    children = sum(1 for i in fake.library["items"] if i["data"].get("parentItem") == item["key"])
    if children:
        out["meta"]["numChildren"] = children
    return out


def _matches(item: dict, item_type: str | None, fake: FakeZotero) -> bool:
    if not item_type:
        return True
    kind = item["data"].get("itemType")
    if item_type.startswith("-"):
        return fake.no_minus_note or kind != item_type[1:]       # документация: «-» — все, кроме
    return kind == item_type


class _Handler(http.server.BaseHTTPRequestHandler):
    fake: FakeZotero
    asked: FakeZotero                  # библиотека, о которой этот запрос чтения: своя или группа
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    # --- общее

    def _record(self, body: bytes = b"") -> Request:
        parts = urlsplit(self.path)
        request = Request(self.command, parts.path, parse_qs(parts.query, keep_blank_values=True),
                          {k.lower(): v for k, v in self.headers.items()}, body)
        with self.fake._lock:
            self.fake.requests.append(request)
        return request

    def _drop(self) -> None:
        """Соединение закрыто без ответа."""
        self.close_connection = True
        with contextlib.suppress(OSError):
            self.connection.shutdown(socket.SHUT_RDWR)

    def _send(self, status: int, body: bytes | str | dict | list = b"", *, headers: dict | None = None,
              content_type: str | None = None) -> None:
        fake = self.fake
        if isinstance(body, (dict, list)):
            body, content_type = json.dumps(body, ensure_ascii=False).encode(), content_type or "application/json"
        elif isinstance(body, str):
            body, content_type = body.encode(), content_type or "text/plain; charset=utf-8"
        self.send_response(status)
        if not fake.no_version:
            self.send_header("Zotero-API-Version", "3")
        self.send_header("Zotero-Schema-Version", str(fake.library.get("schemaVersion", 44)))
        self.send_header("Zotero-Server-ID", fake.server_id)
        self.send_header("X-Zotero-Version", fake.zotero_version or fake.library.get("zoteroVersion", "10.0.11"))
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        if content_type:
            self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        with contextlib.suppress(OSError):
            self.wfile.write(body)

    def _gate(self, request: Request) -> bool:
        """Что Zotero проверяет до адреса. True — ответ уже дан. Адрес для байтов файла — не местный API."""
        fake, h = self.fake, request.headers
        upload = request.path.startswith("/fake-upload/")
        if h.get("host") not in ALLOWED_HOSTS and not upload:
            self._send(400, "Bad request")                      # живая проверка: чужой Host
            return True
        if ("origin" in h or h.get("user-agent", "").startswith("Mozilla/")) and "zotero-allowed-request" not in h:
            self._drop()                                         # живая проверка: без ответа
            return True
        if fake.drop:
            self._drop()
            return True
        if fake.redirect_to:
            self._send(302, headers={"Location": fake.redirect_to})
            return True
        if fake.status is not None:
            self._send(fake.status, "Forbidden" if fake.status == 403 else "Error")
            return True
        return False

    def _body(self) -> bytes:
        length = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(length) if length else b""

    # --- методы

    def do_GET(self):
        request = self._record()
        if not self._gate(request):
            self._get(request)

    def do_POST(self):
        request = self._record(self._body())
        fake = self.fake
        with fake._lock:
            sending = fake._sending > 0
        if not sending:
            fake.violations.append(f"POST {request.path} outside «Отправить»")
        if not self._gate(request):
            self._post(request)

    def _forbidden_method(self):
        request = self._record(self._body())
        self.fake.violations.append(f"{request.method} {request.path}: amemo never changes or removes in Zotero")
        self._send(405, "Method not allowed")

    do_PUT = do_PATCH = do_DELETE = _forbidden_method

    # --- чтение

    def _library(self, rest: str) -> tuple[str | None, str]:
        m = re.fullmatch(r"(users|groups)/(\d+)/?(.*)", rest)
        if not m:
            return None, rest
        return f"{m.group(1)}/{m.group(2)}", m.group(3)

    def _get(self, request: Request) -> None:
        fake, q = self.fake, {k: v[-1] for k, v in request.query.items()}
        if not request.path.startswith("/api/"):
            return self._send(404, "Not found")
        if "style" in q or q.get("format") in ("bib", "citation"):
            fake.violations.append(f"GET {request.path}?{q}: amemo never asks Zotero for a formatted list")
            return self._send(400, "Invalid style")    # живая проверка: незнакомый стиль Zotero ищет на zotero.org
        rest = request.path[len("/api/"):]
        if rest == "":
            return self._send(200, "Nothing to see here.")      # тело не важно: важны заголовки
        if rest in ("itemTypes", "itemFields", "creatorFields", "schema"):
            return self._send(200, _SCHEMA[rest])
        library, rest = self._library(rest)
        if library is None:
            return self._send(404, "No endpoint found")
        kind, number = library.split("/")
        if kind == "users" and int(number) not in (0, fake.user_id):
            return self._send(400, "Invalid user ID")           # живая проверка: другой номер — 400
        self.asked = fake
        if kind == "groups":
            if int(number) not in fake.groups:
                return self._send(404, "Group not found")       # документация: незнакомая группа — 404
            fake = self.asked = fake.groups[int(number)]
        base = self._base()
        items = fake.items()
        live = [i for i in fake.library["items"] if not i["data"].get("deleted")]
        m = re.fullmatch(r"items/([A-Z0-9]{8})(/.*)?", rest)
        if rest in ("items", "items/top", "items/trash"):
            chosen = {"items": live,
                      "items/top": [i for i in live if not i["data"].get("parentItem")],
                      "items/trash": [i for i in fake.library["items"] if i["data"].get("deleted")]}[rest]
            return self._list(request, q, chosen)
        if m and m.group(1) in items:
            key, tail = m.group(1), m.group(2) or ""
            item = items[key]
            if tail == "":
                return self._send(200, _wire(fake, item, base),
                                  headers={"Last-Modified-Version": str(item["version"])})
            if tail == "/children":
                return self._list(request, q, [i for i in live if i["data"].get("parentItem") == key])
            if tail in ("/file", "/file/view", "/file/view/url"):
                path = fake.file_path(key) if item["data"].get("filename") else None
                if path is None or not path.exists():
                    return self._send(404, "Not found")
                if tail == "/file/view/url":
                    return self._send(200, path.as_uri())       # живая проверка: 200 и адрес текстом
                return self._send(302, headers={"Location": path.as_uri()})   # живая проверка: 302 на file:///
            if tail == "/fulltext":
                return self._fulltext(key)
            return self._send(404, "No endpoint found")
        if m:
            return self._send(404, "Not found")
        if rest == "collections":
            return self._list(request, q, fake.library["collections"], wire=lambda c: {**c, "data": {
                **c["data"], "key": c["key"], "version": c["version"]}})
        cm = re.fullmatch(r"collections/([A-Z0-9]{8})/items(/top)?", rest)
        if cm:                                                   # документация; убранная коллекция — 404
            if cm.group(1) not in {c["key"] for c in fake.library["collections"]}:
                return self._send(404, "Collection not found")
            chosen = [i for i in live if cm.group(1) in i["data"].get("collections", [])
                      and not (cm.group(2) and i["data"].get("parentItem"))]
            return self._list(request, q, chosen)
        if rest == "tags":
            tags = sorted({t["tag"] for i in live for t in i["data"].get("tags", [])})
            return self._list(request, q, [{"tag": t, "meta": {"type": 0}} for t in tags], wire=lambda t: t,
                              versioned=False)
        if rest == "groups":
            named = [{"id": n, "version": g.version, "data": {"id": n, "version": g.version, "name": g.library["name"]}}
                     for n, g in fake.groups.items()]
            return self._list(request, q, named, wire=lambda g: g, versioned=False)
        if rest == "fulltext":                                   # живая проверка: ключи и версии
            since = int(q.get("since") or 0)
            known = {k: items[k]["version"] for k, spec in fake.files.items()
                     if k in items and spec.get("fulltext", True) and items[k]["version"] > since}
            return self._send(200, known, headers={"Last-Modified-Version": str(fake.version)})
        # /deleted и /items/new у местного Zotero нет (живая проверка)
        return self._send(404, "No endpoint found")

    def _base(self) -> str:
        return self.fake.base

    def _list(self, request: Request, q: dict, chosen: list, *, wire=None, versioned: bool = True) -> None:
        fake = self.asked
        with fake._lock:
            fake._lists += 1
            if fake.bump_after is not None and fake._lists > fake.bump_after:
                fake.library["libraryVersion"] = fake.version + 1     # библиотеку поменяли посередине чтения
        chosen = [i for i in chosen if _matches(i, q.get("itemType"), fake)] if versioned and wire is None else chosen
        if versioned and "since" in q:
            chosen = [i for i in chosen if i["version"] > int(q["since"])]
        total = len(chosen) + (1 if fake.short_list else 0)
        headers = {"Total-Results": str(total), "Last-Modified-Version": str(fake.version)}
        fmt = q.get("format", "json")
        if fmt == "versions":                                    # документация: не делится на страницы
            return self._send(200, {i["key"]: i["version"] for i in chosen}, headers=headers)
        if fmt == "keys":
            return self._send(200, "\n".join(i["key"] for i in chosen) + "\n", headers=headers)
        start, limit = int(q.get("start") or 0), q.get("limit")
        limit = int(limit) if limit else 25                      # документация: 25 по умолчанию; предела 100 нет
        page = chosen[start:start + limit]
        headers["Link"] = self._link(request, start, limit, total)
        if fmt in ("ris", "biblatex", "csljson"):                # живая проверка: работают; amemo их не просит
            return self._send(200, [] if fmt == "csljson" else "", headers=headers)
        if fmt != "json":
            return self._send(400, f"Invalid 'format' value '{fmt}'")
        return self._send(200, [(wire or (lambda i: _wire(fake, i, self._base())))(i) for i in page], headers=headers)

    def _link(self, request: Request, start: int, limit: int, total: int) -> str:
        def at(s: int) -> str:
            query = {k: v[-1] for k, v in request.query.items() if k != "start"}
            query["start"] = str(s)
            return self.fake.base.rstrip("/").rsplit("/api", 1)[0] + request.path + "?" + "&".join(
                f"{k}={quote(str(v))}" for k, v in query.items())
        links = []
        if start + limit < total:
            links.append(f'<{at(start + limit)}>; rel="next"')
            links.append(f'<{at(max(0, (total - 1) // limit * limit))}>; rel="last"')
        links.append(f'<{self.fake.base}>; rel="alternate"')
        return ", ".join(links)

    def _fulltext(self, key: str) -> None:
        fake = self.asked
        spec = fake.files.get(key)
        if not spec or not spec.get("fulltext", True):
            return self._send(404, "Not found")                  # у нового файла текста ещё нет
        version = {"Last-Modified-Version": str(fake.items()[key]["version"])}
        if "chars" in spec:
            chars = spec["chars"]
            indexed = min(int(spec.get("indexedChars", len(chars))), len(chars))
            return self._send(200, {"content": chars[:indexed], "indexedChars": indexed, "totalChars": len(chars)},
                              headers=version)
        pages = spec["pages"]
        indexed = min(int(spec.get("indexedPages", len(pages))), len(pages))
        return self._send(200, {"content": "\f".join(pages[:indexed]), "indexedPages": indexed,
                                "totalPages": len(pages)}, headers=version)

    # --- запись (документация; ответы настоящего Zotero — после строк 1–4 раздела 5.2 плана)

    def _post(self, request: Request) -> None:
        fake = self.fake
        if request.path.startswith("/fake-upload/"):
            return self._upload_bytes(request)
        rest = request.path[len("/api/"):] if request.path.startswith("/api/") else None
        if rest == "local/authorize":
            # документация: тело с appName и заголовок Zotero-Server-ID; без заголовка — 428
            if "zotero-server-id" not in request.headers:
                return self._send(428, "Zotero-Server-ID required")
            try:
                app = json.loads(request.body or b"{}").get("appName")
            except (ValueError, AttributeError):
                app = None
            if not isinstance(app, str) or not app:
                return self._send(400, "appName required")
            return self._authorize()
        library, rest = self._library(rest or "")
        if library is None:
            return self._send(404, "No endpoint found")
        key = request.headers.get("zotero-api-key") or request.headers.get("authorization", "").removeprefix(
            "Bearer ")
        with fake._lock:
            if key not in fake._keys:
                # документация: ключ погас или не выдан — 401 с WWW-Authenticate
                return self._send(401, "Invalid key",
                                  headers={"WWW-Authenticate": 'Zotero-API-Key realm="Zotero Local API"'})
        if "zotero-server-id" not in request.headers:
            return self._send(428, "Zotero-Server-ID required")
        if request.headers["zotero-server-id"] != fake.server_id:
            return self._send(412, "Library has changed")         # с другим id в ответе: это другой Zotero
        unmodified = request.headers.get("if-unmodified-since-version")
        if unmodified is not None and int(unmodified) != fake.version:
            return self._send(412, "Library has been modified since specified version")
        if rest == "items":
            return self._create(request, key)
        m = re.fullmatch(r"items/([A-Z0-9]{8})/file", rest)
        if m:
            return self._file(request, key, m.group(1))
        return self._send(404, "No endpoint found")

    def _authorize(self) -> None:
        fake, now = self.fake, time.monotonic()
        with fake._lock:
            fake._windows = [t for t in fake._windows if now - t < 60] + [now]
            if len(fake._windows) > fake.windows_per_minute:
                return self._send(429, "Too many requests", headers={"Retry-After": "60"})
            if fake.window == "deny":
                return self._send(403, "Access denied")
            key = uuid.uuid4().hex
            remember = fake.window == "always"
            fake._keys[key] = remember
        return self._send(200, {"key": key, "remember": remember})

    def _spend(self, key: str) -> None:
        """Ключ на один раз гаснет после первой записи, которая прошла проверку (документация)."""
        with self.fake._lock:
            if not self.fake._keys.get(key):
                self.fake._keys.pop(key, None)

    def _create(self, request: Request, key: str) -> None:
        fake = self.fake
        try:
            objects = json.loads(request.body)
        except ValueError:
            return self._send(400, "Invalid JSON")
        if not isinstance(objects, list):
            return self._send(400, "Uploaded data must be a JSON array")
        if len(objects) > MAX_WRITE:
            return self._send(413, f"Only {MAX_WRITE} objects can be saved in a single request")
        self._spend(key)
        success, successful, failed = {}, {}, {}
        with fake._lock:
            items = fake.items()
            for n, obj in enumerate(objects):
                new = obj.get("key") or "".join(ALPHABET[b % len(ALPHABET)] for b in uuid.uuid4().bytes[:8])
                if not re.fullmatch(f"[{ALPHABET}]{{8}}", new) or new in items:
                    failed[str(n)] = {"key": new, "code": 409, "message": "Item already exists"}
                    continue
                fake.library["libraryVersion"] = fake.version + 1
                item = {"key": new, "version": fake.version,
                        "data": {k: v for k, v in obj.items() if k not in ("key", "version")}}
                fake.library["items"].append(item)
                items[new] = item
                success[str(n)] = new
                successful[str(n)] = {"key": new, "version": fake.version, "data": item["data"]}
        if fake.break_after_create:
            return self._drop()
        return self._send(200, {"success": success, "successful": successful, "unchanged": {}, "failed": failed},
                          headers={"Last-Modified-Version": str(fake.version)})

    def _file(self, request: Request, key: str, item_key: str) -> None:
        """Три шага (документация): объявить md5, имя, размер, время; отдать байты; подтвердить."""
        fake = self.fake
        form = {k: v[-1] for k, v in parse_qs(request.body.decode("utf-8", "replace")).items()}
        item = fake.items().get(item_key)
        if item is None or item["data"].get("itemType") != "attachment":
            return self._send(404, "Not found")
        if request.headers.get("if-none-match") != "*":
            return self._send(428, "If-None-Match: * required")   # amemo только добавляет, не заменяет
        self._spend(key)
        if "upload" in form:
            upload = fake._uploads.pop(form["upload"], None)
            if upload is None or upload["item"] != item_key or upload["bytes"] is None:
                return self._send(400, "Invalid upload key")
            path = fake.root / "storage" / item_key / upload["filename"]
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(upload["bytes"])
            with fake._lock:
                fake.library["libraryVersion"] = fake.version + 1
                item["data"].update(filename=upload["filename"], mtime=int(upload["mtime"]),
                                    md5="0" * 32 if fake.wrong_md5 else hashlib.md5(upload["bytes"]).hexdigest())
                item["version"] = fake.version
            return self._send(204, headers={"Last-Modified-Version": str(fake.version)})
        if item["data"].get("md5") == form.get("md5"):
            return self._send(200, {"exists": 1})
        upload_key = uuid.uuid4().hex
        fake._uploads[upload_key] = {"item": item_key, "md5": form.get("md5"), "filename": form.get("filename", ""),
                                     "mtime": form.get("mtime", "0"), "bytes": None}
        return self._send(200, {"url": f"{fake.base.rsplit('/api/', 1)[0]}/fake-upload/{upload_key}",
                                "contentType": "application/octet-stream", "prefix": "", "suffix": "",
                                "uploadKey": upload_key})

    def _upload_bytes(self, request: Request) -> None:
        upload = self.fake._uploads.get(request.path.rsplit("/", 1)[-1])
        if upload is None:
            return self._send(404, "Not found")
        upload["bytes"] = request.body
        return self._send(201)


_SCHEMA = {   # малая часть открытой схемы: подделке хватает, чтобы адреса были
    "itemTypes": [{"itemType": t, "localized": t} for t in
                  ("annotation", "attachment", "book", "bookSection", "journalArticle", "note", "report", "standard")],
    "itemFields": [{"field": f, "localized": f} for f in
                   ("title", "date", "DOI", "ISBN", "publisher", "publicationTitle", "volume", "issue", "pages")],
    "creatorFields": [{"field": f, "localized": f} for f in ("firstName", "lastName", "name")],
    "schema": {"version": 44, "itemTypes": [], "meta": {}, "locales": {}},
}


@contextlib.contextmanager
def serve(root: Path, library: tuple[dict, dict] | None = None, *, check: bool = True, port: int = 0):
    """Поддельный Zotero на 127.0.0.1 со своей папкой файлов в root. При выходе — проверка П2.4 и П9.12. port —
    свой порт (0 — любой свободный); 23119 — тот, где служба ищет настоящий Zotero (e2e, python fake_zotero.py)."""
    lib, files = library if library is not None else (_load("library.json"), _load("files.json"))
    fake = FakeZotero(Path(root) / "zotero", copy.deepcopy(lib), copy.deepcopy(files))
    _write_files(fake)
    handler = type("Handler", (_Handler,), {"fake": fake})
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    server.daemon_threads = True
    fake._server = server
    fake.base = f"http://127.0.0.1:{server.server_port}/api/"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield fake
    finally:
        fake.close()
    if check and fake.violations:
        raise AssertionError("the fake Zotero got requests amemo must never send: " + "; ".join(fake.violations))


if __name__ == "__main__":      # e2e (web/e2e/service/zotero-read.spec.ts): подделка на порту настоящего Zotero
    import argparse
    import sys
    import tempfile

    parser = argparse.ArgumentParser(description="the fake local Zotero API of the tests, until it is stopped")
    parser.add_argument("--port", type=int, default=23119)
    parser.add_argument("--window", choices=("allow", "always", "deny"), default="allow",
                        help="what the person presses in the window of permission (zotero-send.spec.ts)")
    parser.add_argument("--wrong-md5", action="store_true", help="a sent file gets another md5")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder, serve(Path(folder), port=args.port) as running:
        running.window, running.wrong_md5 = args.window, args.wrong_md5
        print(f"fake Zotero on {running.base}", flush=True)
        try:
            threading.Event().wait()
        except KeyboardInterrupt:
            sys.exit(0)
