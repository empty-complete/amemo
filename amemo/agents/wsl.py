"""Claude Code и Codex внутри дистрибутивов WSL — отдельные места экрана «Приложения»: у них свои настройки, и amemo в
Windows их не видит.

Имена дистрибутивов — из реестра (hostpath.person_distros), буква в букву и без служебных; ни одно имя здесь не
задано. Что внутри, amemo знает только двумя путями: программа обратилась с этим местом (seen.py) или человек нажал
«Проверить» (look). Только look запускает wsl.exe и может разбудить дистрибутив; открытая страница читает реестр и файл
STATE/connections-wsl.json.

Подключение внутри WSL amemo не делает: ответ — одна команда, которую человек вставляет в терминал дистрибутива. Она
запускает amemo.exe Windows (interop WSL), поэтому второй amemo внутри не нужен, и называет место (--place). Место
зажигается первым настоящим обращением."""
from __future__ import annotations

import json
import shlex
import shutil
import subprocess
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Mapping

from ..portable import file_lock
from . import hostpath, install, seen

PROGRAMS = {"claude-code": "claude", "codex": "codex"}      # id программы → её команда
MARK = "@" + seen.WSL
FILENAME = "connections-wsl.json"
LOOK_TIMEOUT = 60.0                     # с: спящий дистрибутив просыпается десятки секунд
END = "amemo:end"
# где Claude Code и Codex лежат у человека: папка настроек и обычные папки программ. PATH не спрашивается: у процесса
# без оболочки он неполный, зато в нём есть программы Windows
SCRIPT = """\
for name in claude codex; do
  for at in "$HOME/.$name" "$HOME/.local/bin/$name" "$HOME/bin/$name" "$HOME/.npm-global/bin/$name" \\
      "$HOME/.bun/bin/$name" "$HOME"/.nvm/versions/node/*/bin/"$name" "/usr/local/bin/$name" "/usr/bin/$name"; do
    if [ -e "$at" ]; then echo "amemo:$name"; break; fi
  done
done
echo amemo:end
"""


def names() -> list[str]:
    """Дистрибутивы человека; имя, которое не пройдёт в заголовок и команду, местом быть не может."""
    return [name for name in hostpath.person_distros() if seen.distro(name)]


def place(program: str, distro: str) -> str:
    return f"{program}{MARK}{distro}"


def split(place_id: str) -> tuple[str, str] | None:
    """«claude-code@wsl:Debian» → программа и дистрибутив; не место WSL — None."""
    program, mark, distro = place_id.partition(MARK)
    return (program, distro) if mark and program in PROGRAMS and seen.distro(distro) else None


# --- команда для человека ---

def connect_command(program: str, distro: str, env: Mapping[str, str]) -> str:
    """Команда, которая подключает программу внутри дистрибутива. Путь Windows переводит wslpath самого дистрибутива:
    диски бывают подключены не в /mnt. Имя — один аргумент в кавычках оболочки."""
    command, _ = install.amemo_command(env)
    model = f"model:{program}"
    tail = shlex.join([*command[1:], "mcp", "--agent", model, "--place", seen.WSL + distro])
    run = f'"$(wslpath {shlex.quote(command[0])})" {tail}'
    if program == "codex":
        return f"codex mcp add amemo -- {run}"
    return f"claude mcp add --transport stdio --scope user amemo -- {run}"


def disconnect_command(program: str, *, plugin: bool = False) -> str:
    """Команда, которая отключает; plugin — программа обращалась через плагин из каталога, а не через команду."""
    if program == "codex":
        return "codex mcp remove amemo"
    return "claude plugin uninstall amemo@amemo --scope user" if plugin else "claude mcp remove --scope user amemo"


# --- что внутри ---

@dataclass(frozen=True)
class Look:
    found: tuple[str, ...] = ()             # id программ, которые там есть
    reason: str | None = None               # no_wsl | timeout | wsl_failed; None — посмотрели
    detail: str | None = None


def looked(state: Path | None) -> dict[str, dict]:
    """Дистрибутив → {"at", "programs"} последнего «Проверить»; файла нет или он испорчен — пусто."""
    if state is None:
        return {}
    try:
        data = json.loads((Path(state) / FILENAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in data.items() if isinstance(v, dict) and isinstance(v.get("programs"), list)} \
        if isinstance(data, dict) else {}


def _said(raw: bytes) -> str:
    """Текст wsl.exe: сам он пишет UTF-16 (без WSL_UTF8), программа внутри — UTF-8."""
    return raw.decode("utf-16-le" if b"\0" in raw else "utf-8", "replace").lstrip("\ufeff").strip()


def look(distro: str, env: Mapping[str, str], state: Path | None, *, run: Callable = subprocess.run) -> Look:
    """Посмотреть, есть ли в дистрибутиве Claude Code и Codex: один короткий сценарий sh на stdin, только чтение. Зовёт
    его нажатие человека и ничто иное."""
    wsl = shutil.which("wsl.exe", path=env.get("PATH"))
    if wsl is None:
        return Look(reason="no_wsl")
    try:
        # байты, а не текст: текстовый режим Windows дал бы сценарию концы строк CRLF
        done = run([wsl, "--distribution", distro, "--exec", "/bin/sh", "-s"], input=SCRIPT.encode("ascii"),
                   env={**env, "WSL_UTF8": "1"}, capture_output=True, timeout=LOOK_TIMEOUT,
                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        return Look(reason="timeout")
    except OSError as e:
        return Look(reason="wsl_failed", detail=str(e))
    lines = _said(done.stdout).splitlines()
    if END not in lines:                    # дистрибутив не запустился или сценарий не дошёл до конца
        return Look(reason="wsl_failed", detail=(_said(done.stderr) or _said(done.stdout))[:300] or None)
    found = tuple(program for program, name in PROGRAMS.items() if f"amemo:{name}" in lines)
    _keep(distro, found, state)
    return Look(found)


def _keep(distro: str, found: tuple[str, ...], state: Path | None) -> None:
    """Запомнить ответ; о дистрибутивах, которых больше нет, — забыть. Не вышло — следующий «Проверить» спросит снова."""
    if state is None:
        return
    folder = Path(state)
    try:
        folder.mkdir(parents=True, exist_ok=True)
        with file_lock(folder / (FILENAME + ".lock")):
            known = {k: v for k, v in looked(folder).items() if k in names()}
            known[distro] = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "programs": list(found)}
            install.write_atomic(folder / FILENAME, json.dumps(known, ensure_ascii=False, indent=1) + "\n", 0o600)
    except OSError:
        return
