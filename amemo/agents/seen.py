"""Журнал обращений программ к amemo для экрана «Подключения» (спецификация 2026-12-15, часть 1): когда агент
(model:ИМЯ) последний раз обращался к amemo и какой версией обвязки плагина (X-Amemo-Plugin).

Пишут оба входа: /mcp службы (amemo/service/mcp.py, HttpMcp) и `amemo mcp` (stdio, StdioRuntime.caller) — программы,
подключённые командой, к службе не ходят. Файл — STATE/connections-seen.json: {ключ: {"at": ISO-время UTC,
"plugin": число | null}}; ключ — агент, имя клиента MCP и место (key, parts). Запись не чаще раза в EVERY секунд на
ключ в одном процессе, под замком файла, атомарно; любая ошибка записи молчит: журнал — справка, а не условие работы.
Текста запросов, токенов и адресов в нём нет.

Место — где работает программа: «wsl:ИМЯ» — дистрибутив WSL этого компьютера (заголовок X-Amemo-Place или
`amemo mcp --place`), без него — тот же компьютер, что и служба. Записи до a20 места не несут и читаются как прежде.
"""
from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable
from urllib.parse import quote, unquote

from ..portable import file_lock

FILENAME = "connections-seen.json"
PLUGIN_HEADER = "x-amemo-plugin"
PROBE_HEADER = "x-amemo-probe"        # проверка «Подключений» по адресу: не обращение программы
PROBE_ENV = "AMEMO_PROBE"             # то же для команды (amemo mcp)
PLACE_HEADER = "x-amemo-place"        # где работает программа: wsl:ИМЯ
WSL = "wsl:"
SOMEWHERE = WSL + "*"                 # в WSL, но в каком дистрибутиве — неизвестно: ни одной строки не зажигает
EVERY = 60.0                        # с между записями одного агента в одном процессе
KEPT = 64                           # агентов в файле; старые вытесняются

# имя дистрибутива — как в реестре: без управляющих знаков и того, чего не бывает в именах папок Windows; «${…}» и «*»
# (переменной WSL_DISTRO_NAME у программы нет) именем не считаются
_DISTRO = re.compile(r"[^\x00-\x1f\x7f\\/:*?\"<>|$@{}]{1,64}")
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


def distro(name) -> bool:
    """Годится ли name как имя дистрибутива WSL."""
    return isinstance(name, str) and _DISTRO.fullmatch(name) is not None and name == name.strip()


def place(value: str | None) -> str | None:
    """Место из X-Amemo-Place или --place: «wsl:ИМЯ»; None — этот компьютер, и всё непонятное тоже. Служба, которая
    сама работает в этом дистрибутиве, видит его программы как свои."""
    name = unquote(value.strip()) if isinstance(value, str) else ""
    if not name.startswith(WSL) or not distro(name[len(WSL):]):
        return None
    from .. import places

    if places.this_side() == "wsl" and places.this_distro() in (None, name[len(WSL):]):
        return None
    return name


def place_header(value: str) -> str:
    """Место для заголовка: в нём только ASCII, прочее — в процентах (place читает обратно)."""
    return quote(value, safe=":._- ")


def key(agent: str, client: str | None = None, place: str | None = None) -> str:
    """Ключ журнала: агент, имя клиента MCP и место («model:cowork@claude-code», «model:codex@codex@wsl:Debian»): один
    плагин в Claude Code и в приложении Claude, в Windows и в WSL даёт разные строки."""
    if place:
        return f"{agent}@{client or ''}@{place}"
    return f"{agent}@{client}" if client else agent


def parts(key_: str) -> tuple[str, str | None, str | None]:
    """Ключ журнала → агент, имя клиента и место; в записях до a20 места нет."""
    agent, _, rest = key_.partition("@")
    client, mark, name = rest.rpartition("@" + WSL)
    return (agent, client or None, WSL + name) if mark else (agent, rest or None, None)


def record(state: Path | None, agent: str, plugin: int | None = None, *, client: str | None = None,
           place: str | None = None, now: float | None = None, clock=time.monotonic) -> bool:
    """Отметить обращение агента; True — записано, False — пропущено (рано, нет папки или ошибка)."""
    if state is None or not agent.startswith("model:"):
        return False
    client = client.strip()[:64].replace("@" + WSL, " ") if isinstance(client, str) and client.strip() else None
    agent = key(agent, client, place)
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
            _write(folder, data)
        return True
    except OSError:
        return False


def _write(folder: Path, data: dict[str, dict]) -> None:
    fd, tmp = tempfile.mkstemp(dir=folder, prefix=".seen.", suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as out:
        json.dump(data, out, ensure_ascii=False, indent=1)
    os.replace(tmp, path(folder))


def drop(state: Path | None, which: Callable[[str], bool]) -> None:
    """Забыть обращения с ключами which: программу подключили заново или отключили, и «Подключено» ждёт нового
    обращения. Ошибка записи молчит, как у record."""
    if state is None:
        return
    with _lock:
        for noted in [k for k in _last if which(k.rpartition("|")[0])]:
            del _last[noted]
    folder = Path(state)
    if not path(folder).exists():
        return
    try:
        with file_lock(folder / (FILENAME + ".lock")):
            data = read(folder)
            left = {k: v for k, v in data.items() if not which(k)}
            if len(left) != len(data):
                _write(folder, left)
    except OSError:
        return


def forget() -> None:
    """Для тестов: забыть, кого этот процесс уже отметил."""
    with _lock:
        _last.clear()
