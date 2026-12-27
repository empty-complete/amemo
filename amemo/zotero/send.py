"""«Отправить» в Zotero (литература, lit-37; спецификация 9.6). Только создание: amemo не правит и не удаляет ничего,
что в Zotero есть, и не заменяет файл (If-None-Match: *). Запрос записи уходит только по нажатию человека.

  preview(conn, store, records=…, library=…) — «Отправить 28» и «Уже есть: 12», число и размер файлов.
  send(conn, store, records=…, files=…, library=…) — элементы (и файлы, когда Zotero запомнил разрешение); files:
    stored («С файлами»), linked («Ссылками», только личная библиотека и путь Windows), none («Без файлов»).
  files(conn, store, mode=…, library=…) — «Передать файлы» (stored) и выходы «Ссылками» и «Без файлов» для файлов,
    которые не ушли.

Ключ записи из окна Zotero живёт только в памяти этой отправки: он не пишется в базу, настройки, журналы, бэкапы и
подборки. С ключом на один раз (без «Always Allow») amemo создаёт одни элементы, без пустых вложений: ключ гаснет после
первой записи; перед каждой следующей пачкой Zotero спрашивает снова. В meta остаётся одно: какой Zotero запомнил
последнее разрешение (GRANT) — по нему окно, открытое снова, предлагает «Передать файлы»."""
from __future__ import annotations

import hashlib
import mimetypes
import re
import secrets
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import PurePosixPath

import psycopg
from psycopg.types.json import Jsonb

from .. import cards, held, objects, places
from . import client, files as zfiles, map as zmap
from .client import MAX_WRITE, Grant, WriteError, ZoteroError
from .read import ReadError, _norm_title

ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ"           # ключи Zotero (документация)
MIN_VERSION = (10, 0, 6)                                   # 10.0.5 — ключи от программы, 10.0.6 — имена файлов
MODES = ("stored", "linked", "none")
SEND_LOCK = 0x7A6F7465726F   # pg advisory lock of «Отправить»: one sending or files at a time
GRANT = "zotero_grant"        # meta: Zotero-Server-ID, который запомнил последнее разрешение; ключа здесь нет


def _now() -> datetime:
    return datetime.now(timezone.utc)


def new_key() -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(8))


def _version_ok(text: str | None) -> bool:
    numbers = [int(x) for x in re.findall(r"\d+", text or "")[:3]]
    return bool(numbers) and tuple(numbers + [0] * (3 - len(numbers))) >= MIN_VERSION


def _ready(conn, library: str, base: str) -> client.State:
    """Zotero включён, библиотеку amemo читал, Zotero открыт и не старше 10.0.6 (иначе «Обновите Zotero.»)."""
    link = conn.execute("SELECT enabled, read_at FROM zotero_link WHERE library = %s", (library,)).fetchone()
    on = conn.execute("SELECT enabled FROM zotero_link WHERE library = 'user'").fetchone()
    if not (on and on[0]):
        raise ReadError("zotero_off", "Zotero is off")
    if link is None or link[1] is None:
        raise ReadError("bad_request", "this library was never read", 400)
    state = client.state(base=base)
    if state.kind != "ready":
        raise ZoteroError(state.kind)
    if not _version_ok(state.zotero_version):
        raise ReadError("zotero_update", "Zotero 10.0.6 or newer is needed")
    return state


def _chosen(conn, records: list | None) -> list | None:
    """The chosen cards with the own cards of chosen cloud copies (cards-zotero-2); None — all."""
    if records is None:
        return None
    chosen = list(records)
    return chosen + [r[0] for r in conn.execute("SELECT mine FROM version_pair WHERE cloud = ANY(%s::uuid[]) "
                                                "AND different IS NULL", (chosen,))]


def _waiting_sql(records: list | None) -> str:
    """The rows of files that did not go (asked, failed) of live cards: of the chosen cards only, when the window was
    opened for them (cards-zotero-4)."""
    retired = ", ".join(repr(x) for x in cards.RETIRED)
    return ("library = %s AND sent_at IS NOT NULL AND file IN ('asked', 'failed') "
            f"AND atom_id IN (SELECT id FROM atom WHERE status NOT IN ({retired}))"
            + (" AND atom_id = ANY(%s::uuid[])" if records is not None else ""))


def _cards(conn, records: list | None) -> list[tuple]:
    """(atom_id, bib) карточек документов: выбранных или всех."""
    # a retired card (Убрать: deprecated, and rejected, superseded) is not sent: amemo cannot take it back from Zotero
    retired = ", ".join(repr(x) for x in cards.RETIRED)
    # the cloud side of a live pair is the own card again (a published copy): only the own card goes, or Zotero gets
    # the work twice with two files (cards-zotero-2)
    sql = ("SELECT r.atom_id, r.payload FROM atom_current r JOIN atom a ON a.id = r.atom_id "
           "WHERE r.payload ->> 'kind' = 'document' AND jsonb_typeof(r.payload -> 'bib') = 'object' "
           f"AND a.status NOT IN ({retired}) AND NOT EXISTS (SELECT 1 FROM version_pair p JOIN atom o "
           f"ON o.id = p.mine WHERE p.cloud = r.atom_id AND p.different IS NULL AND o.status NOT IN ({retired}))")
    if records is not None:
        return [(a, p["bib"]) for a, p in conn.execute(sql + " AND r.atom_id = ANY(%s::uuid[]) ORDER BY r.atom_id",
                                                        (_chosen(conn, records),))]
    return [(a, p["bib"]) for a, p in conn.execute(sql + " ORDER BY r.atom_id")]


def _index(library: str, base: str, server_id: str) -> tuple[list[tuple[str, dict]], int | None]:
    """Указатель элементов библиотеки, читается заново страницами: [(ключ, bib)], версия библиотеки."""
    out, version = [], None
    for page in client.pages("items", {"itemType": "-note"}, library=zfiles.api_library(library), base=base,
                             server_id=server_id):
        version = version if version is not None else page.library_version
        for item in page.items:
            data = item.get("data") or {}
            if data.get("itemType") in ("attachment", "annotation", "note") or data.get("deleted"):
                continue
            out.append((item.get("key"), zmap.bib(data)))
    return out, version


def _digits(value) -> str:
    return re.sub(r"[^0-9X]", "", str(value or "").upper())


def _first_family(bib: dict) -> str:
    for name in bib.get("author") or []:
        if isinstance(name, dict):
            return _norm_title(name.get("family") or name.get("literal"))
    return ""


def _year(bib: dict):
    parts = (bib.get("issued") or {}).get("date-parts") if isinstance(bib.get("issued"), dict) else None
    return parts[0][0] if parts and parts[0] else None


def there(mine: dict, theirs: dict) -> bool:
    """Элемент уже есть (правило раздела 5.8): DOI при согласных типах; ISBN узнаёт только книгу; название и тип
    сошлись; или сошлись название, год и первая фамилия (тогда элемент не создаётся, но и связь не пишется)."""
    a, b = mine.get("type") or "document", theirs.get("type") or "document"
    agree = a == b or "document" in (a, b)
    if mine.get("DOI") and theirs.get("DOI"):
        return agree and str(mine["DOI"]).casefold() == str(theirs["DOI"]).casefold()
    if mine.get("ISBN") and theirs.get("ISBN") and a == "book" and b == "book":
        return _digits(mine["ISBN"])[-10:] == _digits(theirs["ISBN"])[-10:]
    title = _norm_title(mine.get("title"))
    if not title or title != _norm_title(theirs.get("title")):
        return False
    if agree:
        return True
    return _year(mine) is not None and _year(mine) == _year(theirs) and _first_family(mine) == _first_family(theirs) \
        and bool(_first_family(mine))


def _sent(conn, atom, library: str):
    return conn.execute("SELECT item_key, attachment_key, file, sent_at FROM zotero_sent WHERE atom_id = %s "
                        "AND library = %s", (atom, library)).fetchone()


def _linked_in_zotero(conn, atom, library: str) -> bool:
    return conn.execute("SELECT 1 FROM zotero_item WHERE atom_id = %s AND library = %s AND gone_at IS NULL LIMIT 1",
                        (atom, library)).fetchone() is not None


def _own_file(conn, atom) -> tuple | None:
    """Собственный файл карточки, каким он лежит сейчас (cards.present): (object_id, n, digest, size, имя) первого
    источника-файла без цитаты."""
    payload = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (atom,)).fetchone()[0]
    for s in payload.get("sources") or []:
        ref = s.get("object")
        if not (isinstance(ref, str) and ref.startswith("obj:")) or s.get("quote"):
            continue
        oid = objects.object_uuid(ref)
        n, _ = cards.present(conn, oid, s.get("object_version"))
        row = conn.execute("SELECT v.object_id, v.n, v.digest, v.size, o.original_name FROM object_version v JOIN "
                           "object o ON o.id = v.object_id WHERE v.object_id = %s AND v.n = %s AND v.digest IS NOT "
                           "NULL", (oid, n)).fetchone()
        if row is not None:
            return row
    return None


def _note_grant(conn, server_id: str, remember: bool) -> None:
    """Последнее разрешение: запомнил ли его Zotero (9.6, шаг 4). Не запомнил — прежняя отметка уходит."""
    if remember:
        conn.execute("INSERT INTO meta (key, value) VALUES (%s, %s) ON CONFLICT (key) DO UPDATE SET value = "
                     "EXCLUDED.value", (GRANT, Jsonb(server_id)))
    else:
        conn.execute("DELETE FROM meta WHERE key = %s", (GRANT,))


def _granted(conn, server_id: str) -> bool:
    row = conn.execute("SELECT value FROM meta WHERE key = %s", (GRANT,)).fetchone()
    return row is not None and row[0] == server_id


def _plan(conn, cards: list, index: list, library: str) -> tuple[list, int]:
    """(карточки к созданию, сколько «Уже есть»)."""
    create, have = [], 0
    for atom, bib in cards:
        row = _sent(conn, atom, library)
        if row is not None and row[3] is not None:
            have += 1
            continue
        if _linked_in_zotero(conn, atom, library) or (row is None and any(there(bib, b) for _, b in index)):
            have += 1
            continue
        create.append((atom, bib, row))
    return create, have


def preview(conn: psycopg.Connection, store, *, records: list | None = None, library: str = "user",
            base: str | None = None) -> dict:
    base = base or zfiles._base()
    state = _ready(conn, library, base)
    index, _ = _index(library, base, state.server_id)
    create, have = _plan(conn, _cards(conn, records), index, library)
    owned = [f for f in (_own_file(conn, a) for a, _, _ in create) if f is not None]
    linkable = sum(1 for f in owned if _windows_path(conn, f[2]) is not None)
    chosen = _chosen(conn, records)
    waiting = conn.execute("SELECT count(*) FROM zotero_sent WHERE " + _waiting_sql(chosen),
                           (library, *([chosen] if chosen is not None else []))).fetchone()[0]
    return {"create": len(create), "there": have, "files": len(owned), "bytes": sum(f[3] or 0 for f in owned),
            "linkable": linkable if library == "user" else 0, "group": library != "user", "waiting": waiting,
            "remember": _granted(conn, state.server_id)}


def _windows_path(conn, digest: str) -> str | None:
    """Путь Windows живого места файла, который виден Zotero (для «Ссылками»): место хранит прямые косые."""
    for place in places.live(conn, digest):
        if place.host == "win":
            return place.value.replace("/", "\\")
    return None


class _Writer:
    """Пачки записи с одним разрешением: ключ на один раз — новое окно перед каждой пачкой."""

    def __init__(self, library: str, base: str, server_id: str, version: int | None, conn=None):
        self.conn = conn
        self.library, self.base, self.server_id, self.version = library, base, server_id, version
        self.grant: Grant | None = None
        self.used = False
        self.remember = False

    def ask(self) -> Grant:
        self.grant = client.authorize(server_id=self.server_id, base=self.base)
        self.used = False
        self.remember = self.grant.remember
        if self.conn is not None:                   # at once: a connection cut off later leaves files to send
            _note_grant(self.conn, self.server_id, self.remember)
        return self.grant

    def create(self, objects_: list[dict]) -> dict:
        if self.grant is None or (self.used and not self.grant.remember):
            self.ask()
        for attempt in range(2):
            try:
                got, version = client.create(objects_, grant=self.grant, server_id=self.server_id,
                                             version=self.version, library=zfiles.api_library(self.library),
                                             base=self.base)
            except WriteError as e:
                if attempt or e.kind not in ("changed", "key"):
                    raise
                if e.kind == "key":                 # ключ погас: новый запрос разрешения, не повтор со старым
                    self.ask()
                else:                               # та же база, библиотека изменилась: указатель заново
                    _, self.version = _index(self.library, self.base, self.server_id)
                continue
            self.used = True
            self.version = version if version is not None else self.version
            return got
        raise AssertionError("unreachable")


def _stop(e: WriteError) -> ReadError:
    code = {"other_zotero": "zotero_other", "wait": "zotero_wait", "update": "zotero_update",
            "denied": "zotero_forbidden"}.get(e.kind)
    return ReadError(code, str(e)) if code else ReadError("zotero_other", str(e))


def send(conn: psycopg.Connection, store, *, records: list | None = None, files: str = "stored",
         library: str = "user", base: str | None = None) -> dict:
    """«Отправить 28»: элементы и, когда можно, их файлы. Ответ: {created, there, not_sent, not_linked, remember}."""
    if files not in MODES:
        raise ReadError("bad_request", f"files: one of {', '.join(MODES)}", 400)
    if library != "user" and files == "linked":
        raise ReadError("bad_request", "a group keeps no links to files", 400)
    base = base or zfiles._base()
    state = _ready(conn, library, base)
    with _alone(conn):
        return _send(conn, store, records, files, library, base, state)


@contextmanager
def _alone(conn):
    """Одна отправка за раз (repairs-docs-0): окно разрешения ждёт до 5 минут, и вторая «Отправить» с той же старой
    картиной сделала бы каждый элемент дважды. Занято — zotero_sending."""
    if not conn.execute("SELECT pg_try_advisory_lock(%s)", (SEND_LOCK,)).fetchone()[0]:
        raise ReadError("zotero_sending", "a sending to Zotero runs already")
    try:
        yield
    finally:
        conn.execute("SELECT pg_advisory_unlock(%s)", (SEND_LOCK,))


def _send(conn, store, records, files: str, library: str, base: str, state) -> dict:
    writer = _Writer(library, base, state.server_id, None, conn)
    result = {"created": 0, "there": 0, "not_sent": 0, "not_linked": 0, "remember": False}
    try:
        writer.ask()
        result["remember"] = writer.remember
        # the index and the plan after the window: the person may answer it minutes later
        index, writer.version = _index(library, base, state.server_id)
        keys = {k for k, _ in index}
        create, result["there"] = _plan(conn, _cards(conn, records), index, library)
        jobs = []
        for atom, bib, row in create:
            item_key = row[0] if row else new_key()
            if row is not None and item_key in keys:            # связь оборвалась после записи: второго не будет
                conn.execute("UPDATE zotero_sent SET sent_at = %s WHERE atom_id = %s AND library = %s",
                             (_now(), atom, library))
                result["created"] += 1
                continue
            own = _own_file(conn, atom)
            wants = own is not None and files != "none" and not zfiles.held_digest(conn, own[2])
            attachment = new_key() if wants else None
            conn.execute("INSERT INTO zotero_sent (atom_id, library, item_key, attachment_key, file, asked_at) "
                         "VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (atom_id, library) DO UPDATE SET "
                         "attachment_key = EXCLUDED.attachment_key, file = EXCLUDED.file, asked_at = EXCLUDED.asked_at",
                         (atom, library, item_key, attachment, "asked" if wants else "none", _now()))
            jobs.append({"atom": atom, "bib": bib, "key": item_key, "attachment": attachment, "own": own})
        _create_items(conn, writer, jobs, files, library, result)
        _upload_files(conn, store, writer, [j for j in jobs if j["attachment"] and j.get("created")
                                            and j.get("attached")], library, result)
    except WriteError as e:
        raise _stop(e) from None
    result["remember"] = writer.remember
    return result


def _attachment(job: dict, mode: str, conn) -> dict | None:
    _, _, digest, _, name = job["own"]
    name = name or "file"
    data = {"key": job["attachment"], "itemType": "attachment", "parentItem": job["key"], "title": name,
            "contentType": mimetypes.guess_type(name)[0] or "application/octet-stream", "tags": [], "relations": {}}
    if mode == "linked":
        path = _windows_path(conn, digest)
        return None if path is None else {**data, "linkMode": "linked_file", "path": path}
    return {**data, "linkMode": "imported_file", "filename": PurePosixPath(name).name}


def _create_items(conn, writer: _Writer, jobs: list, mode: str, library: str, result: dict) -> None:
    """Пачки по 50 объектов, родитель раньше своего вложения. Вложения — только при «Ссылками» или когда Zotero
    запомнил разрешение («С файлами»): с ключом на один раз пустых вложений нет, файлы ждут в «Файлы не переданы»."""
    with_files = mode == "linked" or (mode == "stored" and writer.remember)
    batch: list[dict] = []
    owners: list[tuple[dict, str]] = []

    def flush():
        nonlocal batch, owners
        if not batch:
            return
        got = writer.create(batch)
        ok = set((got.get("success") or {}).values())
        failed = {f.get("key") for f in (got.get("failed") or {}).values() if isinstance(f, dict)}
        for job, what in owners:
            key = job["key"] if what == "item" else job["attachment"]
            if what == "item" and (key in ok or key in failed):  # 409 «уже есть» — элемент наш, второго нет
                job["created"] = True
            elif what == "attachment":
                job["attached"] = key in ok
        batch, owners = [], []

    for job in jobs:
        parts = [({**zmap.item(job["bib"]), "key": job["key"]}, "item")]
        if with_files and job["attachment"]:
            data = _attachment(job, mode, conn)
            if data is not None:
                parts.append((data, "attachment"))
            else:
                job["no_link"] = True
        if len(batch) + len(parts) > MAX_WRITE:
            flush()
        for data, what in parts:
            batch.append(data)
            owners.append((job, what))
    flush()
    at = _now()
    for job in jobs:
        if not job.get("created"):
            conn.execute("DELETE FROM zotero_sent WHERE atom_id = %s AND library = %s AND sent_at IS NULL",
                         (job["atom"], library))
            continue
        result["created"] += 1
        conn.execute("UPDATE zotero_sent SET sent_at = %s WHERE atom_id = %s AND library = %s",
                     (at, job["atom"], library))
        if not job["attachment"]:
            continue
        if mode == "linked":
            if job.get("attached"):
                conn.execute("UPDATE zotero_sent SET file = 'linked' WHERE atom_id = %s AND library = %s",
                             (job["atom"], library))
            else:
                if job.get("no_link"):
                    # «Ссылками» was the choice and no path is seen by Zotero: «Передать файлы» does not upload it
                    conn.execute("UPDATE zotero_sent SET file = 'none' WHERE atom_id = %s AND library = %s",
                                 (job["atom"], library))
                result["not_linked"] += 1
        elif not job.get("attached"):
            result["not_sent"] += 1


def _upload_files(conn, store, writer: _Writer, jobs: list, library: str, result: dict) -> None:
    """Файлы созданных вложений (только с запомненным разрешением): три шага, потом md5 вложения у Zotero; сошёлся —
    у документа место Zotero. Придержанные байты (6.3) отпускаются, только когда amemo сам прочитал файл там и
    запомнил, где он: картинку или текст из Zotero amemo не читает, и её байты остаются. Файл на прежнем месте не
    трогается."""
    from . import read
    for job in jobs:
        object_id, n, digest, size, name = job["own"]
        status = "failed"
        try:
            if (size or 0) > client.FILE_MAX:
                raise OSError("the file is larger than 4 GB")
            path = objects.locate(conn, store, object_id, n)
            data = path.read_bytes()
            if "sha256:" + hashlib.sha256(data).hexdigest() != digest:
                raise OSError("the file is changing")
            md5 = hashlib.md5(data).hexdigest()                 # noqa: S324 — сравнение с md5 Zotero
            client.upload(job["attachment"], data, md5=md5, filename=PurePosixPath(name or "file").name,
                          mtime=int(path.stat().st_mtime * 1000), grant=writer.grant, server_id=writer.server_id,
                          library=zfiles.api_library(library), base=writer.base)
            theirs = client.item(job["attachment"], library=zfiles.api_library(library), base=writer.base)
            if (theirs.get("data") or {}).get("md5") == md5:
                at = _now()
                places.note_zotero(conn, object_id, n, library, job["attachment"], at=at)
                status = "stored"
                # the row keeps the path Zotero names, so the file is found while Zotero is closed, too; no version:
                # the first reading of this item still compares it with what was sent (read._card_and_version)
                read._item_row(conn, library, job["key"], job["attachment"], job["atom"], (object_id, n),
                               None, md5, "imported_file", at)
                if held.file_of(digest) is not None and zfiles.reach(
                        conn, digest, among=[object_id], forbidden=(store.root,), base=writer.base) is not None:
                    held.release(conn, digest)                  # П9.24: the bytes held «Без места» have a place now
        except WriteError as e:
            if e.kind in ("other_zotero", "wait"):
                raise
        except (ZoteroError, objects.ObjectError, objects.NotHere, OSError):
            pass                                                # the file did not go: counted below
        conn.execute("UPDATE zotero_sent SET file = %s WHERE atom_id = %s AND library = %s",
                     (status, job["atom"], library))
        if status != "stored":
            result["not_sent"] += 1


def _exists(key: str, library: str, base: str) -> bool:
    """Вложение с этим ключом есть в Zotero. Нет ответа, кроме «нет такого», — считается, что есть: второе создание
    того же ключа Zotero всё равно отказал бы."""
    try:
        client.item(key, library=zfiles.api_library(library), base=base)
    except ZoteroError as e:
        return e.kind != "missing"
    return True


def files(conn: psycopg.Connection, store, *, mode: str = "stored", library: str = "user",
          base: str | None = None, records: list | None = None) -> dict:
    """Файлы, которые не ушли (zotero_sent: asked или failed). stored — «Передать файлы»: окно разрешения; ключ на один
    раз — amemo не пишет ничего, счёт прежний (remember false); linked — «Ссылками»; none — «Без файлов»: строка
    уходит. records — только файлы этих карточек (окно одной карточки), без него — все. Ответ: {files — сколько ушло,
    привязано или снято, not_sent, not_linked, remember}."""
    if mode not in MODES:
        raise ReadError("bad_request", f"mode: one of {', '.join(MODES)}", 400)
    chosen = _chosen(conn, records)
    if mode == "none":
        gone = conn.execute("UPDATE zotero_sent SET file = 'none' WHERE " + _waiting_sql(chosen),
                            (library, *([chosen] if chosen is not None else []))).rowcount
        return {"files": gone, "not_sent": 0, "not_linked": 0, "remember": False}
    if library != "user" and mode == "linked":
        raise ReadError("bad_request", "a group keeps no links to files", 400)
    base = base or zfiles._base()
    state = _ready(conn, library, base)
    with _alone(conn):
        return _files(conn, store, mode, library, base, state, chosen)


def _files(conn, store, mode: str, library: str, base: str, state, chosen: list | None = None) -> dict:
    writer = _Writer(library, base, state.server_id, None, conn)
    result = {"files": 0, "not_sent": 0, "not_linked": 0, "remember": False}
    try:
        writer.ask()
        rows = conn.execute("SELECT atom_id, item_key, attachment_key, file FROM zotero_sent WHERE "
                            + _waiting_sql(chosen) + " ORDER BY atom_id",
                            (library, *([chosen] if chosen is not None else []))).fetchall()
        _, writer.version = _index(library, base, state.server_id)
        result["remember"] = writer.remember
        if mode == "stored" and not writer.remember:
            result["not_sent"] = len(rows)                     # ключ на один раз: ничего не пишется
            return result
        jobs = []
        for atom, item_key, attachment, state in rows:
            own = _own_file(conn, atom)
            if own is None:                         # the card lost its file: the row waits until «Без файлов»
                result["not_linked" if mode == "linked" else "not_sent"] += 1
                continue
            # Zotero is asked whether the attachment is there (repairs-docs-3): a failed upload and an interrupted
            # sending both leave one, whatever the row says
            exists = attachment is not None and _exists(attachment, library, base)
            if exists and mode == "linked":
                attachment = None                   # a link is another attachment: a key of its own
            jobs.append({"atom": atom, "bib": {}, "key": item_key, "attachment": attachment or new_key(), "own": own,
                         "created": True, "exists": exists})
        batch, owners = [], []
        for job in jobs:
            if job["exists"] and mode == "stored":
                job["attached"] = True              # the attachment is there, its upload did not end: upload again
                continue
            data = _attachment(job, mode, conn)
            if data is None:
                job["no_link"] = True               # no Windows path that Zotero sees
            else:
                batch.append(data)
                owners.append(job)
        for start in range(0, len(batch), MAX_WRITE):
            got = writer.create(batch[start:start + MAX_WRITE])
            ok = set((got.get("success") or {}).values())
            for job in owners[start:start + MAX_WRITE]:
                job["attached"] = job["attachment"] in ok
                conn.execute("UPDATE zotero_sent SET attachment_key = %s WHERE atom_id = %s AND library = %s",
                             (job["attachment"], job["atom"], library))
        if mode == "linked":
            for job in jobs:
                if job.get("attached"):
                    conn.execute("UPDATE zotero_sent SET file = 'linked' WHERE atom_id = %s AND library = %s",
                                 (job["atom"], library))
                    result["files"] += 1
                elif job.get("no_link"):
                    conn.execute("UPDATE zotero_sent SET file = 'none' WHERE atom_id = %s AND library = %s",
                                 (job["atom"], library))
                    result["not_linked"] += 1
                else:
                    result["not_linked"] += 1       # Zotero refused the link: the file is offered again
        else:
            ready = [j for j in jobs if j.get("attached")]
            missed = result["not_sent"]
            _upload_files(conn, store, writer, ready, library, result)
            result["files"] = len(ready) - (result["not_sent"] - missed)
            result["not_sent"] += len(jobs) - len(ready)
    except WriteError as e:
        raise _stop(e) from None
    return result
