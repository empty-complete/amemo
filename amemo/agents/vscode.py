"""VS Code как программа «Приложений»: сервер amemo в профиле пользователя.

Подключение — документированная команда `code --add-mcp '{"name": …}'`
(https://code.visualstudio.com/docs/agent-customization/mcp-servers): она пишет сервер в mcp.json профиля сама, поэтому
комментарии и настройки человека целы. Команды code на машине нет — человек открывает ссылку vscode:mcp/install?…, и
сервер добавляет сам VS Code. Разрешение на запуск сервера VS Code спрашивает у человека в любом случае.

Папка User (https://code.visualstudio.com/docs/configure/settings): Windows — %APPDATA%\\Code\\User, macOS —
~/Library/Application Support/Code/User, Linux — ~/.config/Code/User; у отдельных профилей — User/profiles/<id>.
mcp.json: {"servers": {ИМЯ: {type, url, headers}}}. Команды, которая убирает сервер, у VS Code нет: «Отключить» правит
mcp.json сам и только свою запись."""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Callable, Mapping
from urllib.parse import quote

from ..portable import home as home_
from . import install, platforms

MODEL = "vscode"
FORMAT = "vscode-mcp-json/2026-12-27"


def user_dir(env: Mapping[str, str], system: str | None = None) -> Path:
    system, home = platforms.system_name(system), home_(env)
    if system == "windows":
        return Path(env.get("APPDATA") or home / "AppData" / "Roaming") / "Code" / "User"
    if system == "darwin":
        return home / "Library" / "Application Support" / "Code" / "User"
    config = env.get("XDG_CONFIG_HOME") or ""
    return (Path(config) if os.path.isabs(config) else home / ".config") / "Code" / "User"


def command(env: Mapping[str, str], which: Callable[[str, Mapping[str, str]], str | None]) -> str | None:
    """Команда code: из PATH, иначе из папки установки — приложению, запущенному не из терминала, PATH её не даёт."""
    found = which("code", env)
    if found or not user_dir(env).parent.is_dir():
        return found
    system, home = platforms.system_name(), home_(env)
    if system == "windows":
        roots = [Path(env.get("LOCALAPPDATA") or home / "AppData" / "Local") / "Programs"]
        # большими буквами: служба передаёт dict(os.environ), а ключи os.environ в Windows такие
        roots += [Path(env[name]) for name in ("PROGRAMFILES", "PROGRAMFILES(X86)") if env.get(name)]
        places = [root / "Microsoft VS Code" / "bin" / "code.cmd" for root in roots]
    elif system == "darwin":
        places = [root / "Visual Studio Code.app" / "Contents" / "Resources" / "app" / "bin" / "code"
                  for root in (Path("/Applications"), home / "Applications")]
    else:
        places = []
    return next((str(p) for p in places if p.is_file()), None)


def entry(env: Mapping[str, str]) -> dict:
    return {"type": "http", **install.server_entry("url", [], MODEL, env)}


def link(env: Mapping[str, str]) -> str:
    """Ссылка, по которой VS Code сам предлагает добавить сервер."""
    return "vscode:mcp/install?" + quote(json.dumps({"name": platforms.SERVER, **entry(env)}), safe="")


def files(env: Mapping[str, str]) -> list[Path]:
    """mcp.json основного и отдельных профилей; code --add-mcp пишет в тот, что открыт."""
    user = user_dir(env)
    return [p for p in (user / "mcp.json", *sorted(user.glob("profiles/*/mcp.json"))) if p.is_file()]


def _server(path: Path):
    """Запись amemo в mcp.json; комментарии чтению не мешают."""
    servers = install.read_loose(path).get("servers")
    return servers.get(platforms.SERVER) if isinstance(servers, dict) else None


def current(env: Mapping[str, str]) -> dict | None:
    """Запись amemo, которую читает VS Code; None — её нет ни в одном профиле."""
    return next((found for found in map(_server, files(env)) if isinstance(found, dict)), None)


def ours(server, env: Mapping[str, str]) -> bool:
    return install.ours_entry(server, "url", MODEL, env)


def add(code: str, env: Mapping[str, str],
        run: Callable[[list[str], Mapping[str, str]], tuple[int, str]]) -> str | None:
    """Добавить сервер командой code; None — он на месте, иначе — что ответила команда. Судит mcp.json, а не код
    выхода."""
    _, said = run([code, "--add-mcp", json.dumps({"name": platforms.SERVER, **entry(env)})], env)
    return None if ours(current(env), env) else said or "the code command did not add the server"


def _without(data: dict) -> dict:
    return {**data, "servers": {k: v for k, v in data["servers"].items() if k != platforms.SERVER}}


def uninstall(env: Mapping[str, str], *, dry_run: bool = False) -> install.Report:
    """Убрать запись, которую писал amemo; чужая остаётся. Файл с комментариями — install.ManualEntry."""
    changes = [install._json_change(path, _without, 0o600, removing=True) for path in files(env)
               if ours(_server(path), env)]
    return install.apply(install.Report(MODEL, FORMAT, None, dry_run, [c for c in changes if c is not None],
                                        remove=True), env)
