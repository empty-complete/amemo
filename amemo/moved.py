"""Файл переехал или изменился (литература, lit-9; спецификация, разделы 6.5 и 6.6).

  relocate(conn, store, object_id, n, agent=…) — при открытии место не отвечает: файл с тем же именем и размером,
    потом с тем же отпечатком — в той же папке, в папке документов, в папках других известных файлов. Нашёл —
    новое место, старое помечено ушедшим. Путь к файлу или None.
  bind(conn, store, object_id, n, file, agent=…) — «Указать»: тот же отпечаток — место записано; другой — MovedError
    other_file («Это другой файл.»).
  find_folder(conn, store, folder, agent=…) — «Найти», первый шаг: по отпечатку; (найдено, искали): «Найдено 214
    из 230». Второй шаг, по содержанию, — lit-21.
  new_version(conn, store, object_id, file, agent=…) — тот же путь, новые байты: новая версия того же объекта, без
    копии; тот же текст (same_text) — пунктов нет, иначе source_changed.
  check_all(conn, store, agent=…) — «Проверить файлы»: все места по нажатию; быстрая проверка (размер и время),
    отпечаток заново только у изменившихся. {"not_found": 3, "changed": 1}."""
from __future__ import annotations

import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

import psycopg

from . import copies, held, objects, places, review, same_text
from .ocfl_store import ObjectStore


class MovedError(ValueError):
    def __init__(self, message: str, code: str):
        super().__init__(message)
        self.code = code


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _version(conn, object_id, n):
    row = conn.execute("SELECT v.digest, v.size, o.original_name FROM object_version v JOIN object o ON o.id = "
                       "v.object_id WHERE v.object_id = %s AND v.n = %s AND o.kind = 'file'",
                       (object_id, n)).fetchone()
    if row is None or row[0] is None:
        raise MovedError(f"obj:{object_id}: no file version {n}", "not_found")
    return row


def _gone_folders(conn, object_id, n) -> list[Path]:
    out = []
    for host, value in conn.execute("SELECT host, value FROM object_place WHERE object_id = %s AND n = %s AND "
                                    "kind = 'path' ORDER BY added_at DESC LIMIT 20", (object_id, n)).fetchall():
        path = places.path_of(host, value)
        if path is not None and Path(path).parent.is_dir():
            out.append(Path(path).parent)
    return out


def _note(conn, object_id, n, file: Path, agent: str) -> None:
    """Новое место; живые места этой версии, которые больше не отвечают, — ушедшие."""
    with conn.transaction():
        at = objects._lock(conn)
        for place in places.live(conn, _version(conn, object_id, n)[0], among=[object_id]):
            if place.n == n and places.reach(place) is None:
                conn.execute("UPDATE object_place SET gone_at = %s WHERE id = %s", (at, place.id))
        places.note(conn, object_id, n, file, added_by=agent, at=at)


def relocate(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID | str, n: int, *,
             agent: str = "person:local") -> Path | None:
    object_id = objects.object_uuid(object_id)
    digest, size, name = _version(conn, object_id, n)
    if size is None:
        return None
    folders = _gone_folders(conn, object_id, n) + held._folders(conn, store.docs)
    seen, unique = set(), []
    for folder in folders:
        key = os.path.normcase(str(folder))
        if key not in seen:
            seen.add(key)
            unique.append(folder)
    found = held._search(unique, name or "", size, digest)
    if found is None:
        return None
    _note(conn, object_id, n, found, agent)
    return found


def bind(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID | str, n: int, file: Path, *,
         agent: str) -> None:
    object_id = objects.object_uuid(object_id)
    digest, _, _ = _version(conn, object_id, n)
    if held._sha(Path(file)) != digest:
        raise MovedError("the file has other bytes", "other_file")
    _note(conn, object_id, n, Path(file), agent)
    recheck(conn, store, digest)


def recheck(conn: psycopg.Connection, store: ObjectStore, digest: str) -> int:
    """Файл с этим отпечатком снова здесь («Указать», «Найти»; 7.4): источники с итогом no_file у текущих и ждущих
    ревизий кристаллов без облачной связи сверяются заново (level2.judge_source), итог — в строку source; у ревизии,
    где неподтверждённых источников не осталось, закрываются пункты imported. Число сверенных источников."""
    from .check import level2
    from .check.report import Report
    rows = conn.execute(
        "SELECT s.atom_revision_id, s.position, r.payload FROM source s JOIN atom_revision r ON r.id = "
        "s.atom_revision_id JOIN atom a ON a.id = r.atom_id JOIN object_version v ON v.object_id = s.object_id "
        "AND v.n = s.object_version WHERE v.digest = %s AND s.verdict = 'no_file' "
        "AND (r.id IN (SELECT id FROM atom_current) OR r.review_state = 'pending') "
        "AND NOT EXISTS (SELECT 1 FROM remote rm WHERE rm.crystal = a.crystal) ORDER BY 1, 2", (digest,)).fetchall()
    done, touched = 0, set()
    for revision_id, position, payload in rows:
        listed = (payload or {}).get("sources") or []
        if position >= len(listed) or not isinstance(listed[position], dict):
            continue
        try:
            got = level2.judge_source(conn, store, "atom", listed[position], position, Report())
        except (objects.StoreError, objects.ObjectError, OSError):
            continue
        if got.verdict is None or got.verdict == "no_file":
            continue
        conn.execute("UPDATE source SET verdict = %s, page = %s, anchor = %s, checked_at = now() "
                     "WHERE atom_revision_id = %s AND position = %s",
                     (got.verdict, got.page, got.anchor, revision_id, position))
        done += 1
        touched.add(revision_id)
    for revision_id in touched:
        conn.execute(
            "UPDATE review_item SET state = 'obsolete', closed_at = now() WHERE atom_revision_id = %s AND reason = "
            "'imported' AND state = ANY(%s) AND NOT EXISTS (SELECT 1 FROM source s WHERE s.atom_revision_id = %s AND "
            "s.verdict IN ('fuzzy', 'not_found', 'no_file'))", (revision_id, list(review.OPEN), revision_id))
    return done


def _not_found(conn, store) -> list[tuple]:
    """Последние версии файлов, байтов которых здесь нет: (object_id, n, digest, size, name)."""
    # not a removed document (archived and held by no current card or edition: «Убрать» is not undone without a
    # word), and not a file of a cloud crystal that never had a place here: that one is «not here» (moved-select-4)
    rows = conn.execute(
        "SELECT v.object_id, v.n, v.digest, v.size, o.original_name FROM object_version v JOIN object o ON o.id = "
        "v.object_id WHERE o.kind = 'file' AND v.digest IS NOT NULL AND v.n = (SELECT max(n) FROM object_version w "
        "WHERE w.object_id = v.object_id) "
        "AND NOT (EXISTS (SELECT 1 FROM document_preference dp WHERE dp.object_id = o.id AND dp.archived) "
        "AND NOT EXISTS (SELECT 1 FROM source hs JOIN atom_current hr ON hr.id = hs.atom_revision_id JOIN atom ha "
        "ON ha.id = hr.atom_id WHERE hs.object_id = o.id AND hs.quote IS NULL AND ha.kind IN ('document', 'edition') "
        "AND ha.status <> ALL(%s))) "
        "AND NOT (EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = o.id) "
        "AND NOT EXISTS (SELECT 1 FROM object_place op WHERE op.object_id = o.id)) "
        "ORDER BY v.object_id", (list(cards.RETIRED),)).fetchall()
    return [r for r in rows if objects.file_state(conn, store, r[0], r[1]) == "not_found"]


def find_folder(conn: psycopg.Connection, store: ObjectStore, folder: Path, *, agent: str) -> tuple[int, int]:
    missing = _not_found(conn, store)
    found = 0
    for object_id, n, digest, size, name in missing:
        file = held._search([Path(folder)], name or "", size or 0, digest)
        if file is not None:
            _note(conn, object_id, n, file, agent)
            recheck(conn, store, digest)
            found += 1
    return found, len(missing)


def new_version(conn: psycopg.Connection, store: ObjectStore, object_id: uuid.UUID, file: Path, *,
                agent: str) -> int | None:
    """Новая версия объекта из file (тот же путь, другие байты). Номер новой версии или None — такие байты уже есть."""
    digest, st, got = objects._read_once(Path(file))
    with conn.transaction():
        conn.execute("INSERT INTO agent (id) VALUES (%s) ON CONFLICT (id) DO NOTHING", (agent,))
        at = objects._lock(conn)
        row = conn.execute("SELECT n FROM object_version WHERE object_id = %s AND digest = %s",
                           (object_id, digest)).fetchone()
        if row is not None:
            places.note(conn, object_id, row[0], Path(file), added_by=agent, at=at, st=st)
            return None
        # these bytes are another known personal file moved or renamed onto this path, not an edit of this one: the
        # place goes to that file, this object's place is marked gone (note) and _not_found looks for it
        other = conn.execute("SELECT object_id, n FROM object_version WHERE digest = %s AND object_id <> %s AND NOT "
                             "EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = object_version.object_id) "
                             f"ORDER BY {objects.personal_first(conn)}, n DESC LIMIT 1",
                             (digest, object_id)).fetchone()
        if other is not None:
            places.note(conn, other[0], other[1], Path(file), added_by=agent, at=at, st=st)
            return None
        old =conn.execute("SELECT max(n) FROM object_version WHERE object_id = %s", (object_id,)).fetchone()[0]
        n = old + 1
        conn.execute("INSERT INTO object_version (object_id, kind, n, digest, size, recorded_at) "
                     "VALUES (%s, 'file', %s, %s, %s, %s)", (object_id, n, digest, st.st_size, at))
        places.note(conn, object_id, n, Path(file), added_by=agent, at=at, st=st)
        name = conn.execute("SELECT original_name FROM object WHERE id = %s", (object_id,)).fetchone()
        copies.follow(conn, store, object_id, n, Path(file), (name and name[0]) or Path(file).name, digest, by=agent)
        if got is not None and got is not objects._NOT_READ:
            objects._keep_text(conn, digest, got, at)
        questions(conn, object_id, old, n, got, agent=agent, at=at)
    return n


def questions(conn: psycopg.Connection, object_id: uuid.UUID, old: int, n: int, got, *, agent: str, at) -> None:
    """После новой версии n (в её транзакции): тот же текст, что у old (same_text.decide), — пунктов нет; иначе
    source_changed (review.on_new_version). got — текст новой версии (sources.Extracted); не прочитан или прочитана
    часть страниц — пункты, как раньше: равенства не видно."""
    if got is objects._NOT_READ or (got is not None and got.numbers is not None):
        got = None
    old_digest = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                              (object_id, old)).fetchone()[0]
    if old_digest is not None and got is not None:
        facts = conn.execute("SELECT text_norm FROM object_facts WHERE digest = %s", (old_digest,)).fetchone()
        if facts is None or facts[0] is None:
            try:
                same_text.remember(conn, old_digest, objects._from_cache(conn.execute(
                    "SELECT page, text, text_source FROM object_text WHERE digest = %s ORDER BY page",
                    (old_digest,)).fetchall()).pages)
            except IndexError:
                pass
    if not (got is not None and same_text.decide(conn, object_id, old, n, got.pages)):
        review.on_new_version(conn, object_id, n, agent=agent, at=at)


def check_all(conn: psycopg.Connection, store: ObjectStore, *, agent: str) -> dict:
    changed = 0
    rows = conn.execute(
        "SELECT p.id, p.object_id, p.n, p.host, p.value, p.size, p.mtime_ns, v.digest FROM object_place p JOIN "
        "object_version v ON v.object_id = p.object_id AND v.n = p.n WHERE p.kind = 'path' AND p.gone_at IS NULL AND "
        "v.n = (SELECT max(n) FROM object_version w WHERE w.object_id = p.object_id) "
        # an object of a cloud crystal never gets a version here: the server refuses it (object_conflict); the
        # changed file becomes an object of its own when it is cited or added (read-4 moved-select-3)
        "AND NOT EXISTS (SELECT 1 FROM sync_object so WHERE so.object_id = p.object_id)").fetchall()
    for row in rows:
        place = places.Place(*row)
        if places.reach(place) is not None:
            continue
        path = places.path_of(place.host, place.value)
        if path is None or not Path(path).is_file():
            continue
        try:
            if new_version(conn, store, place.object_id, Path(path), agent=agent) is not None:
                changed += 1
        except (OSError, objects.ObjectError):
            continue
    not_found = 0
    for object_id, n, _, _, _ in _not_found(conn, store):
        if relocate(conn, store, object_id, n, agent=agent) is None:
            not_found += 1
    return {"not_found": not_found, "changed": changed}
