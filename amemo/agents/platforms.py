"""Платформы агентов для установщика (спецификация подпроекта 4, разд. 6.2): где лежат настройки и в каком формате.

Форматы сверены с документацией 09.11.2026; своего номера версии у них нет, поэтому версия — дата сверки
(FORMAT у каждой платформы). Расхождение с новой версией агента правится здесь, в одном месте.

Claude Code (https://code.claude.com/docs/en/mcp, …/hooks, …/skills, …/settings; Claude Code 2.1.283):
- MCP глобально — `claude mcp add --scope user --transport stdio --env K=V ИМЯ -- КОМАНДА …`; команда пишет
  в ~/.claude.json, ключ верхнего уровня mcpServers.ИМЯ = {type: stdio, command, args, env};
  проект — .mcp.json в корне ({"mcpServers": {…}}; Claude Code спрашивает одобрения проектных серверов);
- хуки — settings.json (~/.claude/settings.json, проект — .claude/settings.json): hooks.СОБЫТИЕ — список групп
  {matcher?, hooks: [{type: command, command, timeout}]}; timeout — секунды; команда идёт через оболочку;
- навыки — ~/.claude/skills/ИМЯ/SKILL.md и .claude/skills/ИМЯ/SKILL.md; frontmatter name, description;
- CLAUDE_CONFIG_DIR переносит ~/.claude, а с ним и .claude.json;
- Windows: оболочка хука — Git Bash, а без него PowerShell (поле shell — bash | powershell); форма exec —
  command (программа) и args (её аргументы) — идёт без оболочки и одинакова в обоих случаях: на Windows хук
  amemo ставится так. Домашняя папка — %USERPROFILE%.

Codex CLI (https://github.com/openai/codex, rust-v0.165.0: codex-rs/config/src/mcp_types.rs, hook_config.rs,
loader/README.md, ext/skills/src/host_roots.rs; https://developers.openai.com/codex/config-reference):
- MCP — таблица [mcp_servers.ИМЯ] в $CODEX_HOME/config.toml (по умолчанию ~/.codex): command, args, env
  (встроенная таблица); проект — .codex/config.toml, Codex читает его только у доверенного проекта;
- хуки — hooks.json рядом с config.toml ($CODEX_HOME/hooks.json, проект — .codex/hooks.json), формат как
  у Claude Code ({"hooks": {СОБЫТИЕ: [{matcher?, hooks: [{type: command, command, timeout}]}]}}); вывод
  SessionStart и UserPromptSubmit — hookSpecificOutput.additionalContext; формы exec нет: команда идёт через
  $SHELL -lc, а на Windows — через %COMSPEC% /C (cmd.exe; codex-rs/hooks/src/engine/command_runner.rs).
  PreCompact у Codex не превращает stdout в указания к сжатию, поэтому amemo его у Codex не ставит. Новые хуки
  Codex может попросить одобрить;
- инструкции — AGENTS.md ($CODEX_HOME/AGENTS.md, проект — AGENTS.md в корне);
- навыки — ~/.agents/skills/ИМЯ/SKILL.md ($CODEX_HOME/skills — устаревшее место), проект — .agents/skills;
- startup_timeout_sec — время на запуск сервера и список инструментов (по умолчанию 30 с,
  codex-rs/codex-mcp/src/rmcp_client.rs DEFAULT_STARTUP_TIMEOUT); amemo ставит CODEX_STARTUP с запасом на холодный
  запуск на Windows.

Программы, которым amemo пишет только сервер MCP (SERVER_AGENTS; сверено 15.12.2026, план
docs/superpowers/plans/2026-12-15-amemo-connections.md):
- Claude Desktop (https://modelcontextprotocol.io/docs/develop/connect-local-servers) — claude_desktop_config.json,
  mcpServers.ИМЯ = {command, args, env}, только команда. macOS — ~/Library/Application Support/Claude, Windows —
  %APPDATA%\\Claude или копия MSIX в %LOCALAPPDATA%\\Packages\\Claude_*\\LocalCache\\Roaming\\Claude.
  В Claude 20.5529 из Microsoft Store замечен переезд в %LOCALAPPDATA%\\Claude-Data\\<семейство строчными>:
  там настройки и rpm с плагинами, в прежней папке метка .user-data-left.<семейство>. Это не документировано.
  Под Linux приложения нет;
- Gemini CLI (github.com/google-gemini/gemini-cli docs/tools/mcp-server.md) — ~/.gemini/settings.json,
  mcpServers.ИМЯ = {httpUrl, headers} для Streamable HTTP;
- Cursor (cursor.com/docs, MCP) — ~/.cursor/mcp.json, mcpServers.ИМЯ = {url, headers};
- Kimi Code CLI (kimi.com/code/docs/en/kimi-code-cli/customization/mcp) — $KIMI_CODE_HOME/mcp.json (по умолчанию
  ~/.kimi-code), mcpServers.ИМЯ = {url, headers}; HTTP — способ по умолчанию.
Адресом подключаются к службе amemo этой машины (AMEMO_URL, иначе http://127.0.0.1:8767): программа без запуска
amemo по команде и без путей машины.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

import sys

from ..portable import WINDOWS, home as home_

CLAUDE_FORMAT = "claude-code/2026-11-09"
CODEX_FORMAT = "codex-cli/2026-11-09"
CLAUDE_DOCS = ("https://code.claude.com/docs/en/mcp", "https://code.claude.com/docs/en/hooks",
               "https://code.claude.com/docs/en/skills", "https://code.claude.com/docs/en/settings")
CODEX_DOCS = ("https://developers.openai.com/codex/config-reference", "https://github.com/openai/codex")

SERVER = "amemo"                                 # имя сервера MCP у агента
SKILLS = ("amemo-remember", "amemo-answer", "amemo-link", "amemo-link-review")
# навыки, которых больше нет (amemo-verify — до 0.1.0a19 включительно): установщик
# убирает копию, которую положил сам, — узнаёт её по sha256 текста
RETIRED_SKILLS = {"amemo-verify": ("b52770385df685fa14a0f37754e6425812a2a5ef7a150da97f6ab14da848797f",
                                   "82a42ed07e803a08f9f33d3f107cb64a6e8c38a8ed1e5a65de1ad47292c6b6c1")}
CODEX_STARTUP = 60                              # с; startup_timeout_sec у Codex
DESKTOP_FORMAT = "claude-desktop/2026-12-15"
SERVERS_FORMAT = "mcp-servers-json/2026-12-15"
HOOK_TIMEOUT = 5                                # с; бюджет хука 1,5 с (разд. 6.1) — запас на холодный запуск


@dataclass(frozen=True)
class Layout:
    """Файлы одной установки: None — у платформы этого нет (или не в этом месте)."""
    agent: str                      # claude-code | codex
    model: str                      # имя для AMEMO_AS_MODEL и model:… у amemo mcp
    format: str
    project: Path | None
    mcp_json: Path | None = None    # JSON с mcpServers (Claude Code)
    opencode_json: Path | None = None
    mcp_toml: Path | None = None    # config.toml с [mcp_servers.amemo] (Codex)
    hooks_json: Path | None = None  # settings.json (Claude Code) или hooks.json (Codex)
    hook_events: tuple[str, ...] = ()
    agents_md: Path | None = None
    skills: Path | None = None
    use_cli: bool = False           # MCP глобально — через `claude mcp add`, если команда есть
    hook_form: str = "sh"           # sh — строка для sh -c; exec — command и args без оболочки; cmd — для cmd.exe /C
    servers_json: Path | None = None  # JSON с mcpServers, который пишет сам amemo (Claude Desktop, Gemini, Cursor, Kimi)
    server_form: str = "stdio"      # stdio — {command, args, env}; url — {url, headers}; httpUrl — {httpUrl, headers}
    servers_seed: Path | None = None  # servers_json ещё нет: начать его с этого файла (Claude Desktop из MSIX)
    notes: tuple[str, ...] = ()     # объявления этой установки (автовыбор, ограничения формата)


AGENTS = ("claude-code", "codex", "opencode")
SERVER_AGENTS = ("claude-desktop", "gemini", "cursor", "kimi")      # только сервер MCP, глобально
ALL_AGENTS = AGENTS + SERVER_AGENTS


def system_name(system: str | None = None) -> str:
    """windows | darwin | linux — для путей программ; system задают тесты."""
    if system is not None:
        return system
    return "windows" if WINDOWS else "darwin" if sys.platform == "darwin" else "linux"


MSIX_FAMILY = "Claude_pzs8sxrjxfjjc"           # семейство пакета Claude из Microsoft Store (точное имя)
DESKTOP_CONFIG = "claude_desktop_config.json"


class Unclear(ValueError):
    """amemo не может сказать, какой файл настроек читает программа: ничего не пишется, строка говорит об этом."""


def desktop_data(env: Mapping[str, str], system: str | None = None) -> Path | None:
    """Новая папка приложения Claude из Microsoft Store. В ней могут быть только плагины."""
    if system_name(system) != "windows":
        return None
    local = Path(env.get("LOCALAPPDATA") or _home(env) / "AppData" / "Local")
    return local / "Claude-Data" / MSIX_FAMILY.lower()


def desktop_files(env: Mapping[str, str], system: str | None = None) -> tuple[Path | None, Path | None, Path | None]:
    """Обычный файл, копия MSIX и файл после переезда. Прежние нужны только при удалении."""
    system = system_name(system)
    home = _home(env)
    if system == "darwin":
        return home / "Library" / "Application Support" / "Claude" / DESKTOP_CONFIG, None, None
    data = desktop_data(env, system)
    if data is None:
        return None, None, None
    roaming = Path(env.get("APPDATA") or home / "AppData" / "Roaming")
    local = Path(env.get("LOCALAPPDATA") or home / "AppData" / "Local")
    plain = roaming / "Claude" / DESKTOP_CONFIG
    package = local / "Packages" / MSIX_FAMILY
    msix = package / "LocalCache" / "Roaming" / "Claude" / DESKTOP_CONFIG if package.is_dir() else None
    moved = (data / DESKTOP_CONFIG).is_file() or any(
        mark.is_file() for p in (msix, plain) if p is not None for mark in p.parent.glob(".user-data-left.*"))
    return plain, msix, data / DESKTOP_CONFIG if moved else None


def desktop_configs(env: Mapping[str, str], system: str | None = None) -> tuple[Path | None, Path | None]:
    """Файлы, которые может читать приложение: после переезда только новый, до него — обычный и копия MSIX."""
    plain, msix, moved = desktop_files(env, system)
    return (moved, None) if moved is not None else (plain, msix)


def _servers(path: Path) -> dict | None:
    """mcpServers файла без записи amemo; None — файла нет или он не читается (это скажет установщик)."""
    import json

    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        return None
    servers = data.get("mcpServers") if isinstance(data, dict) else None
    if not isinstance(servers, dict):
        return {}
    return {k: v for k, v in servers.items() if k != SERVER}


def desktop_target(env: Mapping[str, str], system: str | None = None) -> tuple[Path, Path | None]:
    """Файл, который читает Claude Desktop, и файл, с которого его начать (всегда None: копию не начинаем).

    После переезда в Claude-Data прежние файлы не сравниваются. До переезда приложение из пакета MSIX
    (https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes)
    читает и меняет настоящий файл в %APPDATA%, пока личной копии пакета нет; только когда копия есть, сначала
    открывается она. Поэтому:
    - macOS и Windows без пакета MSIX — обычный файл;
    - пакет MSIX_FAMILY есть, а личной копии нет — тоже обычный файл: новая копия заслонила бы его навсегда, и
      правки человека в нём приложение перестало бы видеть;
    - личная копия есть — она (её и читает приложение);
    - есть оба и mcpServers в них (кроме amemo) различаются — Unclear с обоими путями;
    - в Packages есть Claude_*, но не MSIX_FAMILY — Unclear: какой файл читает приложение, сказать нельзя.
    Linux — Unclear: приложения нет."""
    system = system_name(system)
    plain, msix, moved = desktop_files(env, system)
    if moved is not None:
        return moved, None
    if plain is None:
        raise Unclear("Claude Desktop has no Linux build: there is nothing to set up on this computer")
    if system == "windows" and msix is None:
        local = Path(env.get("LOCALAPPDATA") or _home(env) / "AppData" / "Local")
        others = sorted(p.name for p in (local / "Packages").glob("Claude_*")) if (local / "Packages").is_dir() else []
        if others:
            raise Unclear(f"found the Claude package {', '.join(others)}, not {MSIX_FAMILY}: amemo cannot tell which "
                          f"settings file Claude Desktop reads, so it writes nothing")
    if msix is None:
        return plain, None
    if not msix.exists():
        return plain, None
    if plain.exists():
        mine, theirs = _servers(msix), _servers(plain)
        if mine is not None and theirs is not None and mine != theirs:
            raise Unclear(f"Claude Desktop has two settings files with different MCP servers: {msix} (the one the "
                          f"Store app reads) and {plain}. Make them the same, then connect again")
    return msix, None


def desktop_config(env: Mapping[str, str], system: str | None = None) -> Path | None:
    """Файл, который читает Claude Desktop (desktop_target), или None, если сказать нельзя."""
    try:
        return desktop_target(env, system)[0]
    except Unclear:
        return None


def _home(env: Mapping[str, str]) -> Path:
    return home_(env)


def layout(agent: str, env: Mapping[str, str], project: Path | None = None, *,
           windows: bool | None = None, system: str | None = None) -> Layout:
    """Где и что ставить агенту agent глобально или в проект project; windows — форма хуков для Windows (None —
    по этой машине, WINDOWS)."""
    home = _home(env)
    windows = WINDOWS if windows is None else windows
    if agent == "claude-code":
        form = "exec" if windows else "sh"
        if project is not None:
            return Layout(agent, "claude-code", CLAUDE_FORMAT, project, mcp_json=project / ".mcp.json",
                          hooks_json=project / ".claude" / "settings.json",
                          hook_events=("SessionStart", "UserPromptSubmit", "PreCompact", "Stop"),
                          skills=project / ".claude" / "skills", hook_form=form,
                          notes=("Claude Code will request approval for the amemo server in the project's .mcp.json.",))
        notes = ()
        config_dir = env.get("CLAUDE_CONFIG_DIR", "").strip()
        if config_dir:
            base = Path(config_dir).expanduser()
            user_json = base / ".claude.json"
            notes = (f"CLAUDE_CONFIG_DIR sets the Claude Code settings directory to {base}.",)
        else:
            base, user_json = home / ".claude", home / ".claude.json"
        return Layout(agent, "claude-code", CLAUDE_FORMAT, None, mcp_json=user_json,
                      hooks_json=base / "settings.json",
                      hook_events=("SessionStart", "UserPromptSubmit", "PreCompact", "Stop"),
                      skills=base / "skills", use_cli=True, hook_form=form, notes=notes)
    if agent == "opencode":
        base = (Path(env["OPENCODE_CONFIG_DIR"]) if env.get("OPENCODE_CONFIG_DIR") else
                Path(env.get("XDG_CONFIG_HOME") or home / ".config") / "opencode")
        if project is not None:
            base = project / ".opencode"
        return Layout(agent, "opencode", "opencode/2", project, opencode_json=base / "opencode.json",
                      skills=base / "skills")
    if agent == "codex":
        events = ("SessionStart", "UserPromptSubmit")
        form = "cmd" if windows else "sh"
        if project is not None:
            return Layout(agent, "codex", CODEX_FORMAT, project, mcp_toml=project / ".codex" / "config.toml",
                          hooks_json=project / ".codex" / "hooks.json", hook_events=events, hook_form=form,
                          agents_md=project / "AGENTS.md", skills=project / ".agents" / "skills",
                          notes=("Mark this project as trusted in Codex to load .codex/config.toml and .codex/hooks.json.",
                                 "Codex may ask you to approve new hooks.",))
        codex_home = env.get("CODEX_HOME", "").strip()
        base = Path(codex_home).expanduser() if codex_home else home / ".codex"
        notes = (f"CODEX_HOME sets the Codex settings directory to {base}.",) if codex_home else ()
        return Layout(agent, "codex", CODEX_FORMAT, None, mcp_toml=base / "config.toml",
                      hooks_json=base / "hooks.json", hook_events=events, agents_md=base / "AGENTS.md",
                      skills=home / ".agents" / "skills", hook_form=form,
                      notes=notes + ("Codex may ask you to approve new hooks.",))
    if agent in SERVER_AGENTS:
        if project is not None:
            raise ValueError(f"{agent} has no project settings: install it without --project")
        if agent == "claude-desktop":
            path, seed = desktop_target(env, system)
            return Layout(agent, "claude-desktop", DESKTOP_FORMAT, None, servers_json=path, server_form="stdio",
                          servers_seed=seed,
                          notes=("Quit and start Claude Desktop again to load the amemo server.",))
        if agent == "gemini":
            return Layout(agent, "gemini", SERVERS_FORMAT, None, servers_json=home / ".gemini" / "settings.json",
                          server_form="httpUrl", notes=(SERVICE_NOTE,))
        if agent == "cursor":
            return Layout(agent, "cursor", SERVERS_FORMAT, None, servers_json=home / ".cursor" / "mcp.json",
                          server_form="url", notes=(SERVICE_NOTE,))
        kimi_home = env.get("KIMI_CODE_HOME", "").strip()
        base = Path(kimi_home).expanduser() if kimi_home else home / ".kimi-code"
        return Layout(agent, "kimi", SERVERS_FORMAT, None, servers_json=base / "mcp.json", server_form="url",
                      notes=(SERVICE_NOTE,))
    raise ValueError(f"the agent {agent!r} is not supported: allowed are {', '.join(ALL_AGENTS)}")


SERVICE_NOTE = "The program reaches the amemo service on this computer. Keep the amemo app running."
