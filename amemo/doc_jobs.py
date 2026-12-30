"""Работы со счётом и «Стоп» (литература, lit-7; спецификация, раздел 6.2; таблица doc_job, 0070).

Добавление папки, проверка файлов, чтение Zotero и другие долгие дела идут шагами по одному файлу. Строка doc_job
держит счёт и курсор, поэтому работу можно остановить и продолжить, и она переживает перезапуск службы.

  register(kind, step) — вид работы вносит себя сам (модуль своей части): step(conn, ctx, params, cursor) делает
    один шаг и отвечает (новый курсор, удача: True, False — шаг не вышел и посчитан в failed, None — шагов больше
    нет, (3, 1) — шаг взял несколько файлов: три вышли, один нет). ctx — то, что даёт служба (store, forbidden).
    Курсор — номер файла или словарь; шаг со словарём, упавший FALLS раза подряд, кончает работу (failed). Поле result
    такого словаря — итог работы для экрана (last). bar=False — у работы своё место на экране, полоса её не называет.
  start(conn, kind, params=…, total=…, by=…) — новая работа в состоянии running; работа того же вида уже идёт —
    JobError job_running.
  stop(conn, id) / resume(conn, id) — «Стоп» и «Продолжить»; view(conn) — последние работы для экрана; last(conn,
    виды) — последняя работа каждого вида с итогом.
  interrupted(conn) — при запуске службы: незаконченная работа становится stopped, человек продолжает её сам.
  tick(conn, ctx, budget=…) — исполнитель службы: шаги идущих работ, пока не кончится время budget; шаг короткий,
    блокировка объектов — на один файл (её берёт сам шаг), служба отвечает во время работы.
  Шаг, который ждёт свой процесс (список, amemo/cite/worker.py), отвечает (курсор, WAIT): счёт он ведёт сам, а
    исполнитель переходит к следующей работе.

У fill на время обращения к модели вместо общей блокировки занят только его курсор."""
from __future__ import annotations

import logging
import os
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import psycopg
from psycopg.types.json import Jsonb

from . import objects, places
from .ids import uuid7

log = logging.getLogger(__name__)
Step = Callable[[psycopg.Connection, object, dict, object], tuple[object, bool | str | tuple[int, int] | None]]
WAIT = "wait"
FALLS = 3                       # падений подряд одного шага со словарём-курсором: дальше работа кончена, а не вечна
STEPS: dict[str, Step] = {}
OWN_PLACE: set[str] = {"list"}  # виды со своим местом на экране: окно «Список», строки заботы (amemo/care.py)
STATES = ("running", "stopped", "done", "failed")
JOBS_LOCK = 0x616D656D0000000A         # ключ pg_advisory_lock исполнителя: «amemo» + 10, один на базу


class JobError(ValueError):
    def __init__(self, message: str, code: str, status: int = 409):
        super().__init__(message)
        self.code = code
        self.status = status


def register(kind: str, step: Step, *, bar: bool = True) -> None:
    STEPS[kind] = step
    if not bar:
        OWN_PLACE.add(kind)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _row(conn, job_id) -> dict:
    row = conn.execute("SELECT id, kind, state, total, done, failed, started_at, stopped_at, finished_at "
                       "FROM doc_job WHERE id = %s", (job_id,)).fetchone()
    if row is None:
        raise JobError(f"no job {job_id}", "not_found", 404)
    return _view(row)


def _view(row) -> dict:
    job_id, kind, state, total, done, failed, started, stopped, finished = row
    return {"id": str(job_id), "kind": kind, "state": state, "total": total, "done": done, "failed": failed,
            "started_at": started.isoformat(), "stopped_at": stopped.isoformat() if stopped else None,
            "finished_at": finished.isoformat() if finished else None}


def _uuid(job_id) -> uuid.UUID:
    try:
        return job_id if isinstance(job_id, uuid.UUID) else uuid.UUID(str(job_id))
    except ValueError:
        raise JobError(f"no job {job_id}", "not_found", 404) from None


def start(conn: psycopg.Connection, kind: str, *, params: dict, total: int | None, by: str | None,
          cursor: object = 0) -> dict:
    if kind not in STEPS:
        raise JobError(f"unknown kind of job {kind!r}", "invalid_request", 422)
    job_id = uuid7()
    try:
        with conn.transaction():
            conn.execute("INSERT INTO doc_job (id, kind, state, total, cursor, params, by, started_at) "
                         "VALUES (%s, %s, 'running', %s, %s, %s, %s, %s)",
                         (job_id, kind, total, Jsonb(cursor), Jsonb(params), by, _now()))
    except psycopg.errors.UniqueViolation:
        raise JobError(f"a job {kind} is running already", "job_running") from None
    return _row(conn, job_id)


def stop(conn: psycopg.Connection, job_id) -> dict:
    job_id = _uuid(job_id)
    # Let the Zotero reader leave its batch before freeing the kind for another reading.
    conn.execute("UPDATE doc_job SET stopped_at = %s WHERE id = %s AND kind = 'zotero' AND state = 'running'",
                 (_now(), job_id))
    at = _now()
    conn.execute("UPDATE doc_job SET state = 'stopped', stopped_at = %s, "
                 "finished_at = CASE WHEN kind = 'folder' THEN %s ELSE finished_at END "
                 "WHERE id = %s AND state = 'running' AND kind = ANY(%s)", (at, at, job_id, list(STEPS)))
    return _row(conn, job_id)


def resume(conn: psycopg.Connection, job_id, *, agent: str | None = None) -> dict:
    job_id = _uuid(job_id)
    try:
        with conn.transaction():
            # A different service on this base must not restart a fill for the original owner's runner.
            fill = conn.execute("SELECT by, params->>'by' FROM doc_job WHERE id = %s AND kind = 'fill' FOR UPDATE",
                                (job_id,)).fetchone()
            if fill and (not agent or fill != (agent, agent)):
                raise JobError("only the owner can continue this fill", "forbidden", 403)
            conn.execute("UPDATE doc_job SET state = 'running', stopped_at = NULL WHERE id = %s AND state = 'stopped' "
                         "AND (kind <> 'folder' OR finished_at IS NULL) AND kind = ANY(%s)",
                         (job_id, list(STEPS)))
    except psycopg.errors.UniqueViolation:
        raise JobError("a job of this kind is running already", "job_running") from None
    return _row(conn, job_id)


def view(conn: psycopg.Connection, limit: int = 5) -> list[dict]:
    """Идущие и остановленные работы, потом последние законченные. Счёт чтения Zotero — на его странице."""
    # a kind with its own place on the screen (OWN_PLACE) is never in the bar of «Документы»
    rows = conn.execute("SELECT id, kind, state, total, done, failed, started_at, stopped_at, finished_at, "
                        "CASE WHEN kind = 'folder' THEN params->>'folder' END, "
                        "CASE WHEN kind = 'folder' THEN (SELECT count(*) FROM doc_job_card c WHERE c.job_id = j.id) "
                        "END FROM doc_job j WHERE kind = ANY(%s) "
                        "AND NOT (kind = 'zotero_files' AND params ? 'reading') "
                        # a look up put away («Убрать», «Принять» on a set) leaves the bar (documents-pages-3)
                        "AND NOT (kind = 'lookup' AND coalesce(params->>'closed', '') = 'true') "
                        # one card is answered in its own window; a finished set waits before the other finished
                        # jobs, which would push it out of the bar with its answers (documents-lookup-1)
                        "AND NOT (kind = 'lookup' AND state IN ('done', 'failed') AND coalesce(total, 0) <= 1) "
                        "ORDER BY (finished_at IS NULL) DESC, (kind = 'lookup') DESC, started_at DESC "
                        "LIMIT %s", ([k for k in STEPS if k not in OWN_PLACE], limit)).fetchall()
    return [{**_view(r[:9]), **({"folder": r[9]} if r[9] else {}),
             **({"added": r[10]} if r[10] is not None else {})} for r in rows]


def last(conn: psycopg.Connection, kinds: list[str]) -> list[dict]:
    """The newest job of each of these kinds with result: what its steps wrote under that name in the cursor."""
    rows = conn.execute("SELECT DISTINCT ON (kind) id, kind, state, total, done, failed, started_at, stopped_at, "
                        "finished_at, cursor->'result' FROM doc_job WHERE kind = ANY(%s) "
                        "ORDER BY kind, started_at DESC, id DESC", (list(kinds),)).fetchall()
    return [{**_view(r[:9]), "result": r[9]} for r in rows]


def interrupted(conn: psycopg.Connection) -> int:
    if conn.execute("SELECT to_regclass('doc_job')").fetchone()[0] is None:
        return 0
    return conn.execute("UPDATE doc_job SET state = 'stopped', stopped_at = %s WHERE state = 'running'",
                        (_now(),)).rowcount


def tick(conn: psycopg.Connection, ctx, *, budget: float = 1.0) -> bool:
    """Шаги идущих работ (сначала старшая), пока не кончится budget секунд. True — шаг был. Исполнитель один на базу:
    две службы на одной базе иначе брали бы один файл дважды, и счёт рос бы выше числа файлов."""
    if not conn.execute("SELECT pg_try_advisory_lock(%s)", (JOBS_LOCK,)).fetchone()[0]:
        return False
    try:
        return _steps(conn, ctx, time.monotonic() + budget)
    finally:
        if not conn.closed:
            conn.execute("SELECT pg_advisory_unlock(%s)", (JOBS_LOCK,))


def fill_applied(conn, job_id, agent, source) -> bool:
    """Advance exactly the reserved input in the transaction that writes its answer, even after a stop."""
    return conn.execute(
        "UPDATE doc_job SET cursor = to_jsonb(done + failed + 1), done = done + 1 "
        "WHERE id = %s AND kind = 'fill' AND state IN ('running', 'stopped') AND done + failed < total "
        "AND by = %s AND params->>'by' = %s AND cursor->>'pid' = pg_backend_pid()::text "
        "AND cursor->'sending' = to_jsonb(done + failed) AND params->'inputs'->(done + failed) = %s",
        (job_id, agent, agent, Jsonb(source))).rowcount == 1


def _fill_step(conn, ctx, job_id, params, cursor):
    """Reserve one card before releasing the runner lock. Other runners can still work on unrelated jobs.
    Only a reservation still present after losing the connection has an unknown outcome."""
    by, counted, total = conn.execute(
        "SELECT by, done + failed, total FROM doc_job WHERE id = %s", (job_id,)).fetchone()
    if isinstance(cursor, dict) and "sending" in cursor:
        if cursor["sending"] != counted:  # the first runner committed its answer since the scheduler read the row
            return cursor, WAIT
        if conn.execute(
                "SELECT 1 FROM pg_stat_activity a JOIN doc_job j ON j.id = %s "
                "WHERE a.pid = (j.cursor->>'pid')::integer AND (a.backend_start IS NULL OR "
                "extract(epoch FROM a.backend_start) = (j.cursor->>'started')::numeric)", (job_id,)).fetchone():
            return cursor, WAIT
        return counted + 1, False
    if total is None or counted >= total:
        return counted, None
    inputs = params.get("inputs") if isinstance(params, dict) else None
    if not by or by != getattr(ctx, "agent", None) or not isinstance(inputs, list) or len(inputs) != total \
            or params.get("by") != by or type(cursor) is not int or cursor != counted:
        # This includes a stopped A19 job with card IDs but no confirmed inputs.
        return total, (0, total - counted)
    claimed = conn.execute(
        "UPDATE doc_job j SET cursor = jsonb_build_object('sending', j.cursor, 'pid', a.pid, "
        "'started', extract(epoch FROM a.backend_start)::text) FROM pg_stat_activity a "
        "WHERE j.id = %s AND j.state = 'running' AND a.pid = pg_backend_pid() AND a.backend_start IS NOT NULL",
        (job_id,)).rowcount
    if not claimed:
        return cursor, WAIT
    conn.execute("SELECT pg_advisory_unlock(%s)", (JOBS_LOCK,))
    try:
        return STEPS["fill"](conn, ctx, {**params, "job": job_id}, cursor)
    finally:
        if not conn.closed:
            conn.execute("SELECT pg_advisory_lock(%s)", (JOBS_LOCK,))


def _steps(conn: psycopg.Connection, ctx, deadline: float) -> bool:
    worked = False
    waiting: list = []                  # работы, чей шаг ждёт свой процесс: в этот раз их больше не зовут
    stepped: list = []                  # in turn: a job waits for its next step until every running one had one
    while time.monotonic() < deadline:
        # only kinds with a step: a work that runs in its own thread (zotero) is not this runner's to end. A list goes
        # first: its step only starts or reads its own process (WAIT or the end), so it never holds the others back
        row = conn.execute("SELECT id, kind, cursor, params FROM doc_job WHERE state = 'running' AND kind = ANY(%s) "
                           "AND NOT (id = ANY(%s::uuid[])) ORDER BY (kind = 'list') DESC, started_at LIMIT 1",
                           (list(STEPS), waiting + stepped)).fetchone()
        if row is None:
            if not stepped:
                return worked
            stepped = []
            continue
        job_id, kind, cursor, params = row
        stepped.append(job_id)
        if kind == "folder":
            # «Остановить» ждёт конца одного файла. Счёт, карточка для отмены и курсор видны одновременно.
            with conn.transaction():
                if conn.execute("SELECT id FROM doc_job WHERE id = %s AND state = 'running' FOR UPDATE",
                                (job_id,)).fetchone():
                    cursor, ok = _folder_step(conn, ctx, {**params, "job": job_id}, cursor)
                    if ok is None:
                        conn.execute("UPDATE doc_job SET state = 'done', finished_at = %s WHERE id = %s",
                                     (_now(), job_id))
                    else:
                        conn.execute("UPDATE doc_job SET cursor = %s, done = done + %s, failed = failed + %s "
                                     "WHERE id = %s", (Jsonb(cursor), int(ok), int(not ok), job_id))
                    worked = True
            continue
        step = STEPS[kind]
        fell = cursor.pop("fell", 0) if isinstance(cursor, dict) else 0
        try:
            if kind == "fill":
                cursor, ok = _fill_step(conn, ctx, job_id, params, cursor)
            else:
                cursor, ok = step(conn, ctx, params or {}, cursor)
        except Exception as exc:        # noqa: BLE001 — сбой одного шага не останавливает очередь
            if kind == "fill" and isinstance(cursor, dict) and "sending" in cursor:
                # This runner only observed a reservation. The sender may already have committed a new cursor.
                log.warning("cannot check fill reservation for job %s, will retry: %s", job_id, type(exc).__name__)
                ok = WAIT
            elif isinstance(cursor, dict):      # такой курсор сам не идёт дальше: шаг спрашивают ещё раз, но не вечно
                if fell + 1 >= FALLS:
                    log.warning("the job %s fell %s times in a row and is ended", kind, FALLS, exc_info=True)
                    conn.execute("UPDATE doc_job SET state = 'failed', finished_at = %s WHERE id = %s",
                                 (_now(), job_id))
                    worked = True
                    continue
                cursor, ok = {**cursor, "fell": fell + 1}, (0, 0)
            else:
                cursor, ok = (cursor if isinstance(cursor, int) else 0) + 1, False
        if kind == "fill" and conn.closed:
            return True  # another session will find either the committed advance or the abandoned reservation
        try:
            if ok == WAIT:
                if kind != "fill":  # the sending runner owns the cursor
                    conn.execute("UPDATE doc_job SET cursor = %s WHERE id = %s", (Jsonb(cursor), job_id))
                waiting.append(job_id)
                continue
            worked = True
            if ok is None:
                conn.execute("UPDATE doc_job SET state = 'done', finished_at = %s WHERE id = %s AND state = 'running'",
                             (_now(), job_id))
                continue
            if kind == "fill" and isinstance(ok, bool):
                # Success has already advanced the cursor atomically with the answer. Even a late failure or
                # stale observation of a lost session must not overwrite that commit or the next reservation.
                if not ok:
                    conn.execute("UPDATE doc_job SET cursor = %s, failed = failed + 1 "
                                 "WHERE id = %s AND done + failed = %s", (Jsonb(cursor), job_id, cursor - 1))
                continue
            done, failed = ok if isinstance(ok, tuple) else (int(bool(ok)), int(not ok))
            conn.execute("UPDATE doc_job SET cursor = %s, done = done + %s, failed = failed + %s WHERE id = %s",
                         (Jsonb(cursor), done, failed, job_id))
        except psycopg.Error:
            # a cursor the base refuses (jsonb takes no NUL) must not keep the job running: the same step would be
            # asked again for ever and hold every later job
            worked = True
            conn.execute("UPDATE doc_job SET state = 'failed', finished_at = %s WHERE id = %s", (_now(), job_id))
    return worked


# --- папка (lit-7): одна папка с подпапками, по одному файлу за шаг ---

FOLDER_MAX = 100_000            # файлов в одной папке; больше — отказ, а не работа на сутки без счёта


def folder_files(root: Path, *, forbidden: tuple = ()) -> list[str]:
    """Документы папки root с подпапками (places.document_type), по порядку имён; папки на точку и папки amemo
    пропускаются. Больше FOLDER_MAX — JobError folder_too_large."""
    found: list[str] = []
    skip = [Path(f).resolve() for f in forbidden if f is not None]
    for here, dirs, files in os.walk(root, followlinks=False):
        at = Path(here)
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and not any(
            (at / d).resolve().is_relative_to(s) for s in skip))
        for name in sorted(files):
            if name.startswith("."):
                continue
            file = at / name
            if file.is_file() and not file.is_symlink() and places.document_type(file):
                found.append(str(file))
                if len(found) > FOLDER_MAX:
                    raise JobError(f"{root}: more than {FOLDER_MAX} documents", "folder_too_large", 422)
    return found


def _folder_step(conn, ctx, params: dict, cursor: int) -> tuple[int, bool | None]:
    from . import cards_fill, held
    from .catalyst.dispatch import Refused

    files = params.get("files") or []
    if cursor >= len(files):
        return cursor, None
    file = Path(files[cursor])
    made: list = []
    try:
        with conn.transaction():
            places.allowed(str(file), forbidden=getattr(ctx, "forbidden", ()))
            got = objects.add_file(conn, ctx.store, file, agent=params["agent"], only=objects.COVER_PAGES)
            held.settle(conn, file, got.version.digest, file.name)
            new = got.version.created and got.version.n == 1
            try:
                cards_fill.from_file(conn, ctx.store, got.version.object_id, got.version.n, agent=params["agent"],
                                     file=file, created=made if new else None)
            except Refused:
                pass  # the file stays added; «Создать» makes its card later
            for card, revision in made:
                conn.execute("INSERT INTO doc_job_card (job_id, card, revision) VALUES (%s, %s, %s)",
                             (params["job"], card, revision))
    except psycopg.OperationalError:
        raise
    except (places.PathRefused, objects.ObjectError, OSError):
        return cursor + 1, False
    except Exception:  # noqa: BLE001 — один испорченный файл не мешает остальным
        log.warning("could not add file %s of folder job %s", cursor, params["job"], exc_info=True)
        return cursor + 1, False
    return cursor + 1, True


register("folder", _folder_step)


def undo(conn, store, job_id, *, agent: str) -> dict:
    """Отменить только сделанное этой работой. Для папки номера версий хранятся отдельно."""
    from . import copies, document_list, held, records, visibility

    job_id = _uuid(job_id)
    with conn.transaction(), visibility.using([r[0] for r in conn.execute("SELECT id FROM crystal")]):
        row = conn.execute(
            "SELECT kind, cursor->'undo' FROM doc_job WHERE id = %s AND by = %s "
            "AND (state = 'done' OR (kind = 'folder' AND state = 'stopped')) "
            "AND finished_at >= now() - interval '10 minutes' FOR UPDATE", (job_id, agent)).fetchone()
        if not row or row[0] not in ("folder", "care_cards", "care_keep", "care_find"):
            raise JobError("no changes to undo", "not_found", 404)
        kind, made = row
        if kind == "folder":
            made = conn.execute("SELECT card::text, revision FROM doc_job_card WHERE job_id = %s", (job_id,)).fetchall()
        if not made:
            raise JobError("no changes to undo", "not_found", 404)
        if kind == "care_find":
            at = objects._lock(conn)
            for place, seen, name in made:
                current = conn.execute(
                    "SELECT p.host, p.value, v.digest FROM object_place p JOIN object_version v "
                    "ON v.object_id = p.object_id AND v.n = p.n WHERE p.id = %s AND p.seen_at = %s "
                    "AND p.gone_at IS NULL AND p.added_by = %s FOR UPDATE OF p", (place, seen, agent)).fetchone()
                if not current:
                    raise JobError("the place changed", "other_file")
                if name is not None:
                    # Прежде чем убрать место, снова придержим байты, сверив их с отпечатком.
                    path = places.path_of(current[0], current[1])
                    if not path or not held.hold_copy(conn, Path(path), current[2], name):
                        raise JobError("cannot hold the file", "other_file")
                conn.execute("UPDATE object_place SET gone_at = %s WHERE id = %s", (at, place))
        elif kind == "care_keep":
            objects._lock(conn)
            for object_id, n, kept_at in made:
                current = conn.execute(
                    "SELECT 1 FROM object_copy c JOIN object_version v USING (digest) "
                    "WHERE v.object_id = %s AND v.n = %s AND c.kept_at = %s AND c.kept_by = %s",
                    (object_id, n, kept_at, agent)).fetchone()
                if not current:
                    raise JobError("another copy", "no_copy")
                try:
                    copies._plan(conn, store, copies._version(conn, _uuid(object_id), n)[0])
                except copies.CopyError as e:
                    raise JobError(str(e), e.code, e.status) from None
            for object_id, n, _ in made:
                try:
                    copies.forget(conn, store, object_id, n, by=agent)
                except copies.CopyError as e:
                    raise JobError(str(e), e.code, e.status) from None
        else:
            ids = []
            for card, revision in sorted(made):
                key = _uuid(card)
                records._lock(conn, "atom", key)
                current = conn.execute(
                    "SELECT 1 FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.id = %s AND r.id = %s "
                    "AND a.status <> 'verified' AND a.status <> ALL(%s)", (key, revision, document_list.RETIRED))
                if not current.fetchone():
                    raise JobError("card changed", "changed_since")
                ids.append(card)
            if kind == "folder":
                try:
                    document_list.remove(conn, ids, agent=agent)
                except document_list.Cited as exc:
                    raise JobError(str(exc), "document_cited") from None
            else:
                # Карточки не было. Файл остаётся на месте и в поиске.
                for card in ids:
                    key = _uuid(card)
                    at = max(_now(), records._lock(conn, "atom", key))
                    records.set_status_locked(conn, "atom", key, "deprecated", agent=agent,
                                              reason="undo card creation", at=at)
        if kind == "folder":
            conn.execute("DELETE FROM doc_job_card WHERE job_id = %s", (job_id,))
        else:
            conn.execute("UPDATE doc_job SET cursor = cursor - 'undo' WHERE id = %s", (job_id,))
    return _row(conn, job_id)
