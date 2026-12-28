"""Плагин amemo для Claude Cowork и чата в приложении Claude: `amemo install cowork [--out FILE] [--dry-run]`.

В аккаунт claude.ai плагин ставит только человек: Customize → Plugins → Add → Upload plugin (zip папки плагина).
Командой или API этого не сделать, а плагин, поставленный из Claude Code (`claude plugin install`), остаётся на
этой машине и в аккаунт не попадает. Поэтому установщик собирает zip и говорит, куда его загрузить.

Собирается он только по просьбе — для тех, кому amemo нужен в самом аккаунте Claude. Мастер установки, `amemo setup` и
страница «Приложения» подключают приложение Claude его файлом настроек: плагин рядом с ним — amemo в чате дважды.

Что в плагине (https://claude.com/docs/plugins/build, …/platform-support, https://code.claude.com/docs/en/plugins-
reference, …/hooks, …/mcp; сверено 13.12.2026, FORMAT) — почти тот же набор, что ставит `amemo install claude-code`:
- .claude-plugin/plugin.json — name, displayName, version, description, author, license, homepage;
- .mcp.json — сервер MCP `amemo` по адресу: `${AMEMO_URL:-http://127.0.0.1:8767}/mcp` с заголовком
  X-Amemo-Agent: model:cowork и местом X-Amemo-Place (дистрибутив WSL, если Claude Code работает в нём). Плагин не
  запускает программу и не хранит путей машины: он синхронизируется через аккаунт на все машины человека (Windows и
  WSL), и путь одной из них на другой не существует. Служба amemo должна работать на этой машине (приложение или
  `amemo serve`); в облачной сессии и в чате на claude.ai её нет;
- hooks/hooks.json — хуки SessionStart, UserPromptSubmit и Stop вида mcp_tool: вызов инструмента amemo_hook
  сервера `plugin:amemo:amemo` (amemo/agents/hook_tool.py). SessionStart при запуске сессии Claude Code у таких
  хуков пропускает — текст начала сессии приходит с первым запросом. PreCompact плагин не передаёт: указания к
  сводке сжатия берутся только из stdout хука-команды;
- agents/ИМЯ.md — помощники (verifier, ingester, linker, link-reviewer); тексты — amemo/agents/plugin/agents.

Плагин тонкий (спецификация 2026-12-15, изменение вечера, п. 3): навыки ядра и команды отдаёт сам сервер MCP
(amemo/service/mcp_skills.py — расширение MCP Skills и подсказки MCP), хуки зовут инструмент amemo_hook. В плагине
остаётся то, что сервер MCP отдать не может: адрес службы, обвязка хуков и помощники. Заголовок X-Amemo-Plugin
несёт PLUGIN_API — версию этой обвязки: служба и экран «Подключения» по ней говорят «обновите плагин».

Каталог плагинов (п. 2): тот же плагин лежит в репозитории amemo — plugins/amemo, каталог
.claude-plugin/marketplace.json (MARKETPLACE). Копия в репозитории без поля version: Claude Code следит за
коммитами (https://code.claude.com/docs/en/plugins/host-marketplace), а zip несёт версию amemo. Копию пишет
`python -m amemo.agents.cowork --write-repo`; тест сверяет её с plugin_files(versioned=False).

Облачные сессии Cowork тоже загружают хуки плагина, а службы amemo там нет. Как Cowork показывает такой отказ,
документация не говорит — это проверяется вручную (спецификация приложения для Windows, п. 10).

Zip собирается одинаково при одинаковом содержимом (порядок и время файлов фиксированы), пишется атомарно. Повторная
сборка без изменений ничего не пишет. Чужой файл по тому же пути не перезаписывается. `amemo uninstall cowork`
удаляет только свой zip; из аккаунта плагин убирает человек (Customize → Plugins).

Плагин из аккаунта может остаться в приложении Claude или синхронизироваться в Claude Code. Путей машины в нём
нет, поэтому он годится везде, где работает служба amemo. Где amemo уже поставлен в Claude Code
прямо (`amemo install claude-code`), сервер и хуки получались бы дважды: `amemo install claude-code --unless-synced`
(его запускает приложение для Windows) снимает прямую установку, когда плагин доступен и вне приложения Claude
(install.prefer_plugin).
"""
from __future__ import annotations

import io
import json
import os
import tempfile
import zipfile
from dataclasses import dataclass, field
from importlib import resources
from pathlib import Path
from typing import Mapping

from .. import __version__
from ..portable import home
from ..settings import DEFAULT_PORT
from .install import InstallError, action_label, show
from .platforms import HOOK_TIMEOUT, SERVER

FORMAT = "claude-plugin/2026-12-13"
DOCS = ("https://claude.com/docs/plugins/build", "https://claude.com/docs/plugins/platform-support",
        "https://code.claude.com/docs/en/plugins-reference", "https://code.claude.com/docs/en/hooks",
        "https://code.claude.com/docs/en/mcp")
NAME = "amemo"
MODEL = "cowork"
FILENAME = "amemo-plugin.zip"
UPLOAD = "Customize → Plugins → Add → Upload plugin"
HOMEPAGE = "https://github.com/empty-complete/amemo"
URL_VAR = "AMEMO_URL"
SERVER_URL = "${%s:-http://127.0.0.1:%d}/mcp" % (URL_VAR, DEFAULT_PORT)
PLUGIN_SERVER = f"plugin:{NAME}:{SERVER}"       # имя сервера плагина для хуков mcp_tool
PLUGIN_API = 2                                   # версия обвязки плагина; 1 — плагины до тонкого (без заголовка)
MIN_PLUGIN_API = 2                               # старее — «обновите плагин»
PLUGIN_HEADER = "X-Amemo-Plugin"
# где работает Claude Code: один плагин стоит и в Windows, и в WSL. WSL_DISTRO_NAME есть только внутри WSL; «*» —
# её нет, то есть этот компьютер (amemo/agents/seen.py, place)
PLACE_HEADER, PLACE = "X-Amemo-Place", "wsl:${WSL_DISTRO_NAME:-*}"
MARKETPLACE = "amemo"                            # имя каталога: плагин amemo@amemo
MARKETPLACE_REPO = "empty-complete/amemo"
MARKETPLACE_REF = "plugin-stable"                # ветка, которую двигает только выпуск (release.yml): не кончик main
REPO_PLUGIN = "plugins/amemo"                    # папка плагина в репозитории (источник в marketplace.json)
MARKETPLACE_ID = f"{NAME}@{MARKETPLACE}"
HOOK_TOOL = "amemo_hook"
# поля события, которые хук передаёт инструменту (подстановка ${поле} из входа события)
HOOK_INPUTS = {"SessionStart": {"source": "${source}"},
               "UserPromptSubmit": {"prompt": "${prompt}"},
               "Stop": {"transcript_path": "${transcript_path}", "stop_hook_active": "${stop_hook_active}"}}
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


DESCRIPTION = ("Shared memory with sourced claims: search, read and propose records in your amemo crystal through the "
               "amemo service on your computer; hooks bring relevant records into each session.")


def manifest(versioned: bool = True) -> dict:
    data = {"name": NAME, "displayName": "amemo", "version": __version__, "description": DESCRIPTION,
            "author": {"name": "amemo"}, "license": "AGPL-3.0-only", "homepage": HOMEPAGE}
    if not versioned:
        del data["version"]
    return data


def server_entry() -> dict:
    return {"type": "http", "url": SERVER_URL,
            "headers": {"X-Amemo-Agent": f"model:{MODEL}", PLUGIN_HEADER: str(PLUGIN_API), PLACE_HEADER: PLACE}}


def hook_entry(event: str) -> dict:
    return {"type": "mcp_tool", "server": PLUGIN_SERVER, "tool": HOOK_TOOL,
            "input": {"event": event, "session_id": "${session_id}", "cwd": "${cwd}", **HOOK_INPUTS[event]},
            "timeout": HOOK_TIMEOUT}


def plugin_files(versioned: bool = True) -> dict[str, str]:
    """Файлы тонкого плагина: путь → текст. От машины сборки не зависят; versioned=False — копия для каталога в
    репозитории (без version)."""
    hooks = {event: [{"hooks": [hook_entry(event)]}] for event in HOOK_INPUTS}
    files = {".claude-plugin/plugin.json": _json(manifest(versioned)),
             ".mcp.json": _json({"mcpServers": {SERVER: server_entry()}}),
             "hooks/hooks.json": _json({"hooks": hooks})}
    files.update(plugin_texts())
    return files


def marketplace() -> dict:
    """.claude-plugin/marketplace.json в корне репозитория: один плагин amemo из plugins/amemo."""
    return {"name": MARKETPLACE, "description": "amemo: shared memory with sourced claims, served by the amemo app "
                                                "on your computer.",
            "owner": {"name": "amemo", "url": HOMEPAGE},
            "plugins": [{"name": NAME, "source": f"./{REPO_PLUGIN}", "description": DESCRIPTION,
                         "homepage": HOMEPAGE, "license": "AGPL-3.0-only"}]}


def repo_files() -> dict[str, str]:
    """Файлы каталога в репозитории: путь от корня репозитория → текст."""
    files = {f"{REPO_PLUGIN}/{name}": text for name, text in plugin_files(versioned=False).items()}
    files[".claude-plugin/marketplace.json"] = _json(marketplace())
    return files


PLUGIN_PARTS = ("agents",)                  # agents/ИМЯ.md — помощник amemo:ИМЯ; команды и навыки — у сервера MCP


def plugin_texts() -> dict[str, str]:
    """Команды и помощники плагина (amemo/agents/plugin): путь в zip → текст."""
    root = resources.files("amemo") / "agents" / "plugin"
    files = {}
    for part in PLUGIN_PARTS:
        for item in sorted((root / part).iterdir(), key=lambda entry: entry.name):
            if item.name.endswith(".md"):
                files[f"{part}/{item.name}"] = item.read_text(encoding="utf-8")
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
    files = plugin_files()
    data = zip_bytes(files)
    report = PluginReport(path, dry_run, files=sorted(files))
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
                     f"The plugin reaches the amemo service on this computer at http://127.0.0.1:{DEFAULT_PORT}. "
                     f"Keep the amemo app running. Set {URL_VAR} if the service listens elsewhere. "
                     "Cloud sessions and claude.ai chat cannot reach it.",
                     "Check claude plugin list for the account plugin. Run amemo install claude-code --unless-synced "
                     "to keep a direct installation only when Claude Code needs one."]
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


def write_repo(root: Path) -> list[str]:
    """Записать каталог плагинов в репозиторий root; вернуть изменённые пути. Чужие файлы в plugins/amemo убираются."""
    changed = []
    wanted = repo_files()
    folder = root / REPO_PLUGIN
    if folder.exists():
        for path in sorted(folder.rglob("*")):
            rel = path.relative_to(root).as_posix()
            if path.is_file() and rel not in wanted:
                path.unlink()
                changed.append(rel)
    for rel, text in wanted.items():
        path = root / rel
        if not path.exists() or path.read_text(encoding="utf-8") != text:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8", newline="\n")
            changed.append(rel)
    return changed


if __name__ == "__main__":                       # python -m amemo.agents.cowork --write-repo
    import sys

    if sys.argv[1:] != ["--write-repo"]:
        sys.exit("usage: python -m amemo.agents.cowork --write-repo")
    for line in write_repo(Path(__file__).resolve().parents[2]):
        print(line)
