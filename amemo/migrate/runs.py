"""Фоновые переносы службы: POST /migrations запускает перенос в потоке и сразу отвечает, GET /migrations/{id}
показывает ход и итоговый отчёт (спецификация: «Импорт идёт в фоне: интерфейс показывает, сколько сделано, и не
блокируется»).

Запуск — папка <state>/migrations/<id> с meta.json: владелец (как у подборок — session.owner), состояние (running,
done, failed, interrupted), кристалл, ход {phase, done, total, brought}, отчёт или ошибка, время начала и конца.
meta.json переписывается целиком через временный файл: чтение не застанет его наполовину. Поток берёт соединение
из пула службы (connect) на весь перенос. Остановка службы (close) просит переносы остановиться между шагами и ждёт
их: такой перенос — interrupted. Запуск, который в этом процессе не идёт, а в meta.json остался running (служба
упала), тоже показывается как interrupted. Прерванный перенос продолжается новым запуском в тот же кристалл:
записанное пропускается (writer.write)."""
from __future__ import annotations

import hmac
import json
import logging
import threading
import time
import uuid
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

from ..ids import uuid7
from . import Source, writer

MIGRATIONS = "migrations"
META = "meta.json"
log = logging.getLogger("amemo.service")


class Runs:
    def __init__(self, state: Path, *, connect: Callable, store, docs):
        # docs — папка документов или функция, которая отдаёт её сейчас (служба меняет папку без перезапуска)
        self.state, self.connect, self.store, self._docs = Path(state), connect, store, docs
        self.cancel = threading.Event()
        self.threads: dict[str, threading.Thread] = {}
        self.stops: dict[str, threading.Event] = {}
        self.lock = threading.Lock()

    @property
    def docs(self):
        return self._docs() if callable(self._docs) else self._docs

    def _folder(self, run_id: str) -> Path:
        return self.state / MIGRATIONS / run_id

    def _save(self, run_id: str, meta: dict) -> None:
        folder = self._folder(run_id)
        part = folder / f".{META}.{uuid.uuid4().hex}.part"
        part.write_text(json.dumps(meta, ensure_ascii=False, default=str), encoding="utf-8")
        part.replace(folder / META)

    def _read(self, run_id: str) -> dict | None:
        try:
            meta = json.loads((self._folder(run_id) / META).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return meta if isinstance(meta, dict) else None

    def start(self, source: Source, *, crystal: dict, agent: str, owner: str, existing: bool = False,
              overwrite: bool = False, replace_other: bool = False, previous: int | None = 0) -> dict:
        """Запустить перенос source в кристалл crystal ({id, name}) в потоке; ответ — вид запуска (view). existing —
        кристалл был до запуска (повторный перенос), overwrite — writer.write(overwrite). previous — сколько
        заметок перенеслось до остановки, None — пока неизвестно."""
        run_id = str(uuid7())
        self._folder(run_id).mkdir(parents=True)
        progress = {"phase": "files", "done": 0, "total": len(source.attachments) + len(source.notes)}
        if previous is not None:
            progress["brought"] = previous
        meta = {"id": run_id, "owner": owner, "source": source.kind, "state": "running", "crystal": crystal,
                "existing": existing, "overwrite": overwrite, "replace_other": replace_other,
                "progress": progress, "started_at": time.time()}
        self._save(run_id, meta)
        stop = threading.Event()
        thread = threading.Thread(target=self._run, args=(run_id, meta, source, agent, _Either(self.cancel, stop)),
                                  name=f"amemo-migration-{run_id}", daemon=True)
        with self.lock:
            self.threads[run_id] = thread
            self.stops[run_id] = stop
        thread.start()
        return view(meta, alive=True)

    def _run(self, run_id: str, meta: dict, source: Source, agent: str, cancel) -> None:
        def progress(state: dict) -> None:
            # Пока идут вложения, сохраняем известное число заметок до остановки.
            meta["progress"] = {**meta["progress"], **state}
            self._save(run_id, meta)
        # В новом кристалле совпадения покажут и записи незаконченной пачки. В старом совпадения были и до переноса.
        previous = meta["progress"].get("brought") if meta["existing"] else None
        try:
            with self.connect() as conn:
                meta["report"] = writer.write(conn, self.store, self.docs, source, crystal=meta["crystal"]["id"],
                                              agent=agent, progress=progress, cancel=cancel,
                                              previous=previous,
                                              overwrite=bool(meta.get("overwrite")),
                                              replace_other=bool(meta.get("replace_other")))
            meta["state"] = "done"
        except writer.Interrupted as e:
            meta["state"], meta["error"] = "interrupted", str(e)
        except Exception as e:                    # отчёт запуска — вместо ответа запроса, которого уже нет
            log.exception("migration %s failed", run_id)
            meta["state"], meta["error"] = "failed", f"{type(e).__name__}: {e}"
        finally:
            meta["finished_at"] = time.time()
            self._save(run_id, meta)
            with self.lock:
                self.threads.pop(run_id, None)
                self.stops.pop(run_id, None)

    def get(self, run_id, *, owner: str) -> dict | None:
        """Вид своего запуска; нет, чужой, не UUID — None."""
        try:
            run_id = str(uuid.UUID(str(run_id)))
        except ValueError:
            return None
        # alive before the file: a thread saves its last state and only then leaves self.threads, so a run read as
        # running after its thread was seen alive is still running; read the other way round, a run that ended
        # between the two looked running without a thread, that is interrupted
        with self.lock:
            alive = run_id in self.threads
        meta = self._read(run_id)
        if meta is None or not isinstance(meta.get("owner"), str) \
                or not hmac.compare_digest(meta["owner"].encode(), owner.encode()):
            return None
        return view(meta, alive=alive)

    def stop(self, run_id, *, owner: str) -> dict | None:
        """Ask an own running migration to stop between steps (it ends as interrupted); its view, or None."""
        found = self.get(run_id, owner=owner)
        if found is None:
            return None
        with self.lock:
            stop = self.stops.get(found["id"])
        if stop is not None:
            stop.set()
        return found

    def busy(self) -> bool:
        """A migration runs in this process now (the autobackup waits for it)."""
        with self.lock:
            return bool(self.threads)

    def close(self, timeout: float | None = 60) -> None:
        self.cancel.set()
        with self.lock:
            threads = list(self.threads.values())
        for thread in threads:
            thread.join(timeout)


class _Either:
    """Stop when the service stops or the person stops this run (writer.write checks is_set between steps)."""

    def __init__(self, *events: threading.Event):
        self.events = events

    def is_set(self) -> bool:
        return any(e.is_set() for e in self.events)


def _iso(value) -> str | None:
    if not isinstance(value, (int, float)):
        return None
    return datetime.fromtimestamp(value, timezone.utc).isoformat()


def view(meta: dict, *, alive: bool) -> dict:
    """Запуск в форме контракта (Migration): без владельца; running без живого потока — interrupted."""
    state = meta.get("state")
    out = {"id": meta["id"], "source": meta.get("source", "obsidian"), "crystal": meta["crystal"],
           "existing": bool(meta.get("existing")), "overwrite": bool(meta.get("overwrite")),
           "replace_other": bool(meta.get("replace_other")),
           "progress": meta.get("progress") or {"phase": "files", "done": 0, "total": 0},
           "started_at": _iso(meta.get("started_at"))}
    if state == "running" and not alive:
        state = "interrupted"
        out["error"] = "the service stopped during the migration — run it again into the same crystal to continue"
    out["state"] = state
    if meta.get("finished_at") is not None:
        out["finished_at"] = _iso(meta["finished_at"])
    if meta.get("report") is not None:
        out["report"] = meta["report"]
    if meta.get("error") and "error" not in out:
        out["error"] = meta["error"]
    return out
