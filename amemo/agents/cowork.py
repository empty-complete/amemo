"""Плагин amemo для Claude Cowork и чата в приложении Claude: `amemo install cowork [--out FILE] [--dry-run]`.

В аккаунт claude.ai плагин ставит только человек: Customize → Plugins → Add → Upload plugin (zip папки плагина).
Командой или API этого не сделать, а плагин, поставленный из Claude Code (`claude plugin install`), остаётся на
этой машине и в аккаунт не попадает. Поэтому установщик собирает zip и говорит, куда его загрузить.

Что в плагине (https://claude.com/docs/plugins/build, …/platform-support, https://code.claude.com/docs/en/plugins-
reference; сверено 11.11.2026, FORMAT) — тот же набор, что ставит `amemo install claude-code`:
- .claude-plugin/plugin.json — name, displayName, version, description, author, license, homepage;
- .mcp.json — сервер MCP `amemo`: полный путь к команде amemo этой машины, `mcp --agent model:cowork` и
  AMEMO_AS_MODEL=cowork, как у Claude Code. Локальный сервер Cowork запускает только в сессии на этом компьютере
  (приложение Claude); в облачной сессии и в чате на claude.ai его нет — там amemo не виден;
- hooks/hooks.json — хуки SessionStart, UserPromptSubmit, PreCompact (`amemo hook СОБЫТИЕ`) в форме exec: команда и
  аргументы без оболочки — одинаково в Windows и в других системах, пути с пробелами не нужно заключать в кавычки.
  Хуки только читают базу, поэтому AMEMO_AS_MODEL им не нужна;
- skills/ИМЯ/SKILL.md — навыки ядра;
- commands/ИМЯ.md — команды /amemo:ИМЯ (status, remember, search, verify), agents/ИМЯ.md — помощники
  (verifier); тексты — amemo/agents/plugin.

Команда amemo — запускатель приложения для Windows (`%LOCALAPPDATA%\\amemo\\bin\\amemo.exe`, AMEMO_LAUNCHER) или
amemo из PATH (install.amemo_command): у запускателя путь не меняется с обновлением, и плагин не устаревает.

Облачные сессии Cowork тоже загружают хуки плагина, а команды amemo там нет. Как Cowork показывает такой отказ,
документация не говорит — это проверяется вручную (спецификация приложения для Windows, п. 10).

Zip собирается одинаково при одинаковом содержимом (порядок и время файлов фиксированы), пишется атомарно. Повторная
сборка без изменений ничего не пишет. Чужой файл по тому же пути не перезаписывается. `amemo uninstall cowork`
удаляет только свой zip; из аккаунта плагин убирает человек (Customize → Plugins).

Плагин сохраняется в аккаунте и после загрузки синхронизируется в Claude Code на любой машине. Путь к amemo в нём —
этой машины, поэтому загружать стоит с той машины, где идут сессии Cowork. Где amemo уже поставлен в Claude Code
прямо (`amemo install claude-code`), сервер и хуки получались бы дважды: `amemo install claude-code --unless-synced`
(его запускает приложение для Windows) снимает прямую установку, когда плагин загружен (install.prefer_plugin).
"""
from __future__ import annotations

import io
import json
import os
import sys
import tempfile
import zipfile
from dataclasses import dataclass, field
from importlib import resources
from pathlib import Path
from typing import Mapping

from .. import __version__
from ..portable import home
from .install import ALL_EVENTS, InstallError, action_label, amemo_command, hook_handler, mcp_entry, show, skill_text
from .platforms import SERVER, SKILLS

FORMAT = "claude-plugin/2026-11-11"
DOCS = ("https://claude.com/docs/plugins/build", "https://claude.com/docs/plugins/platform-support",
        "https://code.claude.com/docs/en/plugins-reference")
NAME = "amemo"
MODEL = "cowork"
FILENAME = "amemo-plugin.zip"
UPLOAD = "Customize → Plugins → Add → Upload plugin"
HOMEPAGE = "https://github.com/empty-complete/amemo"
_STAMP = (2026, 1, 1, 0, 0, 0)                  # время файлов в zip: одинаковое содержимое — одинаковые байты


@dataclass
class PluginReport:
    path: Path
    dry_run: bool
    remove: bool = False
    action: str | None = None                   # создан | изменён | удалён; None — без изменений
    files: list[str] = field(default_factory=list)
    command: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def to_json(self) -> dict:
        return {"agent": "cowork", "format": FORMAT, "project": None, "dry_run": self.dry_run,
                "changed": self.action is not None, "path": str(self.path), "files": self.files,
                "command": show(self.command) if self.command else None,
                "changes": [{"path": str(self.path), "action": self.action}] if self.action else [],
                "commands": [], "notes": self.notes, "warnings": self.warnings}

    def lines(self) -> list[str]:
        if self.action is None:
            return [f"No changes: {self.path}" if self.path.exists() or not self.remove
                    else f"No changes: {self.path} does not exist"]
        return [f"{action_label(self.action, dry_run=self.dry_run)}: {self.path}"]


def manifest() -> dict:
    return {"name": NAME, "displayName": "amemo", "version": __version__,
            "description": "Shared memory with sourced claims: search, read and propose records in your amemo crystal "
                           "through the local MCP server; hooks bring relevant records into each session.",
            "author": {"name": "amemo"}, "license": "MIT", "homepage": HOMEPAGE}


def plugin_files(command: list[str]) -> dict[str, str]:
    """Файлы плагина: путь в zip → текст."""
    entry = mcp_entry(command, MODEL)
    server = {"command": entry["command"], "args": entry["args"], "env": entry["env"]}
    hooks = {event: [{"hooks": [hook_handler(command, MODEL, event, "exec")]}] for event in ALL_EVENTS}
    files = {".claude-plugin/plugin.json": _json(manifest()),
             ".mcp.json": _json({"mcpServers": {SERVER: server}}),
             "hooks/hooks.json": _json({"hooks": hooks})}
    for name in SKILLS:
        files[f"skills/{name}/SKILL.md"] = skill_text(name)
    files.update(plugin_texts(command))
    return files


PLUGIN_PARTS = ("commands", "agents")       # commands/ИМЯ.md — команда /amemo:ИМЯ; agents/ИМЯ.md — помощник amemo:ИМЯ


def plugin_texts(command: list[str]) -> dict[str, str]:
    """Команды и помощники плагина (amemo/agents/plugin): путь в zip → текст; {amemo} — команда amemo этой машины."""
    root = resources.files("amemo") / "agents" / "plugin"
    files = {}
    for part in PLUGIN_PARTS:
        for item in sorted((root / part).iterdir(), key=lambda entry: entry.name):
            if item.name.endswith(".md"):
                files[f"{part}/{item.name}"] = item.read_text(encoding="utf-8").replace("{amemo}", show(command))
    return files


def _json(data: dict) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def zip_bytes(files: Mapping[str, str]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name in sorted(files):
            info = zipfile.ZipInfo(name, _STAMP)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, files[name].encode("utf-8"))
    return buffer.getvalue()


def is_ours(path: Path) -> bool:
    """Файл — zip плагина amemo: в нём .claude-plugin/plugin.json с name amemo."""
    try:
        with zipfile.ZipFile(path) as archive:
            return json.loads(archive.read(".claude-plugin/plugin.json")).get("name") == NAME
    except (OSError, KeyError, ValueError, zipfile.BadZipFile):
        return False


def _uv_cache(env: Mapping[str, str]) -> Path:
    if env.get("UV_CACHE_DIR"):
        return Path(env["UV_CACHE_DIR"])
    if sys.platform == "win32":
        return Path(env.get("LOCALAPPDATA") or home(env) / "AppData" / "Local") / "uv" / "cache"
    return Path(env.get("XDG_CACHE_HOME") or home(env) / ".cache") / "uv"


def ephemeral(command: list[str], env: Mapping[str, str]) -> str | None:
    """Команда amemo — из временного окружения `uvx` или `uv tool run` (оно лежит в кэше uv и чистится): такой путь
    исчезнет, а плагин живёт в аккаунте. Возвращает причину или None."""
    exe = Path(command[0]).absolute()
    try:
        exe.relative_to(_uv_cache(env).absolute())
        return f"{exe} is in the uv cache"
    except ValueError:
        pass
    if any(part.startswith("archive-v") for part in exe.parts):
        return f"{exe} is in the uv cache"
    return None


def default_path(env: Mapping[str, str]) -> Path:
    return home(env) / FILENAME


def _write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def build(env: Mapping[str, str], out: Path | None = None, *, dry_run: bool = False) -> PluginReport:
    """Собрать zip плагина в out (по умолчанию ~/amemo-plugin.zip)."""
    path = Path(out).expanduser().absolute() if out is not None else default_path(env)
    if path.is_dir():
        raise InstallError(f"--out {path}: this is a folder, a path to a .zip file is required")
    command, note = amemo_command(env)
    temporary = ephemeral(command, env)
    if temporary:
        raise InstallError(f"amemo is run from a temporary environment ({temporary}): the plugin would keep a path that "
                           f"will soon be gone. Install amemo permanently — uv tool install \"amemo[web]\" or pipx "
                           f"install \"amemo[web]\" — and repeat amemo install cowork")
    files = plugin_files(command)
    data = zip_bytes(files)
    report = PluginReport(path, dry_run, files=sorted(files), command=command)
    if note:
        report.notes.append(note)
    if path.exists():
        if not is_ours(path):
            raise InstallError(f"{path}: the file exists and is not an amemo plugin — give another path (--out)")
        if path.read_bytes() != data:
            report.action = "изменён"
    else:
        report.action = "создан"
    if report.action and not dry_run:
        _write(path, data)
    report.notes += [f"Upload {path} in the Claude app or on claude.ai via {UPLOAD}. "
                     "This step requires a person using the interface.",
                     "The local amemo server runs in Cowork sessions on this computer in the Claude app. "
                     "Cloud sessions and claude.ai chat cannot reach it.",
                     "The account plugin also syncs to Claude Code. Run amemo install claude-code --unless-synced "
                     "to remove the direct installation once the plugin syncs."]
    return report


def remove(env: Mapping[str, str], out: Path | None = None, *, dry_run: bool = False) -> PluginReport:
    """Удалить свой zip; из аккаунта плагин убирает человек."""
    path = Path(out).expanduser().absolute() if out is not None else default_path(env)
    report = PluginReport(path, dry_run, remove=True)
    if path.exists():
        if is_ours(path):
            report.action = "удалён"
            if not dry_run:
                path.unlink()
        else:
            report.warnings.append(f"{path}: file is not an amemo plugin and was left in place")
    report.notes.append("To remove the plugin from your account, open the Claude app and select "
                        "Customize → Plugins → amemo → Remove.")
    return report
