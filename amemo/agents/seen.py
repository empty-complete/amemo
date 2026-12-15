"""Журнал обращений программ к amemo для экрана «Подключения» (спецификация 2026-12-15, часть 1): когда агент
(model:ИМЯ) последний раз обращался к amemo и какой версией обвязки плагина (X-Amemo-Plugin).

Пишут оба входа: /mcp службы (amemo/service/mcp.py, HttpMcp) и `amemo mcp` (stdio, StdioRuntime.caller) — программы,
подключённые командой, к службе не ходят. Файл — STATE/connections-seen.json: {агент: {"at": ISO-время UTC,
"plugin": число | null}}. Запись не чаще раза в EVERY секунд на агента в одном процессе, под замком файла, атомарно;
любая ошибка записи молчит: журнал — справка, а не условие работы. Текста запросов, токенов и адресов в нём нет.
"""
from __future__ import annotations

import json
import os
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from ..portable import file_lock

FILENAME = "connections-seen.json"
PLUGIN_HEADER = "x-amemo-plugin"
PROBE_HEADER = "x-amemo-probe"        # проверка «Подключений» по адресу: не обращение программы
PROBE_ENV = "AMEMO_PROBE"             # то же для команды (amemo mcp)
EVERY = 60.0                        # с между записями одного агента в одном процессе
KEPT = 64                           # агентов в файле; старые вытесняются

_last: dict[str, float] = {}
_lock = threading.Lock()


def path(state: Path) -> Path:
    return Path(state) / FILENAME


def read(state: Path) -> dict[str, dict]:
    """Агент → {"at", "plugin"}; нет файла или он испорчен — пусто."""
    try:
        data = json.loads(path(state).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in data.items() if isinstance(k, str) and isinstance(v, dict)} if isinstance(data, dict) \
        else {}


def plugin_api(header: str | None) -> int | None:
    """Значение X-Amemo-Plugin: целое число 1…999, иначе None."""
    if header is None or not header.strip().isdigit():
        return None
    value = int(header.strip())
    return value if 0 < value < 1000 else None


def key(agent: str, client: str | None = None) -> str:
    """Ключ журнала: агент и имя клиента MCP («model:cowork@claude-code»): один плагин в Claude Code и в приложении
    Claude даёт разные строки."""
    return f"{agent}@{client}" if client else agent


def record(state: Path | None, agent: str, plugin: int | None = None, *, client: str | None = None,
           now: float | None = None, clock=time.monotonic) -> bool:
    """Отметить обращение агента; True — записано, False — пропущено (рано, нет папки или ошибка)."""
    if state is None or not agent.startswith("model:"):
        return False
    client = client.strip()[:64] if isinstance(client, str) and client.strip() else None
    agent = key(agent, client)
    key_ = f"{agent}|{plugin}"
    tick = clock()
    with _lock:
        if key_ in _last and tick - _last[key_] < EVERY:
            return False
        _last[key_] = tick
    try:
        folder = Path(state)
        folder.mkdir(parents=True, exist_ok=True)
        with file_lock(folder / (FILENAME + ".lock")):
            data = read(folder)
            at = datetime.fromtimestamp(now if now is not None else time.time(), timezone.utc)
            data.pop(agent, None)
            data[agent] = {"at": at.isoformat(timespec="seconds"), "plugin": plugin}
            while len(data) > KEPT:
                data.pop(next(iter(data)))
            fd, tmp = tempfile.mkstemp(dir=folder, prefix=".seen.", suffix=".tmp")
            with os.fdopen(fd, "w", encoding="utf-8") as out:
                json.dump(data, out, ensure_ascii=False, indent=1)
            os.replace(tmp, path(folder))
        return True
    except OSError:
        return False


def forget() -> None:
    """Для тестов: забыть, кого этот процесс уже отметил."""
    with _lock:
        _last.clear()
