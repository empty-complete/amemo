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
import json
import logging
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from urllib.parse import urlencode

import psycopg
from psycopg.types.json import Jsonb

from . import canon, records
from .ids import uuid7

log = logging.getLogger("amemo.sync")

FORMAT = "amem.sync/1"
SYNC_AGENT = "model:amemo-sync"         # агент действий самой синхронизации (папки, снятые дубликаты связей)
DOCS_MAX = 20_000
PAYLOAD_MAX = 1 << 20
STRING_MAX = 100_000
BODY_MAX = 64 << 20
STATES = ("in_sync", "offline", "revoked", "other_server", "history_changed", "format_newer", "conflict")
STOPPED = ("revoked", "other_server", "history_changed", "format_newer")   # обмен ждёт человека
ORDER = ("person", "changeset", "object", "folder", "record", "revision", "link", "review")
STATUSES = ("draft", "needs_review", "auto_verified", "verified", "rejected", "deprecated", "superseded")
REVIEW_STATES = ("none", "pending", "accepted", "declined")
ITEM_STATES = ("queued", "claimed", "done", "obsolete")


class SyncError(ValueError):
    """Отказ обмена: state — состояние связи, в которое он переводит (conflict, offline, …), code — для службы."""

    def __init__(self, message: str, *, state: str = "conflict", code: str = "sync_conflict", status: int = 409):
        super().__init__(message)
        self.state, self.code, self.status = state, code, status


# --- транспорт ---

@dataclass
class Answer:
    status: int
    body: bytes
    content_type: str = "application/json"

    def json(self):
        try:
            return json.loads(self.body or b"null")
        except ValueError:
            raise SyncError("the server answered with something that is not JSON") from None


class TransportError(OSError):
    """Нет связи: адрес не отвечает, обрыв, тайм-аут."""


class Transport:
    """Запрос к серверу команды: request(method, path, params, json, data, headers) → Answer; нет связи —
    TransportError. Токен и адрес — у реализации."""

    def request(self, method: str, path: str, *, params: dict | None = None, json_body=None, data: bytes | None = None,
                headers: dict | None = None) -> Answer:
        raise NotImplementedError


class UrlTransport(Transport):
    """urllib без переадресаций (remote._OPENER): токен не уходит на чужой адрес и не идёт по http."""

    def __init__(self, url: str, token: str, timeout: float = 60.0):
        self.url, self.token, self.timeout = url, token, timeout

    def request(self, method, path, *, params=None, json_body=None, data=None, headers=None) -> Answer:
        import urllib.error
        import urllib.request

        from . import remote

        url = self.url + path + (("?" + urlencode(params)) if params else "")
        head = {"Accept": "application/json", **(headers or {})}
        if json_body is not None:
            data = json.dumps(json_body, ensure_ascii=False).encode()
            head["Content-Type"] = "application/json"
        elif data is not None:
            head["Content-Type"] = "application/octet-stream"
        request = urllib.request.Request(url, data=data, method=method, headers=head)
        request.add_unredirected_header("Authorization", f"Bearer {self.token}")
        try:
            with remote._open(request, self.timeout) as response:
                return Answer(response.status, _read(response), response.headers.get("Content-Type", ""))
        except urllib.error.HTTPError as e:
            return Answer(e.code, e.read() or b"", e.headers.get("Content-Type", "") if e.headers else "")
        except (urllib.error.URLError, OSError) as e:
            raise TransportError(str(getattr(e, "reason", e))) from None


def _read(response) -> bytes:
    chunks, size = [], 0
    while chunk := response.read(1 << 16):
        size += len(chunk)
        if size > BODY_MAX:
            raise SyncError(f"the answer of the server is larger than {BODY_MAX} bytes")
        chunks.append(chunk)
    return b"".join(chunks)


def transport_for(conn: psycopg.Connection, name: str) -> Transport:
    row = conn.execute("SELECT url, token FROM remote WHERE name = %s", (name,)).fetchone()
    if row is None:
        raise SyncError(f"no connected crystal {name!r}", code="not_found", status=404)
    return UrlTransport(row[0], row[1])


# --- режимы записи ---

@contextlib.contextmanager
def local_writes(conn: psycopg.Connection) -> Iterator[None]:
    """Своя запись в подключённый кристалл (новая без сети, исправление неотправленной, публикация): сторож пускает
    только записи, которых сервер ещё не знает. Вся работа внутри — одна транзакция."""
    with conn.transaction():
        conn.execute("SELECT set_config('amemo.sync', 'local', true)")
        yield


@contextlib.contextmanager
def applying(conn: psycopg.Connection) -> Iterator[None]:
    with conn.transaction():
        conn.execute("SELECT set_config('amemo.sync', 'apply', true)")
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


def set_state(conn: psycopg.Connection, remote_id: uuid.UUID, state: str, error: str | None = None) -> None:
    conn.execute("UPDATE remote SET sync_state = %s, sync_error = %s WHERE id = %s",
                 (state, (error or "")[:2000] or None, remote_id))


def _classify(answer: Answer) -> SyncError:
    try:
        problem = answer.json() or {}
    except SyncError:
        problem = {}
    detail = (problem.get("detail") or problem.get("title") or "") if isinstance(problem, dict) else ""
    code = problem.get("code") if isinstance(problem, dict) else None
    if answer.status == 401 or (answer.status == 403 and code in ("forbidden", "auth_required")):
        return SyncError(f"access was revoked: {detail}", state="revoked", code="revoked", status=403)
    if answer.status == 409 and code == "cursor_unknown":
        return SyncError(detail or "the change log of the server is not the one this copy follows",
                         state="history_changed", code="history_changed")
    if answer.status >= 500 or answer.status == 429:
        return SyncError(f"the server answered {answer.status}: {detail}", state="offline", code="unreachable",
                         status=503)
    return SyncError(f"the server answered {answer.status}: {detail}", state="conflict", code=code or "sync_conflict")


def _call(transport: Transport, method: str, path: str, **kw) -> Answer:
    try:
        answer = transport.request(method, path, **kw)
    except TransportError as e:
        raise SyncError(f"no connection: {e}", state="offline", code="unreachable", status=503) from None
    if answer.status >= 300:
        raise _classify(answer)
    return answer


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


def validate(batch, remote: Remote, known: set[uuid.UUID]) -> list[dict]:
    """Порция до транзакции: формат, база, кристалл, отметка, размеры, перечисления, id, хэш каждой ревизии;
    ссылки ревизий, связей и пунктов — на записи этой порции или уже известные серверные записи кристалла.
    Нарушение — SyncError (conflict); вернуть документы в порядке применения."""
    body = _format(batch)
    if str(body.get("base")) != str(remote.base):
        raise SyncError("the server has another base: it was rebuilt or this is another server — connect again",
                        state="other_server", code="other_server")
    if str(body.get("crystal")) != str(remote.crystal):
        raise SyncError("the batch is for another crystal")
    if body.get("after") != remote.cursor:
        raise SyncError("the batch does not start at the position of this copy")
    if not isinstance(body.get("next"), int) or body["next"] < remote.cursor:
        raise SyncError("the batch moves the position backwards")
    docs = body.get("documents")
    if not isinstance(docs, list) or len(docs) > DOCS_MAX:
        raise SyncError(f"documents: a list of up to {DOCS_MAX} is required")
    if docs and body.get("mark") is None:
        raise SyncError("a batch with documents carries the mark of its position")
    records_in = set()
    for d in docs:
        if not isinstance(d, dict) or d.get("type") not in ORDER:
            raise SyncError("a document of an unknown type")
        if d["type"] == "record":
            records_in.add(_uuid(d.get("id"), "record.id"))
    inside = records_in | known

    def mine(value, what):
        if _uuid(value, what) not in inside:
            raise SyncError(f"{what}: {value} is not a record of the connected crystal")

    for d in docs:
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
                if v.get("digest") is not None:
                    _str(v["digest"], "object.versions[].digest", limit=80)
                    if not v["digest"].startswith("sha256:") or len(v["digest"]) != 71:
                        raise SyncError("object.versions[].digest: sha256:<64 hex> is required")
        elif t == "folder":
            _str(d.get("path"), "folder.path", null=False, limit=900)
        elif t == "record":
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
            _uuid(d.get("id"), "revision.id")
            mine(d.get("record"), "revision.record")
            _uuid(d.get("changeset"), "revision.changeset")
            _enum(d.get("review_state"), REVIEW_STATES, "revision.review_state")
            if not isinstance(d.get("n"), int) or d["n"] < 1:
                raise SyncError("revision.n: a whole number from 1")
            payload = d.get("payload")
            if not isinstance(payload, dict) or len(json.dumps(payload, ensure_ascii=False)) > PAYLOAD_MAX:
                raise SyncError(f"revision {d['id']}: the body is missing or larger than {PAYLOAD_MAX}")
            try:
                same = canon.content_hash(payload) == d.get("content_hash")
            except canon.CanonError:
                same = False
            if not same:
                raise SyncError(f"revision {d['id']}: the body does not match its content hash")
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
    rank = {t: i for i, t in enumerate(ORDER)}
    return sorted(docs, key=lambda d: (rank[d["type"]], d.get("record") or "", d.get("n") or 0))


# --- применение порции ---

class _Apply:
    """Применение документов одной порции в транзакции вызывающего (amemo.sync = 'apply')."""

    def __init__(self, conn, remote: Remote, docs: list[dict]):
        self.conn, self.remote = conn, remote
        self.uids: dict[str, uuid.UUID] = {}          # агент сервера person:… → uid
        for d in docs:
            if d["type"] == "person" and d.get("agent"):
                self.uids[d["agent"]] = _uuid(d["uid"], "person.uid")
        self.agents: dict[str, str] = {}

    def agent(self, server_agent: str | None) -> str | None:
        """Локальное имя агента сервера: человек, у которого здесь своё имя (сам участник), — оно; имя, занятое здесь
        другим человеком, — с приставкой uid; иначе — то же имя. Модели — как есть."""
        if server_agent is None:
            return None
        if server_agent in self.agents:
            return self.agents[server_agent]
        local = server_agent
        uid = self.uids.get(server_agent)
        if server_agent.startswith("person:") and uid is not None:
            own = self.conn.execute("SELECT agent FROM person WHERE uid = %s", (uid,)).fetchone()
            if own is not None and own[0]:
                local = own[0]
            else:
                taken = self.conn.execute("SELECT uid FROM person WHERE agent = %s", (server_agent,)).fetchone()
                if taken is not None and taken[0] != uid:
                    local = f"{server_agent}.{uid.hex[:8]}"
        if len(local) > 200:
            raise SyncError(f"agent {server_agent!r}: not a name")
        try:
            with self.conn.transaction():
                self.conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (local,))
        except psycopg.errors.CheckViolation:
            raise SyncError(f"agent {server_agent!r}: not a name") from None
        self.agents[server_agent] = local
        return local

    def person(self, d: dict) -> None:
        self.conn.execute("INSERT INTO person (uid, name) VALUES (%s, %s) ON CONFLICT (uid) DO UPDATE "
                          "SET name = EXCLUDED.name WHERE person.agent IS NULL AND EXCLUDED.name IS NOT NULL",
                          (d["uid"], d.get("name")))

    def changeset(self, d: dict) -> None:
        if d.get("person") is not None:
            self.conn.execute("INSERT INTO person (uid) VALUES (%s) ON CONFLICT (uid) DO NOTHING", (d["person"],))
        self.conn.execute(
            "INSERT INTO changeset (id, agent, reason, state, check_report, created_at, person) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING",
            (d["id"], self.agent(d["agent"]), d.get("reason"), d["state"],
             Jsonb(d["check_report"]) if d.get("check_report") is not None else None, d["created_at"], d.get("person")))

    def object(self, d: dict) -> None:
        row = self.conn.execute("SELECT kind FROM object WHERE id = %s", (d["id"],)).fetchone()
        if row is None:
            self.conn.execute(
                "INSERT INTO object (id, kind, original_name, media_type, format_puid, url, retrieved_at, created_at) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                (d["id"], d["kind"], d.get("original_name"), d.get("media_type"), d.get("format_puid"), d.get("url"),
                 d.get("retrieved_at"), d["created_at"]))
        elif row[0] != d["kind"]:
            raise SyncError(f"the object {d['id']} is of another kind here")
        for v in d.get("versions") or []:
            have = self.conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                                     (d["id"], v["n"])).fetchone()
            if have is None:
                self.conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                                  "VALUES (%s, %s, %s, %s, %s, %s)",
                                  (d["id"], d["kind"], v["n"], v.get("digest"), v.get("size"), v["recorded_at"]))
            elif have[0] != v.get("digest"):
                raise SyncError(f"the object {d['id']} has another file in version {v['n']} here")

    def folder(self, d: dict) -> None:
        self.conn.execute("INSERT INTO folder (path, created_at, created_by) VALUES (%s, %s, %s) "
                          "ON CONFLICT (path) DO NOTHING", (d["path"], d["created_at"], self.agent(SYNC_AGENT)))

    def record(self, d: dict) -> None:
        row = self.conn.execute("SELECT crystal FROM atom WHERE id = %s", (d["id"],)).fetchone()
        if row is not None and row[0] != self.remote.crystal:
            raise SyncError(f"the record {d['id']} exists here in another crystal: the batch is not applied")
        if row is None:
            self.conn.execute("INSERT INTO atom (id, kind, status, created_at, status_changed_at, folder, crystal) "
                              "VALUES (%s, %s, %s, %s, %s, %s, %s)",
                              (d["id"], d["kind"], d["status"], d["created_at"], d["status_changed_at"],
                               d.get("folder"), self.remote.crystal))
        else:
            self.conn.execute("UPDATE atom SET status = %s, status_changed_at = %s, folder = %s WHERE id = %s "
                              "AND (status, status_changed_at, folder) IS DISTINCT FROM (%s, %s::timestamptz, %s)",
                              (d["status"], d["status_changed_at"], d.get("folder"), d["id"], d["status"],
                               d["status_changed_at"], d.get("folder")))
        for s in d.get("status_log") or []:
            self.conn.execute("INSERT INTO status_log (id, target, record_id, status, agent, reason, changed_at) "
                              "VALUES (%s, 'atom', %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING",
                              (s["id"], d["id"], s["status"], self.agent(s["agent"]), s.get("reason"),
                               s["changed_at"]))
        for s in d.get("folder_log") or []:
            self.conn.execute("INSERT INTO folder_log (id, target, record_id, folder_from, folder_to, agent, changed_at)"
                              " VALUES (%s, 'atom', %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING",
                              (s["id"], d["id"], s.get("folder_from"), s.get("folder_to"), self.agent(s["agent"]),
                               s["changed_at"]))
        self.known(d["id"], "atom")

    def known(self, ref, kind: str) -> None:
        self.conn.execute("INSERT INTO sync_known (ref, remote, kind) VALUES (%s, %s, %s) ON CONFLICT (ref) DO NOTHING",
                          (ref, self.remote.id, kind))

    def revision(self, d: dict) -> None:
        have = self.conn.execute("SELECT atom_id, n, content_hash, review_state FROM atom_revision WHERE id = %s",
                                 (d["id"],)).fetchone()
        record_id = _uuid(d["record"], "revision.record")
        if have is not None:
            if (have[0], have[1], have[2]) != (record_id, d["n"], d["content_hash"]):
                raise SyncError(f"the revision {d['id']} differs here: the batch is not applied")
            if have[3] == "pending" and d["review_state"] in ("accepted", "declined"):
                self.conn.execute("UPDATE atom_revision SET review_state = %s, reviewed_by = %s, reviewed_at = %s "
                                  "WHERE id = %s", (d["review_state"], self.agent(d["reviewed_by"]),
                                                    d["reviewed_at"], d["id"]))
                self.project(record_id)
            return
        clash = self.conn.execute("SELECT id FROM atom_revision WHERE atom_id = %s AND n = %s",
                                  (record_id, d["n"])).fetchone()
        if clash is not None:
            raise SyncError(f"the record {record_id} has another revision {d['n']} here: the batch is not applied")
        body = d["payload"]
        self.conn.execute(
            "INSERT INTO atom_revision (id, atom_id, n, schema_version, payload, content_hash, changeset_id, "
            "valid_from, valid_to, recorded_at, review_state, reviewed_by, reviewed_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (d["id"], record_id, d["n"], d["schema_version"], Jsonb(body), d["content_hash"], d["changeset"],
             d.get("valid_from"), d.get("valid_to"), d["recorded_at"], d["review_state"],
             self.agent(d.get("reviewed_by")), d.get("reviewed_at")))
        if d.get("verbatim"):
            self.conn.execute("INSERT INTO revision_verbatim (revision_id, target, strings) VALUES (%s, 'atom', %s)",
                              (d["id"], Jsonb(d["verbatim"])))
        records._project_atom(self.conn, _uuid(d["id"], "revision.id"), body)
        for s in d.get("sources") or []:
            self.conn.execute(
                "INSERT INTO source (id, atom_revision_id, position, object_id, object_version, selectors, quote, "
                "edition_id, role, verdict, page, anchor, checked_at) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (s["id"], d["id"], s["position"], s["object_id"], s["object_version"],
                 Jsonb(s["selectors"]) if s.get("selectors") is not None else None, s.get("quote"),
                 s.get("edition_id"), s.get("role"), s.get("verdict"), s.get("page"), s.get("anchor"),
                 s.get("checked_at")))
        self.project(record_id)

    def project(self, record_id: uuid.UUID) -> None:
        """Проекции записи из её текущей ревизии (ключ, вид, редакция, поиск). Ключ, который в кристалле занят
        неотправленной записью, снимается с неё (её тело не меняется; сервер её с этим ключом всё равно не примет);
        занят записью, которую сервер знает, — порция не применяется."""
        from . import search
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
        have = self.conn.execute("SELECT retired_at FROM link WHERE id = %s", (d["id"],)).fetchone()
        if have is None:
            try:
                with self.conn.transaction():
                    self._insert_link(d)
            except psycopg.errors.UniqueViolation:
                self._retire_local_duplicate(d)
                self._insert_link(d)
        elif have[0] is None and d.get("retired_at") is not None:
            self.conn.execute("UPDATE link SET retired_at = %s, retired_by = %s WHERE id = %s",
                              (d["retired_at"], d["retired_by"], d["id"]))
        self.known(d["id"], "link")

    def _insert_link(self, d: dict) -> None:
        self.conn.execute(
            "INSERT INTO link (id, rel, src_atom, dst_atom, note, qualifiers, confidence, changeset_id, agent, "
            "created_at, retired_at, retired_by) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (d["id"], d["rel"], d["src"], d["dst"], Jsonb(d["note"]) if d.get("note") is not None else None,
             Jsonb(d["qualifiers"]) if d.get("qualifiers") is not None else None, d.get("confidence"),
             d["changeset"], self.agent(d["agent"]), d["created_at"], d.get("retired_at"), d.get("retired_by")))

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

    def review(self, d: dict) -> None:
        have = self.conn.execute("SELECT state FROM review_item WHERE id = %s", (d["id"],)).fetchone()
        if have is None:
            self.conn.execute(
                "INSERT INTO review_item (id, target, record_id, atom_revision_id, reason, state, changeset_id, "
                "details, created_at, created_by) VALUES (%s, 'atom', %s, %s, %s, 'queued', %s, %s, %s, %s)",
                (d["id"], d["record"], d["revision"], d["reason"], d.get("changeset"), Jsonb(d.get("details") or {}),
                 d["created_at"], self.agent(d["created_by"])))
            have = ("queued",)
        if have[0] in ("queued", "claimed") and d["state"] != have[0]:
            claimed = d["state"] == "claimed"
            self.conn.execute(
                "UPDATE review_item SET state = %s, claimed_by = %s, claimed_until = %s, closed_at = %s WHERE id = %s",
                (d["state"], self.agent(d.get("claimed_by")) if claimed else None,
                 d.get("claimed_until") if claimed else None, d.get("closed_at"), d["id"]))
        v = d.get("verification")
        if v:
            self.conn.execute(
                "INSERT INTO verification (id, review_item_id, method, outcome, confidence, agent, note, created_at) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING",
                (v["id"], d["id"], v["method"], v["outcome"], v.get("confidence"), self.agent(v["agent"]),
                 v.get("note"), v["created_at"]))


def apply_batch(conn: psycopg.Connection, remote: Remote, batch: dict) -> int:
    """Проверить и применить порцию в одной транзакции вместе со сдвигом отметки. Отметка копии уже не та (порцию
    применил соседний обмен) — ничего не делать. Вернуть число применённых документов."""
    known = {r[0] for r in conn.execute("SELECT ref FROM sync_known WHERE remote = %s AND kind = 'atom'",
                                        (remote.id,)).fetchall()}
    docs = validate(batch, remote, known)
    with applying(conn):
        row = conn.execute("SELECT cursor FROM remote WHERE id = %s FOR UPDATE", (remote.id,)).fetchone()
        if row is None or row[0] != batch["after"]:
            return 0
        work = _Apply(conn, remote, docs)
        for d in docs:
            try:
                getattr(work, d["type"])(d)
            except (psycopg.errors.IntegrityError, psycopg.errors.DataError, psycopg.errors.RaiseException) as e:
                # нарушение ограничений или триггеров базы — порция не применяется целиком (транзакция откатится)
                raise SyncError(f"{d['type']} {d.get('id') or d.get('uid') or d.get('path')}: "
                                f"{e.diag.message_primary}") from None
        conn.execute("UPDATE remote SET cursor = %s, cursor_mark = %s, sync_state = 'in_sync', sync_error = NULL, "
                     "synced_at = now() WHERE id = %s", (batch["next"], batch.get("mark"), remote.id))
    remote.cursor = batch["next"]
    remote.cursor_mark = batch.get("mark")
    return len(docs)


# --- обмен ---

def pull(conn: psycopg.Connection, name: str, transport: Transport, *, store=None, limit: int = 500) -> dict:
    """Получить изменения до конца журнала. Сбой — состояние связи и SyncError; копия не тронута."""
    remote = get(conn, name)
    if not remote.sync:
        return {"applied": 0, "batches": 0}
    try:
        state = _format(_call(transport, "GET", "/api/v1/sync/state").json())
        if str(state.get("base")) != str(remote.base):
            raise SyncError("the server has another base: it was rebuilt or this is another server — connect again",
                            state="other_server", code="other_server")
        applied = batches = 0
        while True:
            params = {"after": remote.cursor, "limit": limit}
            if remote.cursor:
                params["mark"] = str(remote.cursor_mark)
            batch = _call(transport, "GET", "/api/v1/sync/changes", params=params).json()
            applied += apply_batch(conn, remote, batch)
            batches += 1
            remote = get(conn, name)
            if not batch.get("more"):
                break
        if store is not None:
            fetch_files(conn, remote, transport, store)
    except SyncError as e:
        set_state(conn, remote.id, e.state, str(e))
        raise
    conn.execute("UPDATE remote SET sync_state = 'in_sync', sync_error = NULL, synced_at = now() WHERE id = %s",
                 (remote.id,))
    return {"applied": applied, "batches": batches}


def fetch_files(conn: psycopg.Connection, remote: Remote, transport: Transport, store) -> int:
    """Содержимое файлов копии, которого ещё нет в хранилище: GET /sync/objects/{digest}, сверка sha256 при записи
    (ObjectStore.add_version считает хэш заново); файл с другим содержимым не сохраняется."""
    import hashlib
    import tempfile
    from pathlib import Path

    from .ocfl_store import StoreError

    rows = conn.execute(
        "SELECT DISTINCT v.object_id, v.n, v.digest, o.original_name FROM object_version v "
        "JOIN object o ON o.id = v.object_id JOIN source s ON s.object_id = v.object_id AND s.object_version = v.n "
        "JOIN atom_revision r ON r.id = s.atom_revision_id JOIN atom a ON a.id = r.atom_id "
        "WHERE a.crystal = %s AND v.digest IS NOT NULL ORDER BY v.object_id, v.n", (remote.crystal,)).fetchall()
    stored = 0
    for object_id, n, digest, name in rows:
        try:
            store.content(object_id, n)
            continue
        except StoreError:
            pass
        answer = _call(transport, "GET", f"/api/v1/sync/objects/{digest}")
        if "sha256:" + hashlib.sha256(answer.body).hexdigest() != digest:
            log.warning("sync: the file obj:%s v%s from the server does not match its digest; not stored", object_id, n)
            continue
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "file"
            path.write_bytes(answer.body)
            try:
                store.add_version(object_id, n, path, name or "file", digest, user=SYNC_AGENT,
                                  message=f"amemo sync: obj:{object_id}")
                stored += 1
            except StoreError as e:
                log.warning("sync: the file obj:%s v%s is not stored: %s", object_id, n, e)
    return stored


def queue_units(conn: psycopg.Connection, remote: Remote) -> int:
    """Новые записи (текущая ревизия) и связи кристалла, которых сервер не знает и которых нет в единице, ждущей
    отправки, ответа или исправления, — в единицы по локальному пакету. Вернуть число новых единиц."""
    with conn.transaction():
        conn.execute("SELECT 1 FROM remote WHERE id = %s FOR UPDATE", (remote.id,))
        pending = conn.execute("SELECT coalesce(array_agg(DISTINCT x), '{}') FROM sync_outbox o, "
                               "unnest(o.revisions || o.links) x WHERE o.remote = %s AND o.state <> 'accepted'",
                               (remote.id,)).fetchone()[0]
        pending = set(pending)
        revs = conn.execute(
            "SELECT c.atom_id, c.id, c.changeset_id, cs.agent FROM atom a JOIN atom_current c ON c.atom_id = a.id "
            "JOIN changeset cs ON cs.id = c.changeset_id WHERE a.crystal = %s AND NOT EXISTS "
            "(SELECT 1 FROM sync_known k WHERE k.ref = a.id) ORDER BY cs.created_at, c.id", (remote.crystal,)).fetchall()
        links = conn.execute(
            "SELECT l.id, l.changeset_id, l.agent FROM link l JOIN atom a ON a.id = l.src_atom WHERE a.crystal = %s "
            "AND l.retired_at IS NULL AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = l.id) "
            "ORDER BY l.created_at, l.id", (remote.crystal,)).fetchall()
        units: dict[uuid.UUID, dict] = {}
        for atom_id, rev_id, cs, agent in revs:
            if rev_id not in pending:
                u = units.setdefault(cs, {"agent": agent, "records": [], "revisions": [], "links": []})
                u["records"].append(atom_id)
                u["revisions"].append(rev_id)
        for link_id, cs, agent in links:
            if link_id not in pending:
                units.setdefault(cs, {"agent": agent, "records": [], "revisions": [], "links": []})["links"].append(
                    link_id)
        for cs, u in units.items():
            used = conn.execute("SELECT 1 FROM sync_outbox WHERE id = %s", (cs,)).fetchone()
            conn.execute("INSERT INTO sync_outbox (id, remote, changeset, agent, records, revisions, links, state) "
                         "VALUES (%s, %s, %s, %s, %s, %s, %s, 'unsent')",
                         (uuid7() if used else cs, remote.id, cs, u["agent"], u["records"], u["revisions"],
                          u["links"]))
    return len(units)


def resend(conn: psycopg.Connection, name: str, atom_id) -> uuid.UUID:
    """«Отправить снова» отклонённую запись: новая единица с её текущей ревизией и новым id (сервер проверит заново)."""
    remote = get(conn, name)
    row = conn.execute("SELECT c.id, c.changeset_id, cs.agent FROM atom a JOIN atom_current c ON c.atom_id = a.id "
                       "JOIN changeset cs ON cs.id = c.changeset_id WHERE a.id = %s AND a.crystal = %s AND NOT EXISTS "
                       "(SELECT 1 FROM sync_known k WHERE k.ref = a.id)", (atom_id, remote.crystal)).fetchone()
    if row is None:
        raise SyncError(f"atm:{atom_id} is not an unsent record of {name}", code="not_found", status=404)
    unit = uuid7()
    conn.execute("INSERT INTO sync_outbox (id, remote, changeset, agent, records, revisions, links, state) "
                 "VALUES (%s, %s, %s, %s, %s, %s, '{}', 'unsent')",
                 (unit, remote.id, row[1], row[2], [uuid.UUID(str(atom_id))], [row[0]]))
    return unit


def _unit_body(conn, unit: dict) -> tuple[dict, list[tuple[uuid.UUID, int, str]]]:
    recs = conn.execute("SELECT atom_id, id, n, payload FROM atom_revision WHERE id = ANY(%s) ORDER BY id",
                        (unit["revisions"],)).fetchall()
    links = conn.execute("SELECT id, rel, src_atom, dst_atom, note, qualifiers, confidence FROM link "
                         "WHERE id = ANY(%s) ORDER BY id", (unit["links"],)).fetchall()
    object_ids = conn.execute("SELECT DISTINCT object_id FROM source WHERE atom_revision_id = ANY(%s)",
                              (unit["revisions"],)).fetchall()
    objects_, files = [], []
    for (object_id,) in object_ids:
        o = conn.execute("SELECT kind, original_name, media_type, url, retrieved_at FROM object WHERE id = %s",
                         (object_id,)).fetchone()
        versions = conn.execute("SELECT n, digest, size FROM object_version WHERE object_id = %s ORDER BY n",
                                (object_id,)).fetchall()
        objects_.append({"id": str(object_id), "kind": o[0], "original_name": o[1], "media_type": o[2], "url": o[3],
                         "retrieved_at": o[4].isoformat() if o[4] else None,
                         "versions": [{"n": n, "digest": dg, "size": sz} for n, dg, sz in versions]})
        files += [(object_id, n, dg) for n, dg, _ in versions if dg]
    body = {"id": str(unit["id"]),
            "records": [{"id": str(a), "revision": str(r), "n": n, "payload": p} for a, r, n, p in recs],
            "links": [{"id": str(i), "rel": rel, "src": f"atm:{s}", "dst": f"atm:{d}", "note": note,
                       "qualifiers": q, "confidence": c} for i, rel, s, d, note, q, c in links],
            "objects": objects_}
    return body, files


def push(conn: psycopg.Connection, name: str, transport: Transport, *, store=None) -> dict:
    """Отправить единицы unsent и sent (sent — ответа не было: тот же id) по порядку создания, по агенту пакета
    (модель — заголовком X-Amemo-Agent, как у POST /submit). Ответ — в одной транзакции: accepted — записи и связи
    известны серверу, rejected — причина у единицы."""
    remote = get(conn, name)
    if not remote.sync or remote.state in STOPPED:
        return {"sent": 0}
    queue_units(conn, remote)
    rows = conn.execute("SELECT id, agent, records, revisions, links FROM sync_outbox WHERE remote = %s "
                        "AND state IN ('unsent', 'sent') ORDER BY created_at, id", (remote.id,)).fetchall()
    sent = accepted = rejected = 0
    for unit_id, agent, recs, revs, links in rows:
        known = {r[0] for r in conn.execute("SELECT ref FROM sync_known WHERE ref = ANY(%s)",
                                            (list(recs) + list(links),)).fetchall()}
        if known >= set(recs) | set(links):            # порция уже принесла всё: сервер принял, ответ потерялся
            conn.execute("UPDATE sync_outbox SET state = 'accepted', answered_at = now() WHERE id = %s", (unit_id,))
            continue
        unit = {"id": unit_id, "revisions": list(revs), "links": list(links)}
        body, files = _unit_body(conn, unit)
        headers = {} if agent.startswith("person:") else {"X-Amemo-Agent": agent}
        try:
            for object_id, n, digest in files:
                if store is not None:
                    try:
                        data = store.content(object_id, n).read_bytes()
                    except Exception:                      # noqa: BLE001 — файла нет: сервер ответит file_missing
                        continue
                    _call(transport, "PUT", f"/api/v1/sync/objects/{digest}", data=data, headers=headers)
            conn.execute("UPDATE sync_outbox SET state = 'sent', sent_at = now() WHERE id = %s", (unit_id,))
            answer = _call(transport, "POST", "/api/v1/sync/push", headers=headers, json_body={
                "format": FORMAT, "base": str(remote.base), "crystal": str(remote.crystal), "units": [body]})
            out = _format(answer.json())
        except SyncError as e:
            set_state(conn, remote.id, e.state, str(e))
            raise
        sent += 1
        for got in out.get("units") or []:
            if str(got.get("id")) != str(unit_id):
                continue
            with conn.transaction():
                if got.get("state") == "accepted":
                    accepted += 1
                    conn.execute("UPDATE sync_outbox SET state = 'accepted', reason = NULL, answered_at = now() "
                                 "WHERE id = %s", (unit_id,))
                    for ref in recs:
                        conn.execute("INSERT INTO sync_known (ref, remote, kind) VALUES (%s, %s, 'atom') "
                                     "ON CONFLICT DO NOTHING", (ref, remote.id))
                    for ref in links:
                        conn.execute("INSERT INTO sync_known (ref, remote, kind) VALUES (%s, %s, 'link') "
                                     "ON CONFLICT DO NOTHING", (ref, remote.id))
                else:
                    rejected += 1
                    conn.execute("UPDATE sync_outbox SET state = 'rejected', reason = %s, answered_at = now() "
                                 "WHERE id = %s", (Jsonb(got.get("report")), unit_id))
    return {"sent": sent, "accepted": accepted, "rejected": rejected}


def exchange(conn: psycopg.Connection, name: str, transport: Transport | None = None, *, store=None) -> dict:
    """Обмен: отправить своё, затем получить чужое (и своё принятое — с данными сервера)."""
    transport = transport or transport_for(conn, name)
    remote = get(conn, name)
    if remote.sync and remote.base is None:                # подключён, но копия ещё не заведена (remote.add)
        enable(conn, name, transport, store=store)
    pushed = push(conn, name, transport, store=store)
    pulled = pull(conn, name, transport, store=store)
    return {"name": name, **pushed, **pulled, "state": get(conn, name).state}


def forward(conn: psycopg.Connection, remote: Remote, method: str, path: str, body, *, agent: str,
            transport: Transport | None = None) -> dict:
    """Действие над записью, которую знает сервер, — на адрес API сервера от имени владельца токена (модель — по
    X-Amemo-Agent). Ответ сервера возвращается как есть; ошибка — SyncError с кодом и статусом сервера."""
    transport = transport or transport_for(conn, remote.name)
    headers = {} if agent.startswith("person:") else {"X-Amemo-Agent": agent}
    try:
        answer = transport.request(method, path, json_body=body, headers=headers)
    except TransportError as e:
        set_state(conn, remote.id, "offline", str(e))
        raise SyncError(f"no connection to the team server: {e} — changing a record of a team crystal needs a "
                        "connection", state="offline", code="needs_connection", status=409) from None
    if answer.status >= 300:
        err = _classify(answer)
        if err.state in ("revoked", "history_changed"):
            set_state(conn, remote.id, err.state, str(err))
        problem = answer.json() if answer.body else {}
        raise SyncError(str((problem or {}).get("detail") or err), state=err.state,
                        code=(problem or {}).get("code") or err.code, status=answer.status)
    return answer.json()


def summary(conn: psycopg.Connection, crystal) -> dict | None:
    """Поля подключённого кристалла для GET /crystals: роль, состояние, неотправленные, отклонённые, расхождения."""
    remote = by_crystal(conn, crystal)
    if remote is None:
        return None
    unsent = conn.execute("SELECT count(*) FROM atom a WHERE a.crystal = %s AND NOT EXISTS "
                          "(SELECT 1 FROM sync_known k WHERE k.ref = a.id)", (crystal,)).fetchone()[0]
    rejected = conn.execute(
        "SELECT count(DISTINCT r) FROM sync_outbox o, unnest(o.records) r WHERE o.remote = %s AND o.state = 'rejected' "
        "AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = r) AND NOT EXISTS (SELECT 1 FROM sync_outbox n "
        "WHERE n.remote = o.remote AND r = ANY(n.records) AND n.created_at > o.created_at)", (remote.id,)).fetchone()[0]
    diverged = conn.execute(
        "SELECT count(DISTINCT i.record_id) FROM review_item i JOIN atom a ON a.id = i.record_id "
        "WHERE a.crystal = %s AND i.reason = 'divergence' AND i.state IN ('queued', 'claimed')", (crystal,)).fetchone()[0]
    row = conn.execute("SELECT synced_at, sync_error FROM remote WHERE id = %s", (remote.id,)).fetchone()
    return {"name": remote.name, "url": remote.url, "role": remote.role, "sync": remote.sync,
            "state": remote.state, "error": row[1], "unsent": unsent, "rejected": rejected, "diverged": diverged,
            "synced_at": row[0].isoformat() if row[0] else None}


# --- включение, выключение, публикация ---

def enable(conn: psycopg.Connection, name: str, transport: Transport | None = None, *, store=None) -> dict:
    """Включить синхронизацию: база и кристалл — из /sync/state сервера; в своей базе — кристалл с id кристалла
    сервера (имя — как на сервере, при совпадении с другим — с номером); затем порции с начала журнала."""
    from . import crystals

    transport = transport or transport_for(conn, name)
    remote = get(conn, name)
    state = _format(_call(transport, "GET", "/api/v1/sync/state").json())
    base, crystal = _uuid(state.get("base"), "base"), _uuid(state.get("crystal"), "crystal")
    if remote.base is not None and remote.base != base:
        set_state(conn, remote.id, "other_server", "the server has another base")
        raise SyncError("the server has another base: it was rebuilt or this is another server — connect again",
                        state="other_server", code="other_server")
    if remote.crystal is not None and remote.crystal != crystal:
        raise SyncError("the server names another crystal than the one connected", code="other_server")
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
        conn.execute("UPDATE remote SET base = %s, crystal = %s, sync = true, sync_state = NULL, sync_error = NULL, "
                     "role = coalesce(%s, role) WHERE id = %s", (base, crystal, state.get("role"), remote.id))
    return {"name": name, "crystal": str(crystal), **pull(conn, name, transport, store=store)}


def _unsent(conn, remote: Remote) -> tuple[list[uuid.UUID], list[uuid.UUID]]:
    atoms = [r[0] for r in conn.execute("SELECT a.id FROM atom a WHERE a.crystal = %s AND NOT EXISTS "
                                        "(SELECT 1 FROM sync_known k WHERE k.ref = a.id) ORDER BY a.id",
                                        (remote.crystal,)).fetchall()]
    links = [r[0] for r in conn.execute(
        "SELECT l.id FROM link l JOIN atom a ON a.id = l.src_atom WHERE a.crystal = %s AND l.retired_at IS NULL "
        "AND NOT EXISTS (SELECT 1 FROM sync_known k WHERE k.ref = l.id) ORDER BY l.id", (remote.crystal,)).fetchall()]
    return atoms, links


def disable(conn: psycopg.Connection, name: str, *, confirm: bool, move_to=None, agent: str) -> dict:
    """Выключить синхронизацию и удалить локальную копию. Неотправленные записи — перенести в личный кристалл move_to
    (иначе отказ unsent_records: их сначала отправляют обменом); неотправленные связи известных серверу записей
    перенести нельзя — отказ unsent_links. Без confirm — отказ confirm_required со сводкой того, что удалится."""
    from . import crystals

    remote = get(conn, name)
    atoms, links = _unsent(conn, remote)
    if atoms and move_to is None:
        raise SyncError(f"{len(atoms)} records of {name} are not sent: exchange first, or move them to a personal "
                        "crystal (move_to)", code="unsent_records", status=409)
    if move_to is not None:
        move_to = crystals.as_id(move_to)
        if by_crystal(conn, move_to) is not None:
            raise SyncError("move_to: a personal crystal is required", code="bad_request", status=400)
        crystals.require_active(conn, move_to)
    moving = set(atoms)
    stuck = [link for link in links if conn.execute("SELECT src_atom FROM link WHERE id = %s",
                                                    (link,)).fetchone()[0] not in moving]
    if stuck:
        raise SyncError(f"{len(stuck)} links of records already on the server are not sent: exchange first",
                        code="unsent_links", status=409)
    if not confirm:
        count = conn.execute("SELECT count(*) FROM atom WHERE crystal = %s", (remote.crystal,)).fetchone()[0]
        raise SyncError(f"turning synchronisation off removes the local copy of {name} ({count} records, "
                        f"{len(atoms)} of them moved to the personal crystal): confirm", code="confirm_required",
                        status=400)
    moved = []
    if atoms:
        with local_writes(conn):
            moved = crystals.move(conn, move_to, [f"atm:{a}" for a in atoms], agent=agent)
    kept = purge(conn, remote)
    return {"name": name, "moved": len([m for m in moved if m.get("moved")]), "kept": kept, "sync": False}


PURGE_TABLES = ("atom", "atom_revision", "link", "changeset", "status_log", "folder_log", "atom_about",
                "atom_derived", "review_item", "verification", "revision_verbatim", "source", "crystal_log",
                "object", "object_version", "object_status", "atom_use")


def purge(conn: psycopg.Connection, remote: Remote) -> int:
    """Удалить локальную копию кристалла одной транзакцией (только по явному выключению — disable). Триггеры
    пользователя неизменяемых таблиц выключаются на время этой транзакции и включаются в ней же: другие сессии ждут
    блокировки таблиц до её конца, другой путь удаления не появляется. Сначала — связи из командных записей и
    производное их ревизий; затем каждая запись — в своей точке сохранения: запись, на которую ссылается личная
    (связь, «о чём», «выведено из», редакция, молекула…), остаётся якорем со своими ревизиями. Пакеты и объекты
    удаляются, только если на них больше ничего не ссылается; текст файла — только если его digest не остался ни у
    одной версии. Вернуть число оставшихся записей-якорей."""
    crystal = remote.crystal
    with conn.transaction():
        for table in PURGE_TABLES:
            conn.execute(f"ALTER TABLE {table} DISABLE TRIGGER USER")
        team = [r[0] for r in conn.execute("SELECT id FROM atom WHERE crystal = %s ORDER BY id", (crystal,))]
        revs = [r[0] for r in conn.execute("SELECT id FROM atom_revision WHERE atom_id = ANY(%s)", (team,))]
        changesets = {r[0] for r in conn.execute(
            "SELECT changeset_id FROM atom_revision WHERE id = ANY(%(r)s) UNION SELECT changeset_id FROM link "
            "WHERE src_atom = ANY(%(a)s) UNION SELECT retired_by FROM link WHERE src_atom = ANY(%(a)s) "
            "AND retired_by IS NOT NULL", {"r": revs, "a": team})}
        objects_ = {r[0] for r in conn.execute("SELECT DISTINCT object_id FROM source WHERE atom_revision_id = ANY(%s)",
                                               (revs,))}
        # 1. связи из командных записей и производное командных ревизий (проекции, редакции, поиск, векторы):
        #    после этого записи копии ссылаются друг на друга только через источник (edition_id) — его разбирают
        #    повторные проходы ниже. Личные связи и личные проекции на командные записи не трогаются.
        conn.execute("DELETE FROM link WHERE src_atom = ANY(%s)", (team,))
        for table, column in (("atom_about", "revision_id"), ("atom_derived", "revision_id"),
                              ("atom_property", "revision_id")):
            conn.execute(f"DELETE FROM {table} WHERE {column} = ANY(%s)", (revs,))
        conn.execute("DELETE FROM edition WHERE atom_id = ANY(%s)", (team,))
        for table in ("search_document", "search_code"):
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
                        conn.execute("DELETE FROM atom_revision WHERE atom_id = %s", (atom_id,))
                        conn.execute("DELETE FROM atom WHERE id = %s", (atom_id,))
                except psycopg.errors.IntegrityError:
                    kept_now.append(atom_id)       # на запись ещё ссылаются: личная запись — якорь
            if len(kept_now) == len(left):
                break
            left = kept_now
        kept = len(left)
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
                    conn.execute("DELETE FROM object_status WHERE object_id = %s", (object_id,))
                    conn.execute("DELETE FROM object_version WHERE object_id = %s", (object_id,))
                    conn.execute("DELETE FROM object WHERE id = %s", (object_id,))
            except psycopg.errors.IntegrityError:
                pass
        conn.execute("DELETE FROM object_text t WHERE NOT EXISTS (SELECT 1 FROM object_version v "
                     "WHERE v.digest = t.digest)")
        conn.execute("DELETE FROM sync_known WHERE remote = %s", (remote.id,))
        conn.execute("DELETE FROM sync_outbox WHERE remote = %s", (remote.id,))
        conn.execute("UPDATE remote SET sync = false, cursor = 0, cursor_mark = NULL, sync_state = NULL, "
                     "sync_error = NULL WHERE id = %s", (remote.id,))
        for table in PURGE_TABLES:
            conn.execute(f"ALTER TABLE {table} ENABLE TRIGGER USER")
    return kept


def publish(conn: psycopg.Connection, name: str, refs: list[str], *, with_links: bool, agent: str) -> dict:
    """Опубликовать личные записи в командный кристалл: та же запись (id, ревизии, автор) переходит в кристалл и при
    обмене уходит на сервер как новая. Записи, на которые она ссылается (связи из неё, «о чём», «выведено из»), из
    личных кристаллов: без with_links — отказ chain_required со списком; с with_links — переходят вместе, кроме
    записей о человеке (их не публикуют: ссылка на них — отказ person_in_chain). Вернуть, что перенесено."""
    from . import crystals

    remote = get(conn, name)
    if not remote.sync:
        raise SyncError(f"synchronisation of {name} is off: turn it on first", code="sync_off", status=409)
    start = {records.resolve(conn, ref)[1] for ref in refs}
    chosen, frontier = set(start), list(start)
    chain: set[uuid.UUID] = set()
    while frontier:
        atom_id = frontier.pop()
        targets = {r[0] for r in conn.execute(
            "SELECT dst_atom FROM link WHERE src_atom = %(a)s AND retired_at IS NULL UNION "
            "SELECT about_id FROM atom_about b JOIN atom_current c ON c.id = b.revision_id WHERE c.atom_id = %(a)s "
            "UNION SELECT d.atom_id FROM atom_derived d JOIN atom_current c ON c.id = d.revision_id "
            "WHERE c.atom_id = %(a)s", {"a": atom_id})}
        for t in targets:
            home = conn.execute("SELECT crystal, kind FROM atom WHERE id = %s", (t,)).fetchone()
            if home is None or home[0] == remote.crystal or t in chosen:
                continue
            if not with_links:
                chain.add(t)
                continue
            if home[1] == "person":
                raise SyncError(f"atm:{t} is a record about a person: it is not published — remove the reference "
                                "first", code="person_in_chain", status=409)
            chosen.add(t)
            frontier.append(t)
    if chain:
        raise SyncError(f"the records refer to {len(chain)} personal records: publish the chain (with_links) or "
                        f"remove the references: {', '.join(f'atm:{c}' for c in sorted(chain))}",
                        code="chain_required", status=409)
    with local_writes(conn):
        moved = crystals.move(conn, remote.crystal, [f"atm:{a}" for a in sorted(chosen)], agent=agent)
    return {"name": name, "published": [m["ref"] for m in moved if m.get("moved")]}


def exchange_all(conn: psycopg.Connection, *, store=None) -> bool:
    """Фоновый обмен службы: каждый подключённый кристалл с синхронизацией, кроме ждущих человека (revoked,
    other_server, history_changed, format_newer). Сбой одного не мешает другим. True — все обменялись."""
    names = [r[0] for r in conn.execute("SELECT name FROM remote WHERE sync AND (sync_state IS NULL OR "
                                        "sync_state <> ALL(%s)) ORDER BY name", (list(STOPPED),)).fetchall()]
    ok = True
    for name in names:
        try:
            exchange(conn, name, store=store)
        except SyncError as e:
            ok = False
            log.info("sync %s: %s (%s)", name, e, e.state)
    return ok
