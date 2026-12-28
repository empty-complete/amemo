"""Работы заботы о документах (amemo/care.py): то, что делают кнопки её строк, со счётом, «Стоп» и «Продолжить».

  look(conn, agent=…) — взгляд на диск (moved.look): все живые места, потом файлы папки документов без записанного
    места. Идёт уже — та же работа; остановлена недавно — продолжается.
  find(conn, agent=…, folder=…) — «Найти»: потерянные файлы и те, что ждут места, за один обход известных папок;
    folder — «Указать папку»: только она, и после поиска по отпечатку — файлы той же работы («Похоже, это он»).
  keep(conn, agent=…) — «Хранить копию» у файлов из корзины Zotero (care.trashed).
  cards(conn, agent=…) — «Создать»: карточки всем файлам без карточки, без сети.
  read_scans(conn, agent=…, only=…) — «Распознать»: сканы по странице (amemo/scans.py), only — один файл; нечем —
    ocr_unavailable.
  extra(conn, copies=…, texts=…, agent=…) — «Убрать» лишнее (care.extra и page_text.UNUSED). Числа — те, что человек
    видел: лишнего стало больше — care_changed, ничего не убрано. Файл человека не трогает ни один шаг.

Итог работы — поле result её курсора (care.status). Шаг короткий: службе отвечать и во время работы. Каждую работу
можно начать заново: она берёт то, что осталось."""
from __future__ import annotations

import logging
import os
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg

from . import care, cards, cards_fill, copies, doc_jobs, document_list, held, moved, page_text, places, scans, \
    sources, visibility
from .ids import uuid7

log = logging.getLogger(__name__)
SLICE = 0.3                         # секунд одного шага: потом свой шаг делает другая работа
BATCH = 200                         # строк базы за шаг
ROOT_AGE = 60.0                     # секунд помнится, что диск не ответил
WORKS_SECONDS = 15 * 60             # на чтение PDF указанной папки: «Похоже, это он»
CONTINUE = timedelta(hours=1)       # остановленный раньше взгляд начинается сначала: его начало устарело
_END = object()


def _seconds() -> float:
    return time.monotonic() + SLICE


# --- взгляд ---

PLACES = (
    "SELECT p.id, p.object_id, p.n, p.host, p.value, p.size, p.mtime_ns, v.digest, p.seen_at IS NOT NULL "
    "FROM object_place p JOIN object_version v ON v.object_id = p.object_id AND v.n = p.n "
    "WHERE p.kind = 'path' AND p.gone_at IS NULL AND p.id > %s AND p.id < %s ORDER BY p.id LIMIT %s")

# Файл папки документов без живого места, которое ответило, без копии и придержанных байт; убранный — не нужен
BY_PATH = (
    "SELECT o.id, v.n, v.digest, v.size FROM object o JOIN LATERAL (SELECT lv.n, lv.digest, lv.size "
    "FROM object_version lv WHERE lv.object_id = o.id ORDER BY lv.n DESC LIMIT 1) v ON true "
    "WHERE o.kind = 'file' AND v.digest IS NOT NULL AND o.id > %(after)s "
    "AND EXISTS (SELECT 1 FROM object_path op WHERE op.object_id = o.id) "
    "AND NOT EXISTS (SELECT 1 FROM object_copy c WHERE c.digest = v.digest) "
    "AND NOT EXISTS (SELECT 1 FROM object_held h WHERE h.digest = v.digest) "
    "AND NOT EXISTS (SELECT 1 FROM object_place p WHERE p.object_id = o.id AND p.gone_at IS NULL "
    "AND (p.kind = 'zotero' OR (p.kind = 'path' AND p.seen_at IS NOT NULL))) "
    "AND NOT (EXISTS (" + document_list.ARCHIVED + ") AND NOT EXISTS (" + cards.HOLDER + ")) "
    "ORDER BY o.id LIMIT %(limit)s")


def look(conn: psycopg.Connection, *, agent: str) -> dict:
    latest = next(iter(doc_jobs.last(conn, [care.LOOK])), None)
    try:
        if latest is not None and latest["state"] == "stopped" \
                and datetime.now(timezone.utc) - datetime.fromisoformat(latest["stopped_at"]) < CONTINUE:
            return doc_jobs.resume(conn, latest["id"])
        if latest is None or latest["state"] != "running":
            # страница смотрит часто: старые строки не копятся, остаётся последний целый взгляд (care.status)
            conn.execute("DELETE FROM doc_job WHERE kind = %s AND state <> 'running' AND id NOT IN (SELECT id FROM "
                         "doc_job WHERE kind = %s AND state = 'done' AND failed = 0 ORDER BY finished_at DESC LIMIT 1)",
                         (care.LOOK, care.LOOK))
            total = conn.execute("SELECT count(*) FROM object_place WHERE kind = 'path' AND gone_at IS NULL"
                                 ).fetchone()[0]
            # места, которые запишет сам взгляд, новее until: он кончается
            return doc_jobs.start(conn, care.LOOK, params={"agent": agent, "until": str(uuid7())}, total=total,
                                  by=agent, cursor={})
    except doc_jobs.JobError as e:
        if e.code != "job_running":
            raise
    running = doc_jobs.last(conn, [care.LOOK])[0]
    return {key: value for key, value in running.items() if key != "result"}


def _look_step(conn, ctx, params: dict, cursor) -> tuple[object, tuple[int, int] | None]:
    after = uuid.UUID(cursor["after"]) if cursor.get("after") else scans.FIRST
    changed, until, agent = (cursor.get("result") or {}).get("changed", 0), _seconds(), params["agent"]
    docs = bool(cursor.get("docs"))
    if not docs:
        rows = conn.execute(PLACES, (after, uuid.UUID(params["until"]), BATCH)).fetchall()
        if not rows:
            return {"docs": True, "result": {"changed": changed}}, (0, 0)
    else:
        rows = conn.execute(BY_PATH, {"after": after, "limit": BATCH, "retired": document_list.RETIRED}).fetchall() \
            if ctx.store.docs is not None else []
        if not rows:
            return cursor, None
    done = failed = 0
    for row in rows:
        got = _look_by_path(conn, ctx.store, row, agent) if docs else _look(conn, ctx.store, row, agent)
        changed += got == "changed"
        failed += got == "unread"
        done += got != "unread" and not docs            # total считает места
        after = row[0]
        if time.monotonic() > until:
            break
    return {"docs": docs, "after": str(after), "result": {"changed": changed}}, (done, failed)


def _look(conn, store, row: tuple, agent: str) -> str:
    place, seen = places.Place(*row[:8]), row[8]
    path = places.path_of(place.host, place.value)
    if path is not None and not _answers(path):
        if seen:
            moved.unseen(conn, place)
        return "lost"
    try:
        return moved.look(conn, store, place, agent=agent, seen=seen)
    except psycopg.OperationalError:
        raise                                           # базы нет: это не о файле
    except Exception:                                   # noqa: BLE001 — один файл не кончает взгляд
        log.warning("a file was not looked at", exc_info=True)
        return "unread"


def _look_by_path(conn, store, row: tuple, agent: str) -> str:
    object_id, n, digest, size = row
    try:
        return moved.look_by_path(conn, store, object_id, n, digest, size, agent=agent)
    except psycopg.OperationalError:
        raise
    except Exception:                                   # noqa: BLE001 — то же
        log.warning("a file of the documents folder was not looked at", exc_info=True)
        return "unread"


_ROOTS: dict[str, tuple[float, bool]] = {}


def _root(path: str) -> str | None:
    """Диск или сетевая папка этого пути: их отключают целиком. None — свой диск системы."""
    if os.name == "nt":
        return Path(path).anchor or None
    parts = Path(path).parts
    return str(Path(*parts[:3])) if len(parts) > 3 and parts[1] in ("mnt", "media", "Volumes") else None


def _answers(path: str) -> bool:
    """Диск пути отвечает сейчас. Отключённая сетевая папка отвечает секундами: её спрашивают раз в ROOT_AGE, а не о
    каждом файле."""
    root = _root(path)
    if root is None:
        return True
    if root not in _ROOTS or time.monotonic() - _ROOTS[root][0] > ROOT_AGE:
        there = os.path.isdir(root)
        _ROOTS[root] = (time.monotonic(), there)
    return _ROOTS[root][1]


# --- «Найти» ---

class _Search:
    """Обход папок между шагами одной работы. Живёт в памяти службы: после перезапуска начинается заново и ищет то,
    что ещё потеряно."""

    def __init__(self, conn, ctx, params: dict):
        self.folder = Path(params["folder"]) if params.get("folder") else None
        self.lost: dict[str, list[tuple]] = {}
        self.cut: list = []
        self.offers: list[dict] = []
        self.other = False
        rows = moved.lost(conn)
        for object_id, n, digest, _, _ in rows:
            self.lost.setdefault(digest, []).append((object_id, n))
        waiting = held._held(conn)
        self.waiting = {digest: name for digest, name, _ in waiting}
        folders = [self.folder] if self.folder is not None else self._known(conn, ctx.store)
        self.steps = held.search(folders, [(digest, name or "", size) for _, _, digest, size, name in rows
                                           if size is not None] + waiting, limit=doc_jobs.FOLDER_MAX, cut=self.cut)

    def _known(self, conn, store) -> list[Path]:
        """Папки, где потерянные файлы лежали, потом остальные известные (held._folders)."""
        ids = [object_id for rows in self.lost.values() for object_id, _ in rows]
        were = [places.path_of(host, value) for host, value in conn.execute(
            "SELECT host, regexp_replace(value, '[^/]*$', '') FROM object_place WHERE kind = 'path' "
            "AND object_id = ANY(%s) GROUP BY 1, 2 ORDER BY max(added_at) DESC", (ids,)).fetchall()]
        there = [Path(path) for path in were if path is not None and _answers(path)]
        if len(there) > held.FOLDERS_MAX:
            self.cut.append(True)
        return moved._once([folder for folder in there[:held.FOLDERS_MAX] if folder.is_dir()]
                           + held._folders(conn, store.docs, cut=self.cut))

    def next(self):
        try:
            return next(self.steps, _END)
        except Exception:                               # noqa: BLE001 — обход оборвался: «искали не везде»
            log.warning("the search of files broke off", exc_info=True)
            self.cut.append(True)
            return _END

    def further(self, conn, ctx) -> bool:
        """Второй шаг «Указать папку»: файлы той же работы для тех, кого не нашёл первый. False — больше искать нечего,
        и работа кончена."""
        if self.other or self.folder is None or not self.lost:
            return False
        self.other = True
        self.steps = moved.same_works(conn, self.folder, [o for rows in self.lost.values() for o, _ in rows],
                                      forbidden=ctx.forbidden, cut=self.cut, seconds=WORKS_SECONDS)
        return True


_SEARCH: dict[str, _Search] = {}


def find(conn: psycopg.Connection, *, agent: str, folder: Path | None = None) -> dict:
    job = doc_jobs.start(conn, care.FIND, params={"agent": agent, "folder": str(folder) if folder else None,
                                                  "run": str(uuid7())}, total=len(moved.lost(conn)), by=agent,
                         cursor={})
    if folder is not None:
        held._remember(folder)
    return job


def _find_step(conn, ctx, params: dict, cursor) -> tuple[object, tuple[int, int] | None]:
    if cursor.get("end"):
        return cursor, None
    run, agent, until = params["run"], params["agent"], _seconds()
    if run not in _SEARCH:
        _SEARCH.clear()                                 # одна работа вида: прежний обход не нужен
        _SEARCH[run] = _Search(conn, ctx, params)
    search, result = _SEARCH[run], {"found": 0, "bound": 0, **(cursor.get("result") or {})}
    undo = cursor.get("undo", [])
    found, end = 0, False
    while not end and time.monotonic() < until:
        got = search.next()
        if got is _END:
            end = not search.further(conn, ctx)
        elif isinstance(got, dict):
            search.offers.append(got)
            if len(search.offers) >= moved.OFFERS:
                search.cut.append(True)
                end = True
        elif got is not None:
            digest, file = got
            if digest not in search.waiting and digest not in search.lost:
                continue
            since, name = datetime.now(timezone.utc), None
            if digest in search.waiting and _quietly(held.bind, conn, ctx.store, digest, file, agent=agent):
                name = search.waiting.pop(digest)
                result["bound"] += 1
            rows = search.lost.get(digest, [])
            # одного места довольно всем документам с этими байтами (moved.LOST)
            if any([_quietly(_place, conn, ctx.store, *row, digest, file, agent) for row in rows]):
                found += len(search.lost.pop(digest))
            # Только новое место этой работы. Уже известные пути не убираем.
            try:
                key = places.form(file).key
            except places.NoDistro:
                continue
            rows = conn.execute(
                "SELECT p.id, p.seen_at FROM object_place p JOIN object_version v "
                "ON v.object_id = p.object_id AND v.n = p.n WHERE v.digest = %s AND p.added_by = %s "
                "AND p.kind = 'path' AND p.key = %s AND p.added_at >= %s AND p.gone_at IS NULL "
                "AND p.seen_at IS NOT NULL", (digest, agent, key, since)).fetchall()
            undo.extend([str(place), seen.isoformat(), name] for place, seen in rows)
    result["found"] += found
    if not end:
        return {"result": result, "undo": undo}, (found, 0)
    left = sum(len(rows) for rows in search.lost.values())
    result |= {"left": left, "cut": bool(search.cut) and bool(left or search.waiting),
               "offers": [one["id"] for one in moved.offer(conn, search.offers)]}
    _SEARCH.pop(run, None)
    return {"end": True, "result": result, "undo": undo}, (found, 0)


def _place(conn, store, object_id: uuid.UUID, n: int, digest: str, file: Path, agent: str) -> bool:
    moved._note(conn, object_id, n, file, agent)
    moved._recheck_quietly(conn, store, digest, agent=agent)
    return True


def _quietly(act, *args, **named) -> bool:
    """Файл, который исчез или занят, пока его привязывали, остаётся ненайденным, а поиск идёт дальше."""
    try:
        return act(*args, **named)
    except psycopg.OperationalError:
        raise
    except Exception:                                   # noqa: BLE001
        log.warning("a found file was not bound", exc_info=True)
        return False


# --- «Хранить копию» у файлов из корзины Zotero ---

def keep(conn: psycopg.Connection, *, agent: str) -> dict:
    items = care.trashed(conn)
    return doc_jobs.start(conn, care.KEEP, params={"items": items, "agent": agent}, total=len(items), by=agent,
                          cursor={"i": 0})


def _keep_step(conn, ctx, params: dict, cursor) -> tuple[object, bool | None]:
    from .zotero import files as zotero_files
    from .zotero.client import ZoteroError
    i, result, agent = cursor["i"], dict(cursor.get("result") or {}), params["agent"]
    if i >= len(params["items"]):
        return cursor, None
    library, item, key, object_id, n = params["items"][i]
    kept = False
    created = list(cursor.get("undo") or [])
    try:
        if object_id is None and "code" not in result:  # Zotero уже не ответил: о прочих его не спрашивают
            object_id, n = zotero_files.take(conn, ctx.store, library, item, key, agent=agent,
                                             forbidden=ctx.forbidden) or (None, None)
        if object_id is not None:
            copies.keep(conn, ctx.store, object_id, n, by=agent, created=created)
            kept = True
    except ZoteroError as e:
        result["code"] = f"zotero_{e.kind}" if e.kind in ("closed", "forbidden", "version") else "zotero_silent"
    except psycopg.OperationalError:
        raise
    except Exception:                                   # noqa: BLE001 — один файл не кончает работу
        log.warning("a file in the trash of Zotero was not kept", exc_info=True)
    return {"i": i + 1, "result": result, "undo": created}, kept


# --- «Создать» ---

def cards_(conn: psycopg.Connection, *, agent: str) -> dict:
    return doc_jobs.start(conn, care.CARDS, params={"agent": agent}, total=document_list.no_card(conn), by=agent,
                          cursor={})


def _cards_step(conn, ctx, params: dict, cursor) -> tuple[object, tuple[int, int] | None]:
    after, until = uuid.UUID(cursor["after"]) if cursor.get("after") else scans.FIRST, _seconds()
    done = failed = 0
    created = list(cursor.get("undo") or [])
    with visibility.using([row[0] for row in conn.execute("SELECT id FROM crystal")]):
        rows = cards_fill.without_card(conn, BATCH, after=after)
        if not rows:
            return cursor, None
        for object_id, n, _, _ in rows:
            try:
                # в транзакции файл берётся со своего места: потерянный ищет «Найти», а не каждая карточка
                with conn.transaction():
                    cards_fill.from_file(conn, ctx.store, object_id, n, agent=params["agent"], created=created)
                done += 1
            except psycopg.OperationalError:
                raise
            except Exception:                           # noqa: BLE001 — один файл не кончает работу
                log.warning("a file got no card", exc_info=True)
                failed += 1
            after = object_id
            if time.monotonic() > until:
                break
    return {"after": str(after), "undo": created}, (done, failed)


# --- «Распознать» ---

def read_scans(conn: psycopg.Connection, *, agent: str, only: uuid.UUID | None = None) -> dict:
    total = scans.count(conn, only)
    if only is not None and not total:
        raise doc_jobs.JobError(f"obj:{only} is not a scan without text", "not_found", 404)
    if sources.ocr_languages() is None:
        raise doc_jobs.JobError("reading scans is off or has no language data", "ocr_unavailable")
    return doc_jobs.start(conn, care.SCANS, params={"agent": agent, "only": str(only) if only else None}, total=total,
                          by=agent, cursor={})


def _scans_step(conn, ctx, params: dict, cursor) -> tuple[object, tuple[int, int] | None]:
    start = uuid.UUID(cursor["from"]) if cursor.get("from") else scans.FIRST
    row = scans.next_(conn, start, again=bool(cursor.get("again")),
                      only=uuid.UUID(params["only"]) if params.get("only") else None)
    if row is None:
        return cursor, None
    object_id, n, name = row
    try:
        read, total = scans.read_page(conn, ctx.store, object_id, n)
    except psycopg.OperationalError:
        raise
    except Exception:                                   # noqa: BLE001 — битый или занятый файл: дальше — следующий
        log.warning("a scan was not read", exc_info=True)
        return {"from": str(object_id)}, (0, 1)
    if read < total:
        return {"from": str(object_id), "again": True, "result": {"name": name, "page": read, "pages": total}}, (0, 0)
    digest = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                          (object_id, n)).fetchone()
    moved.arrived(conn, ctx.store, digest[0], read=True)
    return {"from": str(object_id)}, (1, 0)


# --- «Убрать» лишнее ---

def extra(conn: psycopg.Connection, *, copies_: int, texts: int, agent: str) -> dict:
    items, now = care.extra(conn), page_text.unused(conn)[0]
    total = sum(one[2] for one in items)
    if total > copies_ or now > texts:
        raise doc_jobs.JobError("there is more to remove than was shown", "care_changed")
    return doc_jobs.start(conn, care.EXTRA, params={"items": items, "agent": agent}, total=total, by=agent,
                          cursor={"i": 0})


def _extra_step(conn, ctx, params: dict, cursor) -> tuple[object, tuple[int, int] | None]:
    i, items = cursor["i"], params["items"]
    result = {"copies": 0, "bytes": 0, "texts": 0, **(cursor.get("result") or {})}
    if i > len(items):
        return cursor, None
    if i == len(items):
        texts, size = page_text.unused(conn)
        page_text.forget_unused(conn)
        result |= {"texts": texts, "bytes": result["bytes"] + size, "stay": copies.counts(conn)["files"]}
        return {"i": i + 1, "result": result}, (0, 0)
    object_id, n, count, size = items[i]
    try:
        copies.forget(conn, ctx.store, object_id, int(n), by=params["agent"])   # файл человека читается заново
    except psycopg.OperationalError:
        raise
    except Exception:                                   # noqa: BLE001 — файла уже нет или он другой: копия остаётся
        log.info("a copy stays", exc_info=True)
        return {"i": i + 1, "result": result}, (0, count)
    result |= {"copies": result["copies"] + count, "bytes": result["bytes"] + size}
    return {"i": i + 1, "result": result}, (count, 0)


for _kind, _step in ((care.LOOK, _look_step), (care.FIND, _find_step), (care.KEEP, _keep_step),
                     (care.CARDS, _cards_step), (care.SCANS, _scans_step), (care.EXTRA, _extra_step)):
    doc_jobs.register(_kind, _step, bar=False)
