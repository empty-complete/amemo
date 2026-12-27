"""Первый шаг «Ваша Pass Card» (a20): пора ли его показать на этом компьютере.

Шаг обязателен, но человека не запирает: ключ есть — шаг пройден; ключа нет — `due`; ключ здесь не сделать (подпись не
работает, служба открыта в сеть без входа) — `cannot`: имя сохранено, одна строка на экране, и человек идёт дальше.
Дальше без ключа — пометка в папке состояния (skip); с ней шаг сам не открывается, пока ключ не станет возможен.

Ключ человека здесь был, а файла нет (`missing`) — шаг не показывается: ключ вводят в Профиле. Кроме первого запуска из
бэкапа (amemo/cli/first_restore.py, mark_restored): ключа копия не несёт, и шаг приходит, как у всех. «Готово» делает
новый ключ, прежний id остаётся в «Раньше» (people.key_after_restore); «Уже есть» возвращает прежний."""
from __future__ import annotations

import contextlib
import json
from datetime import datetime
from pathlib import Path

from . import __version__

STEP = 1                                         # версия шага: новая — шаг показывается ещё раз
FILE = "pass-card.json"
NO_KEY = "no_work"                               # состояние ключа (keyfile.settle): подпись здесь не работает


def now(state: Path | str, key: str) -> str:
    """due | cannot | passed по состоянию ключа (keyfile.settle) и пометке."""
    if key == "missing":
        return "due" if restored(state) else "passed"
    if key in ("none", NO_KEY):
        return "passed" if _marked(state, key) else "cannot" if key == NO_KEY else "due"
    if restored(state):                          # ключ есть. Пропадёт его файл потом — это уже не первый шаг
        with contextlib.suppress(OSError):
            (Path(state) / FILE).unlink()
    return "passed"


def restored(state: Path | str) -> bool:
    """Кристалл пришёл сюда из бэкапа, и первый шаг ещё не пройден."""
    return _read(state).get("restored") is True


def mark_restored(state: Path | str) -> None:
    _write(state, {"restored": True})


def _marked(state: Path | str, key: str) -> bool:
    """Пометка держится, пока ключ не сделать. Сделать можно, а человек прошёл дальше из-за сбоя — до обновления
    amemo: новая версия спрашивает один раз ещё. Пометка без `key` (тесты и съёмка экранов) держится всегда."""
    data = _read(state)
    if not isinstance(data.get("card"), int) or data["card"] < STEP:
        return False
    return key == NO_KEY or "key" not in data or (data["key"], data.get("amemo")) == (key, __version__)


def skip(state: Path | str, key: str) -> None:
    """Человек идёт дальше без ключа: сделать его здесь не вышло. Ключ уже есть — помечать нечего."""
    if now(state, key) != "passed":
        _write(state, {"card": STEP, "amemo": __version__, "key": key,
                       "at": datetime.now().astimezone().isoformat(timespec="seconds")})


def _read(state: Path | str) -> dict:
    try:
        data = json.loads((Path(state) / FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write(state: Path | str, body: dict) -> None:
    from .agents import install

    install.write_atomic(Path(state) / FILE, json.dumps(body, ensure_ascii=False) + "\n", 0o600)
