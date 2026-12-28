"""Claude Code и Codex внутри WSL — отдельные места экрана «Приложения». Открытая страница читает только реестр
(hostpath.person_distros), журнал обращений (seen.py) и STATE/connections-wsl.json.

Только по просьбе человека look, connect и disconnect запускают wsl.exe. Настройки меняет сама программа своей
командой. Если не вышло, ту же команду можно выполнить в терминале дистрибутива. Она запускает amemo.exe Windows
(interop WSL) и называет место (--place). Место зажигается первым настоящим обращением."""
from __future__ import annotations

import hashlib
import json
import re
import shlex
import shutil
import subprocess
import tomllib
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Callable, Mapping
from urllib.parse import urlsplit

from ..portable import file_lock
from . import hostpath, install, seen

if TYPE_CHECKING:
    from .connections import Result

PROGRAMS = {"claude-code": "claude", "codex": "codex"}      # id программы → её команда
MARK = "@" + seen.WSL
FILENAME = "connections-wsl.json"
LOOK_TIMEOUT = 60.0                     # с: спящий дистрибутив просыпается десятки секунд
END = "amemo:end"

# В PATH без оболочки не всё есть, зато есть программы Windows. Каталог команды ставим первым ради node из nvm.
_LOCATE = """\
locate() {
  for at in "$HOME/.local/bin/$1" "$HOME/bin/$1" "$HOME/.npm-global/bin/$1" "$HOME/.bun/bin/$1" \\
      "$HOME"/.nvm/versions/node/*/bin/"$1" "/usr/local/bin/$1" "/usr/bin/$1"; do
    if [ -f "$at" ] && [ -x "$at" ]; then
      export PATH="${at%/*}:$PATH"
      return 0
    fi
  done
  return 1
}
"""
SCRIPT = _LOCATE + """\
for name in claude codex; do
  if [ -e "$HOME/.$name" ] || locate "$name"; then echo "amemo:$name"; fi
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


# --- команда для человека и для sh ---

def _add(program: str, launcher: str, args: list[str]) -> str:
    run = f"{launcher} {shlex.join(args)}"
    if program == "codex":
        return f"codex mcp add amemo -- {run}"
    return f"claude mcp add --transport stdio --scope user amemo -- {run}"


def _arguments(program: str, distro: str) -> list[str]:
    return ["mcp", "--agent", f"model:{program}", "--place", seen.WSL + distro]


def _command(program: str, distro: str, env: Mapping[str, str]) -> tuple[str, list[str]]:
    command, _ = install.amemo_command(env)
    return command[0], [*command[1:], *_arguments(program, distro)]


def connect_command(program: str, distro: str, env: Mapping[str, str]) -> str:
    """Путь Windows переводит wslpath самого дистрибутива: диски бывают подключены не в /mnt."""
    exe, args = _command(program, distro, env)
    return _add(program, f'"$(wslpath {shlex.quote(exe)})"', args)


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
    """Дистрибутив → программы, время последней проверки (если была) и кому осталось перезапуститься."""
    if state is None:
        return {}
    try:
        data = json.loads((Path(state) / FILENAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in data.items() if isinstance(v, dict) and isinstance(v.get("programs"), list)
            and isinstance(v.get("waiting", []), list)} if isinstance(data, dict) else {}


def _said(raw: bytes) -> str:
    """Текст wsl.exe: сам он пишет UTF-16 (без WSL_UTF8), программа внутри — UTF-8."""
    return raw.decode("utf-16-le" if b"\0" in raw else "utf-8", "replace").lstrip("\ufeff").strip()


# В ошибке бывает строка настроек или целая команда. После начала секрета не угадываем, где он кончается.
# Перед двоеточием ищем имя заголовка или секрета: «env: 'node': …» — обычная ошибка запуска.
_PRIVATE = re.compile(
    r"""(?ix)amemo:settings|https?://\S*[@?#]|(?:amemo|amk|amr|amo[rcw]?)_|sk-|gh[pousr]_|eyJ[\w-]+\."""
    r"""|(?:^|\s)(?:-H|-e|--env)\b"""
    r"""|\b(?:bearer|basic|authorization|cookie|headers?|api[ _-]?key|[\w-]*token|key|password|secret)\b"""
    r"""|(?:^|[\s"'{,])(?:[a-z]\w*-[\w-]+|host|origin|referer|accept|[\w-]+_(?:key|password|secret|headers?))\s*:"""
    r"""|\{\s*["']|"[^"\n]+"\s*:\s*["{\[]|(?:^|[\s"'{,])[\w.-]+["']?\s*=""")


def _detail(text: str) -> str:
    """Короткая причина отказа без значений заголовков, ключей и токенов."""
    text = text[:1024]
    private = _PRIVATE.search(text)
    if private:
        text = text[:private.start()].rstrip() + " …"
    return text.strip()[:300]


class _Failure(Exception):
    def __init__(self, code: str, message: str, *, removed: bool = False):
        super().__init__(message)
        self.code, self.removed = code, removed


def _run(distro: str, env: Mapping[str, str], script: str, run: Callable) -> bytes:
    wsl = shutil.which("wsl.exe", path=env.get("PATH"))
    if wsl is None:
        raise _Failure("no_wsl", "wsl.exe was not found")
    try:
        # байты, а не текст: текстовый режим Windows дал бы сценарию концы строк CRLF
        done = run([wsl, "--distribution", distro, "--exec", "/bin/sh", "-s"], input=script.encode("utf-8"),
                   env={**env, "WSL_UTF8": "1"}, capture_output=True, timeout=LOOK_TIMEOUT,
                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired as e:
        removed = (e.stdout or b"").startswith(b"amemo:removed\n")
        why = "the old entry was removed, then WSL timed out" if removed else "WSL timed out"
        raise _Failure("timeout", why, removed=removed) from e
    except OSError as e:
        raise _Failure("wsl_failed", _detail(str(e))) from e
    if done.returncode:
        # Содержимое настроек в stdout никогда не идёт в текст ошибки.
        marker, _, rest = done.stdout.partition(b"\n")
        marker = marker.rstrip(b"\r")
        if marker == b"amemo:missing":
            raise _Failure("not_here", "program not found in the distribution")
        if marker == b"amemo:changed":
            raise _Failure("changed", "settings changed before the command ran")
        refused = marker in (b"amemo:command", b"amemo:removed")
        detail = _said(done.stderr)
        if not detail and marker != b"amemo:settings":
            detail = _said(rest if refused else done.stdout)
        detail = _detail(detail)
        if refused:
            removed = marker == b"amemo:removed"
            why = "the old entry was removed but the new one was not added" if removed else "the command failed"
            raise _Failure("refused", f"{why}: {detail}"[:300] if detail else why, removed=removed)
        raise _Failure("wsl_failed", detail or "WSL could not run the command")
    return done.stdout


def look(distro: str, env: Mapping[str, str], state: Path | None, *, run: Callable = subprocess.run) -> Look:
    """Посмотреть, есть ли в дистрибутиве Claude Code и Codex. Только чтение."""
    try:
        reply = _said(_run(distro, env, SCRIPT, run))
    except _Failure as e:
        return Look(reason=e.code, detail=str(e))
    lines = reply.splitlines()
    if END not in lines:
        return Look(reason="wsl_failed", detail=_detail(reply) or None)
    found = tuple(program for program, name in PROGRAMS.items() if f"amemo:{name}" in lines)
    _keep(distro, state, found=found)
    return Look(found)


def _keep(distro: str, state: Path | None, *, found: tuple[str, ...] | None = None,
          program: str | None = None, waiting: bool = False) -> bool:
    """Проверка помнит и другие программы. Подключение одной не считается проверкой всего дистрибутива."""
    if state is None:
        return True
    folder = Path(state)
    try:
        folder.mkdir(parents=True, exist_ok=True)
        with file_lock(folder / (FILENAME + ".lock")):
            current = names()
            known = {k: v for k, v in looked(folder).items() if k in current}
            entry = known.setdefault(distro, {"programs": []})
            if found is not None:
                entry.update(at=datetime.now(timezone.utc).isoformat(timespec="seconds"), programs=list(found))
            if program is not None and program not in entry["programs"]:
                entry["programs"].append(program)
            entry["waiting"] = [p for p in PROGRAMS if p in entry["programs"] and
                                (waiting if p == program else p in entry.get("waiting", []))]
            install.write_atomic(folder / FILENAME, json.dumps(known, ensure_ascii=False, indent=1) + "\n", 0o600)
        return True
    except OSError:
        return False


# --- подключение ---

# «claude mcp get» может запустить чужой сервер, а «codex mcp add» может заменить его. Читаем настройки в памяти,
# без запуска сервера и без требования Python внутри WSL. Перед записью сверяем весь файл ещё раз.
_LIMIT = 16 * 1024 * 1024
_FILES = {"claude-code": '"${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json"',
          "codex": '"${CODEX_HOME:-$HOME/.codex}/config.toml"'}


def _start(program: str) -> str:
    return _LOCATE + f"""\
cd "$HOME" || exit 1
locate {PROGRAMS[program]} || {{ echo amemo:missing; exit 1; }}
file={_FILES[program]}
"""


def _inspect(program: str, distro: str, env: Mapping[str, str], exe: str | None,
             run: Callable) -> tuple[str, dict | None, str]:
    # При отключении путь запускателя не нужен.
    launcher_path = f"$(wslpath {shlex.quote(exe)})" if exe is not None else "-"
    script = _start(program) + f"""\
launcher={launcher_path} || exit 1
[ -n "$launcher" ] || exit 1
printf 'amemo:settings\\n%s\\n' "$launcher"
if [ -e "$file" ] || [ -L "$file" ]; then
  [ -f "$file" ] || exit 1
  echo present
  /usr/bin/head -c {_LIMIT + 1} < "$file" || exit 1
else
  echo absent
fi
"""
    data = _run(distro, env, script, run).split(b"\n", 3)
    if len(data) != 4 or data[0] != b"amemo:settings" or not data[1] or data[2] not in (b"present", b"absent"):
        raise _Failure("wsl_failed", "WSL could not read the settings")
    try:
        launcher = data[1].decode("utf-8")
        if data[2] == b"absent":
            return launcher, None, '[ ! -e "$file" ] && [ ! -L "$file" ]'
        raw = data[3]
        if len(raw) > _LIMIT:
            raise ValueError
        text = raw.decode("utf-8-sig")
        servers = tomllib.loads(text).get("mcp_servers", {}) if program == "codex" else \
            json.loads(text).get("mcpServers", {})
        if not isinstance(servers, dict) or not isinstance(servers.get("amemo", {}), dict):
            raise ValueError
    except (ValueError, AttributeError, RecursionError) as e:
        raise _Failure("unreadable", "cannot read the MCP settings") from e
    digest = hashlib.sha256(raw).hexdigest()
    guard = 'sum=$(/usr/bin/sha256sum < "$file") && [ "${sum%% *}" = ' + digest + ' ]'
    return launcher, servers.get("amemo"), guard


def _ours(entry: dict, program: str, distro: str) -> bool:
    """Запускатель мог переехать, место и агент остаются в аргументах."""
    args = _arguments(program, distro)
    return entry.get("args") in (args, ["-m", "amemo.cli", *args])


def _plain(entry: dict) -> bool:
    """Если человек дополнил запись, замена требует подтверждения."""
    return (entry.keys() <= {"command", "args", "type", "env"}
            and entry.get("type", "stdio") == "stdio" and entry.get("env", {}) == {})


def _address(url: str) -> str:
    """Адрес без имени, пароля и параметров запроса."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return "…"
    if not parts.hostname:
        return "…"
    return parts._replace(netloc=parts.netloc.rpartition("@")[2], query="", fragment="").geturl()


def _private_argument(value: object) -> bool:
    if not isinstance(value, str) or len(value) > 1024:
        return True
    return value not in ("model:codex", "model:claude-code") and _PRIVATE.search(value) is not None


def _conflict(entry: dict, command: str) -> dict:
    from .connections import shown_hash

    # Сравниваем всю запись, но у переменных и заголовков показываем только имена.
    theirs = {}
    for key, value in entry.items():
        if key == "url" and isinstance(value, str):
            theirs[key] = _address(value)
        elif key in ("env", "headers", "http_headers", "env_http_headers") and isinstance(value, dict):
            theirs[key] = sorted(value)
        elif key in ("command", "type") and isinstance(value, str):
            theirs[key] = "…" if _private_argument(value) else value
        elif key == "args" and isinstance(value, list):
            args = []
            for arg in value:
                if _private_argument(arg):
                    args.append("…")
                    break
                args.append(arg)
            theirs[key] = args
        else:
            theirs[key] = "…"
    return {"theirs": json.dumps(theirs, ensure_ascii=False, default=str), "ours": command,
            "hash": shown_hash(json.dumps(entry, sort_keys=True, default=str))}


def _apply(program: str, distro: str, env: Mapping[str, str], run: Callable, command: str, guard: str,
           *, replace: bool = False) -> None:
    script = _start(program) + f"{{ {guard}; }} || {{ echo amemo:changed; exit 1; }}\n"
    if replace:
        script += f"out=$({disconnect_command(program)} </dev/null) || " \
            "{ echo amemo:command; printf '%s\\n' \"$out\"; exit 1; }\n"
        script += "echo amemo:removed\n"
    else:
        script += "echo amemo:command\n"
    script += f"{command} </dev/null || exit 1\nprintf '\\namemo:end\\n'\n"
    if END.encode() not in _run(distro, env, script, run).splitlines():
        raise _Failure("wsl_failed", "WSL did not finish the command")


def connect(program: str, distro: str, env: Mapping[str, str], state: Path | None = None, *,
            replace: bool = False, shown: str | None = None, run: Callable = subprocess.run) -> Result:
    """Добавить сервер, если его нет. Заменить чужой — только после выбора человека."""
    from .connections import Result

    here, command = place(program, distro), connect_command(program, distro, env)
    exe, args = _command(program, distro, env)
    try:
        launcher, entry, guard = _inspect(program, distro, env, exe, run)
        conflict = None
        if entry is not None and (not _ours(entry, program, distro) or not _plain(entry)):
            conflict = _conflict(entry, command)
        changed = (conflict is not None or entry is None or entry.get("command") != launcher
                   or entry.get("args") != args)
        if replace and shown is not None and (conflict or {}).get("hash") != shown:
            return Result(here, False, left="decide", code="changed", error="the entry changed", conflict=conflict)
        if conflict and not replace:
            return Result(here, False, left="decide", code="other_entry", error="another amemo entry is already here",
                          conflict=conflict)
        if changed:
            _apply(program, distro, env, run, _add(program, shlex.quote(launcher), args), guard,
                   replace=entry is not None)
    except _Failure as e:
        if e.removed:
            _keep(distro, state, program=program)
        return Result(here, False, e.removed, left="command", code=e.code, error=str(e), command=command)
    if not _keep(distro, state, program=program, waiting=True):
        return Result(here, False, changed, left="restart", code="no_write", error="cannot save the connection state")
    return Result(here, True, changed, left="restart")


def disconnect(program: str, distro: str, env: Mapping[str, str], state: Path | None = None, *,
               plugin: bool = False, run: Callable = subprocess.run) -> Result:
    """Отключить своей командой программы. Чужое описание не трогаем."""
    from .connections import Result

    here, command = place(program, distro), disconnect_command(program, plugin=plugin)
    changed = plugin
    try:
        if plugin:
            _apply(program, distro, env, run, command, ":")
        else:
            _, entry, guard = _inspect(program, distro, env, None, run)
            if entry is not None:
                if not _ours(entry, program, distro):
                    raise _Failure("other_entry", "the amemo entry has another command")
                _apply(program, distro, env, run, command, guard)
                changed = True
    except _Failure as e:
        if program in looked(state).get(distro, {}).get("waiting", ()):
            _keep(distro, state, program=program)
        return Result(here, False, left="command", code=e.code, error=str(e), command=command)
    if not _keep(distro, state, program=program):
        return Result(here, False, changed, code="no_write", error="cannot save the connection state")
    return Result(here, True, changed)
