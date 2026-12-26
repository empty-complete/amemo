"""Длинный список — в отдельном процессе со «Стоп» (литература, 8.4 и 8.7; П8.28).

Список на тысячи карточек печатается секунды, а чужой стиль может печатать и дольше. Служба не ждёт его сама: она
заводит работу doc_job вида list (amemo/reference_list.py), а печатает отдельный процесс.

  start(folder, job, payload) — процесс печатает payload (карточки, стиль, порядок, язык, «Латиницей») в файл
    <job>.json папки folder; сколько строк готово, он пишет в <job>.progress.
  beat(folder, job) — шаг работы отмечает, что работа ещё идёт. Отметки нет дольше ALIVE секунд (нажали «Стоп»,
    служба остановлена) — процесс выходит сам: «Стоп» не ждёт конца печати.
  poll(folder, job) — ("running", готово), ("done", список) или ("failed", код отказа); процесса нет и ответа
    нет — ("gone", 0): работу печатают заново (после «Продолжить»).
  result(folder, job) — готовый список или None; forget(folder, job) — убрать файлы работы.

Процесс без сети и без базы: всё, что нужно, приходит в payload (П2.3).
"""
from __future__ import annotations

import json
import multiprocessing
import os
import threading
import time
from pathlib import Path

ALIVE = 15.0                    # секунд без отметки шага — процесс выходит
_PROCESSES: dict[str, multiprocessing.process.BaseProcess] = {}


def _files(folder: Path, job: str) -> tuple[Path, Path, Path]:
    return folder / f"{job}.json", folder / f"{job}.progress", folder / f"{job}.alive"


def _write(path: Path, text: str) -> None:
    part = path.with_suffix(path.suffix + ".part")
    part.write_text(text, encoding="utf-8")
    os.replace(part, path)


def beat(folder: Path, job: str) -> None:
    _write(_files(Path(folder), job)[2], str(time.time()))


def _watch(alive: Path, seconds: float) -> None:
    """Нить процесса: нет свежей отметки шага — выход без ответа."""
    while True:
        time.sleep(min(1.0, seconds / 3))
        try:
            fresh = time.time() - alive.stat().st_mtime < seconds
        except OSError:
            fresh = False
        if not fresh:
            os._exit(0)


def _run(folder: str, job: str, payload: dict) -> None:
    from . import styles
    out, progress, alive = _files(Path(folder), job)
    threading.Thread(target=_watch, args=(alive, float(payload.get("alive") or ALIVE)), daemon=True).start()
    try:
        made = styles.render(payload["cards"], payload["style"], order=payload["order"], lang=payload["language"],
                             latin=payload.get("latin", False), added=payload.get("added"),
                             progress=lambda n: _write(progress, str(n)))
        _write(out, json.dumps({"ok": made}, ensure_ascii=False))
    except Exception as e:      # noqa: BLE001 — чужой стиль падает как угодно: ответ «Стиль не подошёл.»
        _write(out, json.dumps({"failed": getattr(e, "code", "style_broken")}))


def start(folder: Path, job: str, payload: dict) -> None:
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    forget(folder, job)
    beat(folder, job)
    process = multiprocessing.get_context("spawn").Process(target=_run, args=(str(folder), job, payload),
                                                           daemon=True, name=f"amemo-list-{job[:8]}")
    process.start()
    _PROCESSES[job] = process


def poll(folder: Path, job: str) -> tuple[str, object]:
    out, progress, _ = _files(Path(folder), job)
    if out.exists():
        _reap(job)
        answer = json.loads(out.read_text(encoding="utf-8"))
        return ("done", answer["ok"]) if "ok" in answer else ("failed", answer["failed"])
    process = _PROCESSES.get(job)
    if process is None or not process.is_alive():
        _reap(job)
        return "gone", 0
    try:
        return "running", int(progress.read_text(encoding="utf-8") or 0)
    except (OSError, ValueError):
        return "running", 0


def result(folder: Path, job: str) -> dict | None:
    out = _files(Path(folder), job)[0]
    try:
        answer = json.loads(out.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return answer.get("ok")


def _reap(job: str) -> None:
    process = _PROCESSES.pop(job, None)
    if process is not None:
        process.join(timeout=0)


def forget(folder: Path, job: str) -> None:
    for path in _files(Path(folder), job):
        path.unlink(missing_ok=True)


def _run_now(payload: dict, answer) -> None:
    from . import styles
    try:
        made = styles.render(payload["cards"], payload["style"], order=payload["order"], lang=payload["language"],
                             latin=payload.get("latin", False), added=payload.get("added"))
        answer.send({"ok": made})
    except Exception as e:      # noqa: BLE001 — чужой стиль падает как угодно
        answer.send({"failed": getattr(e, "code", "style_broken"), "why": f"{type(e).__name__}: {e}"})


def run_now(payload: dict, *, timeout: float) -> dict:
    """Печать в отдельном процессе с ожиданием не дольше timeout секунд: пробный список нового стиля и список по
    добавленному стилю без работы (инструмент). Не успел, упал или ответил отказом — StyleBroken; процесс убит."""
    from .csl import StyleBroken
    context = multiprocessing.get_context("spawn")
    mine, theirs = context.Pipe(duplex=False)
    process = context.Process(target=_run_now, args=(payload, theirs), daemon=True, name="amemo-style-trial")
    process.start()
    theirs.close()
    try:
        if not mine.poll(timeout):
            raise StyleBroken(f"the style did not print in {timeout:g} seconds")
        answer = mine.recv()
    except EOFError:
        raise StyleBroken("the print process ended without an answer") from None
    finally:
        if process.is_alive():
            process.kill()
        process.join(timeout=5)
        mine.close()
    if "ok" not in answer:
        raise StyleBroken(answer.get("why") or answer.get("failed") or "style_broken")
    return answer["ok"]
