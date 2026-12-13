"""Фоновые переносы службы: POST /migrations запускает перенос в потоке и сразу отвечает, GET /migrations/{id}
показывает ход и итоговый отчёт (спецификация: «Импорт идёт в фоне: интерфейс показывает, сколько сделано, и не
блокируется»).

Запуск — папка <state>/migrations/<id> с meta.json: владелец (как у подборок — session.owner), состояние (running,
done, failed, interrupted), кристалл, ход {phase, done, total}, итоговый отчёт или ошибка, время начала и конца.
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
        self.state, self.connect, self.store, self.docs = Path(state), connect, store, docs
        self.cancel = threading.Event()
        self.threads: dict[str, threading.Thread] = {}
        self.lock = threading.Lock()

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

    def start(self, source: Source, *, crystal: dict, agent: str, owner: str) -> dict:
        """Запустить перенос source в кристалл crystal ({id, name}) в потоке; ответ — вид запуска (view)."""
        run_id = str(uuid7())
        self._folder(run_id).mkdir(parents=True)
        meta = {"id": run_id, "owner": owner, "source": source.kind, "state": "running", "crystal": crystal,
                "progress": {"phase": "files", "done": 0,
                             "total": len(source.attachments) + len(source.notes)},
                "started_at": time.time()}
        self._save(run_id, meta)
        thread = threading.Thread(target=self._run, args=(run_id, meta, source, agent),
                                  name=f"amemo-migration-{run_id}", daemon=True)
        with self.lock:
            self.threads[run_id] = thread
        thread.start()
        return view(meta, alive=True)

    def _run(self, run_id: str, meta: dict, source: Source, agent: str) -> None:
        def progress(state: dict) -> None:
            meta["progress"] = state
            self._save(run_id, meta)
        try:
            with self.connect() as conn:
                meta["report"] = writer.write(conn, self.store, self.docs, source, crystal=meta["crystal"]["id"],
                                              agent=agent, progress=progress, cancel=self.cancel)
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

    def get(self, run_id, *, owner: str) -> dict | None:
        """Вид своего запуска; нет, чужой, не UUID — None."""
        try:
            run_id = str(uuid.UUID(str(run_id)))
        except ValueError:
            return None
        meta = self._read(run_id)
        if meta is None or not isinstance(meta.get("owner"), str) \
                or not hmac.compare_digest(meta["owner"].encode(), owner.encode()):
            return None
        with self.lock:
            alive = run_id in self.threads
        return view(meta, alive=alive)

    def close(self, timeout: float | None = 60) -> None:
        self.cancel.set()
        with self.lock:
            threads = list(self.threads.values())
        for thread in threads:
            thread.join(timeout)


def _iso(value) -> str | None:
    if not isinstance(value, (int, float)):
        return None
    return datetime.fromtimestamp(value, timezone.utc).isoformat()


def view(meta: dict, *, alive: bool) -> dict:
    """Запуск в форме контракта (Migration): без владельца; running без живого потока — interrupted."""
    state = meta.get("state")
    out = {"id": meta["id"], "source": meta.get("source", "obsidian"), "crystal": meta["crystal"],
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
