"""Копии файлов в хранилище (литература, lit-10a; спецификация, раздел 6.7; таблица object_copy, 0070).

amemo больше не копирует файл сам: копию делает нажатие человека («Хранить копию») или дело, у которого байтов больше
нигде нет (обмен, подборка, сервер команды, вложение). Каждая копия записана строкой object_copy, поэтому её потерю
видят бэкап и проверка хранилища, а не только отсутствие места.

  add(conn, store, object_id, n, file, name, digest, user=…, message=…, origin=…) — единственный вызов
    store.add_version (раскладка object: версия n объекта; хранилище держит версии подряд) и строка object_copy.
  add_in_row(…) — то же с тем же файлом под пропущенными номерами перед n (хранилище держит версии подряд); False —
    в хранилище уже есть n или больше, ничего не записано.
  keep(conn, store, object_id, n, by=…) — «Хранить копию»: байты с места или из придержанного файла → один объект
    хранилища на отпечаток (раскладка digest), версия 3 встаёт и без копий 1 и 2; два документа с одними байтами
    делят одну копию. Дальше новые версии этого документа тоже сохраняются (follow).
  forget(conn, store, object_id, n, by=…) — «Убрать копию»: только когда тот же отпечаток лежит, прочитанный заново
    тем же шагом, в месте, которое считается (places.counts; не папки amemo, не временные папки, не корзины, не место
    вида url). Нет такого места — CopyError copy_nowhere: «Больше нигде нет.» Прежняя копия (раскладка object) —
    весь объект хранилища, поэтому каждая его версия должна найтись в другом месте.
  forget_many(conn, objects, by=…) — то же работой со счётом и «Стоп» (doc_jobs, вид copies_remove).
  note_existing(conn, store) — прежние копии в хранилище → строки origin = before; работа после запуска службы.
  counts(conn) — {"files", "bytes"}: «Копии: 214 файлов, 3,1 ГБ».
  where(conn, store, digest) — где копия отпечатка: (layout, object_id, n) или None.
  owed(conn, digest) — копия отпечатка обязана быть в хранилище (строка object_copy или база ещё не знает).
  owned(conn, digest), only_own(conn, store, digest) — отпечаток есть у своего документа человека; копия — его
    единственный файл.
"""
from __future__ import annotations

import hashlib
import logging
import uuid
from datetime import datetime, timezone
from pathlib import Path

import psycopg

from .ocfl_store import ObjectStore, StoreError

log = logging.getLogger(__name__)

ORIGINS = ("before", "press", "bundle", "backup", "fetched", "attachment")
JOB = "copies_remove"


class CopyError(ValueError):
    def __init__(self, message: str, code: str, status: int = 409):
        super().__init__(message)
        self.code = code
        self.status = status


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _table(conn) -> bool:
    return conn.execute("SELECT to_regclass('object_copy')").fetchone()[0] is not None


def _note(conn, digest: str, layout: str, object_id, n: int | None, origin: str, by: str | None, *,
          replace: bool = False) -> None:
    if origin not in ORIGINS:
        raise ValueError(f"origin {origin!r}")
    if not _table(conn):                     # база до 0070 (тест с migrations_before): строки ещё негде писать
        return
    action = ("DO UPDATE SET layout = excluded.layout, object_id = excluded.object_id, n = excluded.n, "
              "origin = excluded.origin, kept_at = excluded.kept_at, kept_by = excluded.kept_by") if replace \
        else "DO NOTHING"
    conn.execute("INSERT INTO object_copy (digest, layout, object_id, n, origin, kept_at, kept_by) "
                 f"VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (digest) {action}",
                 (digest, layout, object_id, n, origin, _now(), by))


# --- копии, которые кладёт дело (обмен, подборка, сервер команды, вложение) ---

def add(conn, store: ObjectStore, object_id, n: int, file: Path, name: str, digest: str, *, user: str, message: str,
        origin: str) -> None:
    """Версия n объекта — в хранилище (ObjectStore.add_version: тот же номер с тем же содержимым принимается, иное
    откатывается) и строка object_copy."""
    store.add_version(object_id, n, Path(file), name, digest, user=user, message=message)
    _note(conn, digest, "object", object_id, n, origin, user)


def add_in_row(conn, store: ObjectStore, object_id, n: int, file: Path, name: str, digest: str, *, user: str,
               message: str, origin: str) -> bool:
    """Version n into the store, with the same file under the missing numbers before it (the store keeps versions in
    a row; no row names those places, and objects._copy_file takes a place only when its digest is the version's).
    False — the store already holds n or more: nothing is written (second reading r2-lost-3-gap, readers-4)."""
    head = store.head(object_id)
    if head >= n:
        return False
    for gap in range(head + 1, n):
        store.add_version(object_id, gap, Path(file), name, digest, user=user,
                          message=f"{message}, place of version {gap}")
    add(conn, store, object_id, n, file, name, digest, user=user, message=message, origin=origin)
    return True


# --- где копия ---

def where(conn, store: ObjectStore, digest: str) -> tuple[str, object, int | None] | None:
    """Копия отпечатка в хранилище: ('digest', digest, None) — свой объект отпечатка; ('object', object_id, n) —
    версия объекта прежней раскладки с этим отпечатком; None — копии нет."""
    if store.digest_content(digest) is not None:
        return "digest", digest, None
    from . import objects
    for object_id, n in conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s "
                                     f"ORDER BY {objects.personal_first(conn)}, n", (digest,)).fetchall():
        if objects._copy_file(store, object_id, n, digest) is not None:
            return "object", object_id, n
    return None


def owed(conn, digest: str) -> bool:
    """A copy of this digest must be in the store: a row of object_copy names it, or the base cannot tell yet (no
    table, or old copies not yet written down: no copies_noted mark). A base born keeping files in place that never
    made a store root had no copy at all. False — nothing demands the bytes here (a bundle or a cloud crystal brought
    the version without them): a full backup lists the version outside instead of failing on it."""
    if not _table(conn):
        return True
    if conn.execute("SELECT 1 FROM object_copy WHERE digest = %s", (digest,)).fetchone() is not None:
        return True
    marks = {k for (k,) in conn.execute("SELECT key FROM meta WHERE key IN ('copies_noted', 'files_in_place', "
                                       "'store_made')").fetchall()}
    return "copies_noted" not in marks and not ("files_in_place" in marks and "store_made" not in marks)


def owned(conn, digest: str) -> bool:
    """A version with this digest belongs to a document of the person's own: an object that is not a copy of a cloud
    crystal's object (sync_object with origin pulled)."""
    pulled = ("AND NOT EXISTS (SELECT 1 FROM sync_object s WHERE s.object_id = v.object_id AND s.origin = 'pulled')"
              if conn.execute("SELECT to_regclass('sync_object')").fetchone()[0] is not None else "")
    return conn.execute(f"SELECT EXISTS (SELECT 1 FROM object_version v WHERE v.digest = %s {pulled})",
                        (digest,)).fetchone()[0]


def only_own(conn, store: ObjectStore, digest: str) -> bool:
    """The copy of this digest is the only file of a document of the person's own: no place outside the store holds
    it (elsewhere). An action about a colleague's file («Убрать» after «Автор забрал файл») never drops it."""
    return owned(conn, digest) and elsewhere(conn, store, digest) is None


def _fresh(file: Path) -> str | None:
    """Отпечаток файла, прочитанного сейчас, без памяти процесса: «Убрать копию» верит только тому, что видит."""
    try:
        with open(file, "rb") as f:
            return "sha256:" + hashlib.file_digest(f, "sha256").hexdigest()
    except OSError:
        return None


def elsewhere(conn, store: ObjectStore, digest: str, *, quick: bool = False) -> Path | None:
    """Место вне хранилища, где лежит этот отпечаток и которое считается: записанные места вида path и пути папки
    документов; папки amemo, временные папки и корзины не считаются (places.counts), как и сам корень хранилища и
    придержанные байты. Файл читается заново; quick — для счёта перед «Убрать копии»: размер и время те же, что у
    записанного места, — без чтения (само удаление читает заново)."""
    from . import held, objects, places

    seen: set[str] = set()
    candidates: list[Path] = []
    for place in places.live(conn, digest):
        path = places.path_of(place.host, place.value)
        if path is not None:
            candidates.append(Path(path))
    if store.docs is not None:
        for (rel,) in conn.execute("SELECT p.path FROM object_path p WHERE p.object_id IN (SELECT object_id FROM "
                                   "object_version WHERE digest = %s) ORDER BY p.added_at DESC", (digest,)).fetchall():
            found = objects._locate(Path(store.docs), rel)
            if found is not None:
                candidates.append(found)
    roots = [store.root, store.root.with_name(store.root.name + ".tmp")]
    held_dir = held.root()
    if held_dir is not None:
        roots.append(held_dir)
    for file in candidates:
        try:
            real = file.resolve()
        except OSError:
            continue
        if str(real) in seen:
            continue
        seen.add(str(real))
        if any(real.is_relative_to(r.resolve()) for r in roots if r is not None) or not places.counts(real) \
                or places.online_only(real):            # «Не скачан»: its bytes are not on this computer (6.7)
            continue
        if real.is_file() and (_quick(conn, real, digest) if quick else _fresh(real) == digest):
            return real
    return None


def _quick(conn, file: Path, digest: str) -> bool:
    from . import objects
    size = conn.execute("SELECT max(size) FROM object_version WHERE digest = %s", (digest,)).fetchone()[0]
    return objects._file_digest(file, size) == digest


def drive(path: Path) -> str:
    """Диск места для строки «Останутся на дисках: C:, D:.»: буква диска (и /mnt/c из WSL) или точка монтирования."""
    text = str(path)
    if len(text) >= 2 and text[1] == ":":
        return text[0].upper() + ":"
    parts = Path(text).parts
    if len(parts) >= 3 and parts[1] == "mnt" and len(parts[2]) == 1:
        return parts[2].upper() + ":"
    at = Path(text)
    while not at.is_mount() and at.parent != at:
        at = at.parent
    return str(at)


def preview(conn: psycopg.Connection, store: ObjectStore) -> dict:
    """Перед «Убрать копии»: сколько уйдёт («Уберём 180.»), скольких больше нигде нет («34 больше нигде нет.») и на
    каких дисках останутся файлы («Останутся на дисках: C:, D:.»). Без записи; места — по размеру и времени."""
    will, nowhere, drives = 0, 0, set()
    for object_id, n in _copied_versions(conn, store, None):
        digest = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                              (object_id, n)).fetchone()[0]
        got = where(conn, store, digest)
        if got is None:
            continue
        found = [elsewhere(conn, store, d, quick=True) for d in _holder_digests(store, got[0], got[1])]
        if all(f is not None for f in found):
            will += 1
            drives.update(drive(f) for f in found if f is not None)
        else:
            nowhere += 1
    return {"will": will, "nowhere": nowhere, "drives": sorted(drives)}


# --- «Хранить копию» ---

def _version(conn, object_id: uuid.UUID, n: int) -> tuple[str, str]:
    row = conn.execute("SELECT v.digest, o.original_name FROM object_version v JOIN object o ON o.id = v.object_id "
                       "WHERE v.object_id = %s AND v.n = %s", (object_id, n)).fetchone()
    if row is None:
        raise CopyError(f"obj:{object_id}: no version {n}", "not_found", 404)
    if row[0] is None:
        raise CopyError(f"obj:{object_id}: version {n} has no file", "invalid_request", 422)
    return row[0], row[1] or "file"


def _keep_file(conn, store: ObjectStore, file: Path, name: str, digest: str, object_id, n: int, *, by: str | None,
               origin: str) -> None:
    """Под блокировкой объектов вызывающего: корень хранилища, объект отпечатка, строка."""
    from . import objects
    objects.init_store(conn, store)
    try:
        store.keep_digest(Path(file), name, digest, user=by or "amemo", message=f"amemo: keep a copy of {name}")
    except StoreError as e:
        if isinstance(e.__cause__, OSError):
            raise
        raise CopyError(f"{name}: {e}", "other_file") from None
    _note(conn, digest, "digest", None, None, origin, by, replace=True)


def keep(conn: psycopg.Connection, store: ObjectStore, object_id, n: int, *, by: str,
         created: list | None = None) -> dict:
    """«Хранить копию». Копия уже есть — строка записывается, если её не было; байтов нигде нет — file_not_here."""
    from . import objects
    object_id = objects.object_uuid(object_id)
    digest, name = _version(conn, object_id, n)
    if where(conn, store, digest) is None:
        found, _ = objects._find(conn, store, object_id, n, ask_zotero=True, online=True)     # a press of the person
        if found is None:
            raise CopyError(f"obj:{object_id}: the file of version {n} is not here", "file_not_here", 404)
    else:
        found = None
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (by,))
        objects._lock(conn)
        got = where(conn, store, digest)
        if got is not None:
            layout, holder, hn = got
            _note(conn, digest, layout, holder if layout == "object" else None, hn, "before", None)
        else:
            if found is None:
                raise CopyError(f"obj:{object_id}: the file of version {n} is not here", "file_not_here", 404)
            _keep_file(conn, store, found, name, digest, object_id, n, by=by, origin="press")
            if created is not None:
                at = conn.execute("SELECT kept_at FROM object_copy WHERE digest = %s", (digest,)).fetchone()
                created.append([str(object_id), n, at[0].isoformat()])
    return {"state": "copy"}


def follow(conn, store: ObjectStore, object_id, n: int, file: Path, name: str, digest: str, *,
           by: str | None) -> bool:
    """Новая версия документа, у которого человек нажал «Хранить копию», тоже сохраняется (раздел 6.7). Под
    блокировкой объектов вызывающего; сбой хранилища не отменяет новую версию: она остаётся на месте."""
    if not _table(conn) or not conn.execute(
            "SELECT EXISTS (SELECT 1 FROM object_copy c JOIN object_version v ON v.digest = c.digest "
            "WHERE v.object_id = %s AND v.n < %s AND c.origin = 'press')", (object_id, n)).fetchone()[0]:
        return False
    try:
        with conn.transaction():
            _keep_file(conn, store, file, name, digest, object_id, n, by=by, origin="press")
    except (StoreError, CopyError, OSError) as e:
        log.warning("copies: the new version obj:%s v%s is not kept: %s", object_id, n, e)
        return False
    return True


# --- «Убрать копию» ---

def _holder_digests(store: ObjectStore, layout: str, holder) -> list[str]:
    if layout == "digest":
        return [holder]
    inventory = store._inventory(holder) or {}
    return sorted({f"sha256:{d}" for v in inventory.get("versions", {}).values() for d in (v.get("state") or {})})


def _plan(conn, store: ObjectStore, digest: str) -> tuple[str, object, list[str]]:
    got = where(conn, store, digest)
    if got is None:
        raise CopyError("no copy of this file", "no_copy")
    layout, holder, _ = got
    digests = _holder_digests(store, layout, holder)
    for d in digests:
        if elsewhere(conn, store, d) is None:
            raise CopyError("not found anywhere else", "copy_nowhere")
    return layout, holder, digests


def forget(conn: psycopg.Connection, store: ObjectStore, object_id, n: int, *, by: str) -> dict:
    """«Убрать копию». Решение — по месту, прочитанному заново под блокировкой объектов прямо перед удалением: файл,
    который изменился в тот же момент, копию не уберёт."""
    from . import objects
    object_id = objects.object_uuid(object_id)
    digest, _ = _version(conn, object_id, n)
    _plan(conn, store, digest)              # отказ без блокировки, если и так видно
    with conn.transaction():
        objects._lock(conn)
        layout, holder, digests = _plan(conn, store, digest)
        store.drop(holder)
        if _table(conn):
            if layout == "digest":
                conn.execute("DELETE FROM object_copy WHERE digest = %s", (holder,))
            else:
                conn.execute("DELETE FROM object_copy WHERE layout = 'object' AND object_id = %s", (holder,))
            for d in digests:              # тот же отпечаток мог лежать и в другом объекте хранилища
                got = where(conn, store, d)
                if got is not None:
                    _note(conn, d, got[0], got[1] if got[0] == "object" else None, got[2], "before", None)
    return {"state": objects.file_state(conn, store, object_id, n)}


def _job_step(conn, ctx, params: dict, cursor) -> tuple[object, bool | None]:
    items = params.get("items") or []
    i = cursor if isinstance(cursor, int) else 0
    if i >= len(items):
        return i, None
    object_id, n = items[i]
    try:
        forget(conn, ctx.store, object_id, int(n), by=params.get("by") or "amemo")
    except (CopyError, StoreError, OSError, ValueError):
        return i + 1, False
    return i + 1, True


def _copied_versions(conn, store: ObjectStore, objects_: list | None) -> list[list]:
    """(object_id, n) версий с копией: одна на отпечаток (одна копия — одно удаление)."""
    if not _table(conn):
        return []
    where_, args = ("AND v.object_id = ANY(%s)", (list(objects_),)) if objects_ is not None else ("", ())
    rows = conn.execute("SELECT DISTINCT ON (v.digest) v.object_id, v.n, v.digest FROM object_version v JOIN "
                        f"object_copy c ON c.digest = v.digest WHERE v.digest IS NOT NULL {where_} "
                        "ORDER BY v.digest, v.object_id, v.n", args).fetchall()
    return [[str(o), n] for o, n, _ in rows]


def forget_many(conn: psycopg.Connection, store: ObjectStore, objects_: list | None, *, by: str) -> dict:
    """«Убрать копии» работой со счётом и «Стоп»: objects_ — у этих документов, None — все копии."""
    from . import doc_jobs
    items = _copied_versions(conn, store, objects_)
    return doc_jobs.start(conn, JOB, params={"items": items, "by": by}, total=len(items), by=by)


def _register() -> None:
    from . import doc_jobs
    doc_jobs.register(JOB, _job_step)


# --- прежние копии и счёт ---

def note_existing(conn: psycopg.Connection, store: ObjectStore) -> int:
    """Копии, которые amemo сделал до этого выпуска, → строки object_copy с origin = before. Корня хранилища нет —
    ничего не делается и отметка не ставится: неподключённый том не должен выглядеть базой без копий."""
    if not _table(conn) or not (store.root / "0=ocfl_1.1").is_file():
        return 0
    if conn.execute("SELECT 1 FROM meta WHERE key = 'copies_noted'").fetchone() is not None:
        return 0
    from . import objects
    noted = 0
    for object_id, n, digest in conn.execute(
            "SELECT v.object_id, v.n, v.digest FROM object_version v WHERE v.digest IS NOT NULL AND NOT EXISTS "
            "(SELECT 1 FROM object_copy c WHERE c.digest = v.digest) ORDER BY v.object_id, v.n").fetchall():
        if objects._copy_file(store, object_id, n, digest) is None:
            continue
        before = conn.execute("SELECT 1 FROM object_copy WHERE digest = %s", (digest,)).fetchone()
        if before is None:
            _note(conn, digest, "object", object_id, n, "before", None)
            noted += 1
    conn.execute("INSERT INTO meta (key, value) VALUES ('copies_noted', 'true'::jsonb) ON CONFLICT (key) DO NOTHING")
    return noted


def counts(conn: psycopg.Connection) -> dict:
    """Сколько копий и сколько места: одна строка на отпечаток, размер — из его версии."""
    if not _table(conn):
        return {"files": 0, "bytes": 0}
    files, size = conn.execute(
        "SELECT count(*), coalesce(sum(s), 0) FROM (SELECT (SELECT max(v.size) FROM object_version v "
        "WHERE v.digest = c.digest) AS s FROM object_copy c) t").fetchone()
    return {"files": int(files), "bytes": int(size)}


def lost(conn: psycopg.Connection, store: ObjectStore) -> bool:
    """Записанная копия, которой в хранилище нет: had_copies, неподключённый том."""
    if not _table(conn):
        return False
    for digest, layout, object_id, n in conn.execute(
            "SELECT digest, layout, object_id, n FROM object_copy ORDER BY digest").fetchall():
        if layout == "digest":
            if store.digest_content(digest) is None:
                return True
        elif where(conn, store, digest) is None:
            return True
    return False


_register()
