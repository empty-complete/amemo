"""Экран «Подключения» и «Подключить всё» (спецификация 2026-12-15: части 1 и 2, изменение вечера п. 1 и 6, мастер).

Одна строка на программу (PROGRAMS): найдена ли она на машине, чем подключена (плагин, прямая установка, команда,
адрес), состояние, версии, когда последний раз обращалась к amemo (amemo/agents/seen.py) и что можно сделать.
Тексты для человека строит интерфейс по кодам (state, problems, reason); здесь — только коды и пояснения ошибок.

Состояния (STATES): connected — подключена; not_connected — найдена, не подключена; old_version — подключена
плагином старой обвязки; never_called — настроена, но ни разу не обращалась; broken — настройки программы не читаются;
not_installed — программы на машине нет; unavailable — подключить нельзя (облачный чат без доступа из облака или
программа без MCP), с причиной; manual_entry — файл настроек с комментариями: amemo его не правит, paste — запись,
которую человек вставит сам.

Особые случаи (problems): several_plugins — в аккаунте Claude несколько плагинов amemo; old_account — там один, но
старый: удаляет его человек, amemo в аккаунт не пишет; plugin_and_direct — плагин и прямая установка сразу;
two_servers — в config.toml Codex второе описание amemo вне блока.

connect(program) — подключить лучшим способом (таблица в docs/superpowers/plans/2026-12-15-amemo-connections.md):
Claude Code — плагин amemo@amemo из каталога в репозитории amemo с автообновлением (`claude plugin marketplace add`,
`claude plugin install`, autoUpdate в extraKnownMarketplaces), стоит старый — `claude plugin update`; прямая установка
тогда снимается; без команды claude —
прямая установка. Приложение Claude — zip плагина (загружает человек: один оставшийся шаг). Остальные — установщик
amemo/agents/install.py. connect_all() — все найденные и не подключённые.

check(program) — настоящий вызов так, как его делает программа: её команда MCP (stdio) или адрес службы; initialize
и один amemo_search; итог — reason: ok | service_down | not_configured | old_version | failed.
"""
from __future__ import annotations

import json
import os
import contextlib
import re
from contextlib import contextmanager
import shutil
import subprocess
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Mapping

from .. import __version__
from ..portable import home as home_, try_file_lock
from . import cowork, install, platforms, seen

STATES = ("connected", "not_connected", "old_version", "never_called", "broken", "manual_entry", "not_installed",
          "unavailable")
CHECK_TIMEOUT = 30.0                 # с на initialize и поиск
CLI_TIMEOUT = 120                    # с на `claude plugin …` (клонирует каталог)


@dataclass(frozen=True)
class Program:
    id: str
    name: str
    kind: str                        # agent — программа на этой машине; cloud — облачный чат
    commands: tuple[str, ...] = ()   # имена программ в PATH, по которым она находится
    dirs: tuple[str, ...] = ()       # папки от HOME, по которым она находится
    agents: tuple[str, ...] = ()     # model:… в журнале обращений
    reason: str | None = None        # у unavailable: needs_cloud | no_mcp


PROGRAMS = (
    Program("claude-code", "Claude Code", "agent", ("claude",), (".claude",), ("model:claude-code", "model:cowork")),
    Program("claude-app", "Claude", "agent", (), (), ("model:cowork",)),
    Program("claude-desktop", "Claude Desktop", "agent", (), (), ("model:claude-desktop",)),
    Program("codex", "Codex", "agent", ("codex",), (".codex",), ("model:codex",)),
    Program("gemini", "Gemini CLI", "agent", ("gemini",), (".gemini",), ("model:gemini",)),
    Program("cursor", "Cursor", "agent", ("cursor",), (".cursor",), ("model:cursor",)),
    # by its own folder only: the older MoonshotAI kimi-cli also installs a `kimi` command and reads another file
    Program("kimi", "Kimi Code", "agent", (), (".kimi-code",), ("model:kimi",)),
    Program("opencode", "OpenCode", "agent", ("opencode",), (".config/opencode",), ("model:opencode",)),
    Program("chatgpt", "ChatGPT", "cloud", reason="needs_cloud"),
    Program("claude-web", "Claude (claude.ai)", "cloud", reason="needs_cloud"),
    Program("alice", "Алиса AI", "cloud", reason="needs_cloud"),
    Program("kimi-chat", "Kimi", "cloud", reason="no_mcp"),
    Program("gigachat", "GigaChat", "cloud", reason="no_mcp"),
)
BY_ID = {p.id: p for p in PROGRAMS}
AUTO = ("claude-code", "claude-desktop", "codex", "gemini", "cursor", "kimi", "opencode")   # «Подключить всё» сам


@dataclass
class Row:
    id: str
    name: str
    kind: str
    installed: bool
    state: str
    way: str | None = None                       # plugin | direct | command | address | upload
    problems: list[str] = field(default_factory=list)
    detail: str | None = None                    # пояснение ошибки настроек (англ.)
    plugin_version: str | None = None
    plugin_api: int | None = None
    amemo_version: str = __version__
    last_seen: str | None = None
    # connect | fix | update_plugin | plugin_zip | switch_plugin | check | disconnect
    actions: list[str] = field(default_factory=list)
    reason: str | None = None
    conflict: dict | None = None                 # two_servers: {theirs, ours} — both texts for the confirmation
    paste: str | None = None                     # manual_entry: the entry the person adds to the file by hand
    write: bool | None = None                    # облачный чат с доступом: и пишет (true) или только читает

    def to_json(self) -> dict:
        return asdict(self)


# --- что стоит на машине ---

def _which(name: str, env: Mapping[str, str]) -> str | None:
    return shutil.which(name, path=env.get("PATH"))


def _found(program: Program, env: Mapping[str, str]) -> bool:
    home = home_(env)
    if program.id == "claude-desktop":
        plain, msix = platforms.desktop_configs(env)
        return bool(msix is not None or (plain is not None and plain.parent.is_dir()))
    if program.id == "kimi":                      # its folder: KIMI_CODE_HOME, else ~/.kimi-code (platforms.layout)
        folder = (env.get("KIMI_CODE_HOME") or "").strip()
        return (Path(folder).expanduser() if folder else home / ".kimi-code").is_dir()
    if program.id == "claude-app":
        plain, msix = platforms.desktop_configs(env)
        return bool(msix is not None or (plain is not None and plain.parent.is_dir()) or account_plugins(env))
    return any(_which(c, env) for c in program.commands) or any((home / d).is_dir() for d in program.dirs)


def _plugin_info(root: Path) -> dict | None:
    """Папка плагина amemo: версия из plugin.json, версия обвязки из .mcp.json (заголовок X-Amemo-Plugin; без него —
    1, плагин до тонкого)."""
    try:
        manifest = json.loads((root / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
        if manifest.get("name") != cowork.NAME:
            return None
        server = json.loads((root / ".mcp.json").read_text(encoding="utf-8"))["mcpServers"][platforms.SERVER]
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None
    headers = server.get("headers") if isinstance(server, dict) else None
    api = seen.plugin_api(str((headers or {}).get(cowork.PLUGIN_HEADER, ""))) or 1
    return {"path": str(root), "version": manifest.get("version"), "api": api,
            "by_url": isinstance(server, dict) and "url" in server}


def account_plugins(env: Mapping[str, str]) -> list[dict]:
    """Плагины amemo из аккаунта Claude, которые Claude синхронизировал на эту машину:
    ~/.claude/plugins/synced/<id>/amemo, amemo~g2, … (у каждого .claude-plugin/plugin.json)."""
    base = home_(env) / ".claude" / "plugins" / "synced"
    found = []
    try:
        folders = sorted(base.glob(f"*/{cowork.NAME}*"))
    except OSError:
        return []
    for folder in folders:
        if folder.is_dir() and (folder.name == cowork.NAME or folder.name.startswith(f"{cowork.NAME}~")):
            info = _plugin_info(folder)
            if info is not None:
                found.append(info)
    return found


def forget_plugins() -> None:
    """Забыть прочитанный список плагинов Claude Code (после установки он другой)."""
    _PLUGINS.clear()


_PLUGINS: dict = {}


PLUGINS_FOR = 60.0                    # с: список плагинов Claude Code читается не чаще (это запуск программы)


def claude_plugins(env: Mapping[str, str]) -> list[dict] | None:
    """Включённые плагины amemo в Claude Code (`claude plugin list --json`); None — команды claude нет. Ответ
    помнится PLUGINS_FOR секунд (GET /connections зовут часто, а claude отвечает до минуты); connect его забывает."""
    claude = _which("claude", env)
    if claude is None:
        return None
    import time

    key = (claude, env.get("HOME"), env.get("CLAUDE_CONFIG_DIR"))
    cached = _PLUGINS.get(key)
    if cached is not None and time.monotonic() - cached[0] < PLUGINS_FOR:
        return [dict(p) for p in cached[1]]
    found = _list_plugins(claude, env)
    _PLUGINS[key] = (time.monotonic(), found)
    return [dict(p) for p in found]


SYNCED = f"{cowork.NAME}@synced"      # в списке плагинов Claude Code — копия из аккаунта claude.ai


def loaded_plugins(plugins: list[dict]) -> list[dict]:
    """Из включённых плагинов amemo — те, что Claude Code загружает. Копия из аккаунта в споре имён последняя: рядом с
    плагином того же имени из каталога она не загружается (code.claude.com/docs/en/plugins/loading, Name conflicts),
    и её версия — не беда Claude Code."""
    return [p for p in plugins if p.get("id") != SYNCED] or plugins


def _old(plugin: dict) -> bool:
    return (plugin.get("api") or 1) < cowork.MIN_PLUGIN_API


def _own(plugins: list[dict] | None) -> dict | None:
    """amemo@amemo — плагин из каталога amemo: его amemo ставит и обновляет."""
    return next((p for p in plugins or [] if p.get("id") == cowork.MARKETPLACE_ID), None)


def _judged(plugins: list[dict] | None) -> dict | None:
    """Плагин, по которому судят о Claude Code: свой, иначе самый новый из загружаемых."""
    found = loaded_plugins(plugins or [])
    return _own(found) or max(found, key=lambda p: p.get("api") or 1, default=None)


def _list_plugins(claude: str, env: Mapping[str, str]) -> list[dict]:
    try:
        done = subprocess.run([claude, "plugin", "list", "--json"], env=dict(env), capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=install.CLAUDE_TIMEOUT,
                              stdin=subprocess.DEVNULL)
        items = json.loads(done.stdout) if done.returncode == 0 else []
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return []
    found = []
    for item in items if isinstance(items, list) else []:
        if isinstance(item, dict) and str(item.get("id", "")).startswith(f"{cowork.NAME}@") and item.get("enabled"):
            info = _plugin_info(Path(str(item.get("installPath") or ""))) or {"version": item.get("version"), "api": 1}
            found.append({**info, "id": item["id"]})
    return found


CLAUDE_CODE_CLIENT = "claude-code"      # clientInfo.name of Claude Code (the Claude app sends another name)


def _belongs(program: Program, entry_key: str) -> bool:
    """Строка журнала (агент@клиент) — этой программы. Один плагин (model:cowork) в Claude Code и в приложении Claude
    различается именем клиента MCP: claude-code — Claude Code, иное или без имени — приложение."""
    agent, _, client = entry_key.partition("@")
    if agent not in program.agents:
        return False
    if agent == f"model:{cowork.MODEL}":
        is_code = client.startswith(CLAUDE_CODE_CLIENT)
        return is_code if program.id == "claude-code" else not is_code
    return True


def _last_seen(program: Program, log: dict[str, dict]) -> tuple[str | None, int | None]:
    best, api = None, None
    for entry_key, entry in log.items():
        if not isinstance(entry, dict) or not _belongs(program, entry_key):
            continue
        at = entry.get("at")
        if isinstance(at, str) and (best is None or at > best):
            best, api = at, entry.get("plugin")
    return best, api


# --- строки ---

def rows(env: Mapping[str, str], state_dir: Path | None = None) -> list[Row]:
    log = seen.read(state_dir) if state_dir is not None else {}
    out = [row(program, env, log) for program in PROGRAMS]
    by = {r.id: r for r in out}
    desktop, app = by.get("claude-desktop"), by.get("claude-app")
    # Claude Desktop and the Claude app are one application on macOS and Windows: a config amemo and an account
    # plugin amemo give the same chat two amemo servers
    if desktop and app and desktop.way in ("command", "manual") and desktop.state not in ("not_connected", "broken") \
            and app.plugin_version is not None:
        for r in (desktop, app):
            r.problems.append("desktop_and_app")
    return out


# облачный чат → имена, на которые он возвращает вход OAuth (адрес возврата выдачи); только для состояния строки
CLOUD_HOSTS = {"chatgpt": ("chatgpt.com", "openai.com"), "claude-web": ("claude.ai", "claude.com"),
               "alice": ("yandex.ru", "yandex.com", "yandex.net", "ya.ru")}


def with_cloud(programs: list[dict], on: bool, grants: list[dict], *, enabled: bool = False) -> list[dict]:
    """Строки облачных чатов по настоящему доступу из облака (аудит G5): выключен — unavailable (needs_cloud);
    включён, но адрес ещё не готов (enabled без on) — unavailable (address_wait); готов — not_connected, пока нет
    выдачи на имя этого чата, с ней — connected, пишет ли он (write) и время последнего обращения. Строки других
    программ не меняются."""
    for p in programs:
        hosts = CLOUD_HOSTS.get(p["id"])
        if not hosts or not (on or enabled):
            continue
        if not on:
            p.update(reason="address_wait")
            continue
        mine = [g for g in grants if any(g["redirect_host"] == h or g["redirect_host"].endswith(f".{h}")
                                         for h in hosts)]
        used = [g["last_used_at"] for g in mine if g.get("last_used_at")]
        p.update(state="connected" if mine else "not_connected", reason=None, way="address",
                 last_seen=max(used) if used else None, write=any(g["write"] for g in mine) if mine else None)
    return programs


def row(program: Program, env: Mapping[str, str], log: dict[str, dict] | None = None) -> Row:
    log = log or {}
    if program.kind == "cloud":
        return Row(program.id, program.name, program.kind, True, "unavailable", reason=program.reason)
    installed = _found(program, env)
    last, api_seen = _last_seen(program, log)
    out = Row(program.id, program.name, program.kind, installed, "not_installed", last_seen=last)
    if not installed:
        return out
    if program.id == "claude-app":
        return _account_row(out, env)
    if program.id == "claude-code":
        return _claude_code_row(out, env)
    return _installer_row(out, program.id, env)


def _settle(out: Row, configured: bool) -> Row:
    """Состояние настроенной программы: обращалась — connected, нет — never_called; «Проверить» есть всегда."""
    if out.state in ("broken", "old_version"):
        pass
    elif configured:
        out.state = "connected" if out.last_seen else "never_called"
    else:
        out.state = "not_connected"
        out.actions.insert(0, "connect")
    if configured:
        out.actions.append("check")
        if out.id in AUTO:                       # «Отключить»: убрать то, что amemo записал в настройки программы
            out.actions.append("disconnect")
    return out


def _installer_row(out: Row, agent: str, env: Mapping[str, str]) -> Row:
    try:
        platforms.layout(agent, env)
    except platforms.Unclear as e:              # amemo cannot tell which file the program reads: it writes nothing
        out.state, out.detail = "broken", str(e)
        return out
    lay = platforms.layout(agent, env)
    if lay.servers_json is not None:
        try:
            install._load_json(lay.servers_json, install._read(lay.servers_json))
        except install.ManualEntry as e:        # a file with comments: the person adds the entry by hand
            command, _ = install.amemo_command(env)
            entry = install.server_entry(lay.server_form, command, lay.model, env)
            out.state, out.detail = "manual_entry", str(e)
            out.paste = '"amemo": ' + json.dumps(entry, ensure_ascii=False, indent=2)
            return out
        except install.InstallError:
            pass                                # inspect names it below
    try:
        found = install.inspect(agent, env)
    except (OSError, install.InstallError) as e:
        out.state, out.detail = "broken", str(e)
        out.actions.append("fix")
        return out
    manual = False
    if agent == "codex":
        manual = _codex_tables(out, env)
    elif found is not None:
        lay = platforms.layout(agent, env)
        if lay.servers_json is not None:
            try:
                current = (install._load_json(lay.servers_json, install._read(lay.servers_json)).get("mcpServers")
                           or {}).get(platforms.SERVER)
            except install.InstallError:
                current = None
            manual = current is not None and not install.ours_entry(current, lay.server_form, lay.model, env)
    if found is not None and found.status == "fail":
        out.state, out.detail = "broken", found.detail
        out.actions.append("fix")
    elif found is not None and found.status == "warn":
        out.detail = found.detail
        out.actions.append("fix")
    if "two_servers" in out.problems and "fix" not in out.actions:
        out.actions.append("fix")
    if manual and "two_servers" not in out.problems:
        out.way = "manual"                        # the person's own description: amemo does not touch it
        out.actions = [a for a in out.actions if a != "fix"]   # amemo does not fix what the person wrote
        return _settle(out, True)
    out.way = "address" if agent in ("gemini", "cursor", "kimi") else "command"
    return _settle(out, found is not None)


def shown_hash(text: str) -> str:
    """Отпечаток текста, который человек видел перед заменой: замена идёт, только если в файле всё ещё он."""
    import hashlib

    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


def _codex_tables(out: Row, env: Mapping[str, str]) -> bool:
    """Описания amemo в config.toml Codex вне блока amemo. Одно, и файл читается, — подключение человека (way manual,
    True). Рядом с блоком amemo или два своих — two_servers: файл не читается, Codex не запустится; conflict несёт оба
    текста для подтверждения замены."""
    lay = platforms.layout("codex", env)
    try:
        text = install._read(lay.mcp_toml) if lay.mcp_toml else None
    except install.InstallError:
        return False
    spans = install.outside_tables(text)
    if not spans or text is None:
        return False
    block = install._block_re(install._TOML_BEGIN, install._TOML_END).search(text)
    try:
        install.tomllib.loads(text)
        parses = True
    except install.tomllib.TOMLDecodeError:
        parses = False
    if block is None and parses:
        return True
    out.problems.append("two_servers")
    command, _ = install.amemo_command(env)
    theirs = "".join(text[a:b] for a, b in spans).strip()
    out.conflict = {"theirs": theirs, "ours": install.toml_body(install.mcp_entry(command, lay.model)).strip(),
                    "hash": shown_hash(theirs)}
    return False


def _claude_code_row(out: Row, env: Mapping[str, str]) -> Row:
    try:
        other = other_marketplace(install._load_json(_claude_settings(env), install._read(_claude_settings(env))))
    except install.InstallError:
        other = None
    if other is not None:                         # the person's own marketplace source for amemo: kept, shown
        out.problems.append("other_marketplace")
        out.detail = f"extraKnownMarketplaces.amemo: {json.dumps(other, ensure_ascii=False)}"
    plugins = claude_plugins(env) or []
    try:
        direct = install.inspect("claude-code", env)
    except (OSError, install.InstallError):
        direct = None
    if len({p.get("id") for p in loaded_plugins(plugins)}) > 1:
        out.problems.append("several_plugins")
    if plugins and direct is not None:
        out.problems.append("plugin_and_direct")
        out.actions.append("fix")
    judged = _judged(plugins)
    if judged is not None:
        out.way, out.plugin_version, out.plugin_api = "plugin", judged.get("version"), judged.get("api")
        if _old(judged):
            out.state = "old_version"
            out.actions.append("update_plugin")
        return _settle(out, True)
    if direct is not None:
        out.way = "direct"
        if direct.status == "fail":
            out.state, out.detail = "broken", direct.detail
            out.actions.append("fix")
        # a working direct installation is connected: moving to the plugin is the person's choice (the plugin has no
        # PreCompact hint and needs GitHub), a separate row action, never part of «Connect all»
        if release_ref():                     # no release branch yet: the switch could only fail
            out.actions.append("switch_plugin")
        return _settle(out, True)
    return _settle(out, False)


def _account_row(out: Row, env: Mapping[str, str]) -> Row:
    """Плагин в аккаунте Claude. Старый удаляет только человек: новый zip рядом с ним стал бы вторым плагином
    (amemo~g2), поэтому собирать его предлагается, когда плагина в аккаунте нет."""
    plugins = account_plugins(env)
    out.way = "upload"
    if len(plugins) > 1:
        out.problems.append("several_plugins")
    if not plugins:
        out.state = "not_connected"
        out.actions.append("plugin_zip")
        return out
    newest = max(plugins, key=lambda p: (p.get("api") or 1, str(p.get("version") or "")))
    out.plugin_version, out.plugin_api = newest.get("version"), newest.get("api")
    if any(_old(p) for p in plugins):
        out.state = "old_version"
        if len(plugins) == 1:
            out.problems.append("old_account")
        return out                               # проверка сказала бы то же самое: кнопки, которая поможет, здесь нет
    return _settle(out, True)


# --- мастер подключения (решение владельца 15 декабря) ---

WIZARD = 1                                       # версия мастера: новая — мастер показывается ещё раз
WIZARD_FILE = "connections-wizard.json"


def wizard_due(state_dir: Path | None) -> bool:
    """Мастер показывается при первом запуске и один раз после обновления до версии, где он появился (или новее).
    Мастер, отмеченный тихо (интерфейсу нечего было предложить: ни программы, ни доступа из облака), снова
    предлагается один раз после обновления amemo: новая версия может найти больше."""
    if state_dir is None:
        return False
    try:
        data = json.loads((Path(state_dir) / WIZARD_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return True
    if not isinstance(data, dict) or not isinstance(data.get("wizard"), int) or data["wizard"] < WIZARD:
        return True
    return bool(data.get("quiet")) and data.get("amemo") != __version__


def wizard_done(state_dir: Path, steps: Mapping[str, str] | None = None) -> None:
    """Мастер пройден (каждый шаг принят или пропущен) или, без шагов, тихо отмечен как увиденный: сам больше не
    показывается в этой версии amemo; открывается из «Подключений»."""
    folder = Path(state_dir)
    folder.mkdir(parents=True, exist_ok=True)
    answers = {str(k): str(v) for k, v in (steps or {}).items() if v in ("accepted", "skipped")}
    body = {"wizard": WIZARD, "amemo": __version__, "quiet": not answers,
            "at": datetime.now().astimezone().isoformat(timespec="seconds"), "steps": answers}
    install.write_atomic(folder / WIZARD_FILE, json.dumps(body, ensure_ascii=False) + "\n", 0o600)


# --- подключение ---

@dataclass
class Result:
    program: str
    ok: bool
    changed: bool = False
    left: str | None = None                      # один оставшийся шаг: upload_plugin | restart | decide (решение человека)
    error: str | None = None
    notes: list[str] = field(default_factory=list)

    def to_json(self) -> dict:
        return asdict(self)


def _run(argv: list[str], env: Mapping[str, str]) -> tuple[int, str]:
    try:
        done = subprocess.run(argv, env=dict(env), capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=CLI_TIMEOUT, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, str(e)
    return done.returncode, (done.stderr or done.stdout or "").strip()


def _run_all(env: Mapping[str, str], *commands: list[str]) -> list[str]:
    """Команды claude по очереди; ответ — отказы. Успех вызывающий судит по списку плагинов."""
    errors = []
    for argv in commands:
        code, text = _run(argv, env)
        if code != 0:
            errors.append(f"{' '.join(argv[1:4])}: {text}".strip())
    return errors


OUR_SOURCE = {"source": "github", "repo": cowork.MARKETPLACE_REPO, "ref": cowork.MARKETPLACE_REF}
REF_CHECK_TIMEOUT = 5.0                 # с на вопрос «есть ли ветка выпуска плагина»
REF_CACHE_FOR = 3600.0                  # с: ответ помнится час
REF_FIRST_TIMEOUT = 1.0                 # с: первый вопрос с экрана, когда ответа ещё нет
_REF: dict = {}


def _ask_release_ref(timeout: float) -> bool:
    url = f"https://api.github.com/repos/{cowork.MARKETPLACE_REPO}/git/ref/heads/{cowork.MARKETPLACE_REF}"
    request = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json",
                                                   "User-Agent": "amemo-connections"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:    # noqa: S310 — fixed URL
            return response.status == 200
    except (urllib.error.URLError, OSError, ValueError):
        return False


def _remember_ref(found: bool) -> bool:
    import time

    _REF["ref"] = (time.monotonic(), found)
    _REF.pop("refreshing", None)
    return found


def release_ref(*, fresh: bool = False) -> bool:
    """Есть ли ветка выпуска плагина (cowork.MARKETPLACE_REF) в репозитории (GitHub API). Нет ветки, нет сети или ответ
    непонятен — False: переход на плагин не предлагается и не пробуется (иначе каждое нажатие ждало бы неудачного
    клонирования до двух минут).

    Экран «Подключения» не ждёт сети: ответ — из памяти сразу, устаревший (старше часа) обновляется в фоне; памяти
    нет — один вопрос не дольше REF_FIRST_TIMEOUT. fresh — перед самой установкой плагина: спросить сейчас, с
    обычным пределом REF_CHECK_TIMEOUT."""
    import threading
    import time

    if fresh:
        return _remember_ref(_ask_release_ref(REF_CHECK_TIMEOUT))
    cached = _REF.get("ref")
    if cached is None:
        return _remember_ref(_ask_release_ref(REF_FIRST_TIMEOUT))
    if time.monotonic() - cached[0] >= REF_CACHE_FOR and not _REF.get("refreshing"):
        _REF["refreshing"] = True
        threading.Thread(target=lambda: _remember_ref(_ask_release_ref(REF_CHECK_TIMEOUT)), daemon=True,
                         name="amemo-release-ref").start()
    return cached[1]


def other_marketplace(data: dict) -> dict | None:
    """Источник каталога amemo в настройках, который amemo не писал (свой каталог для разработки, форк); None — нет
    или наш (тот же репозиторий)."""
    known = data.get("extraKnownMarketplaces")
    entry = known.get(cowork.MARKETPLACE) if isinstance(known, dict) else None
    source = entry.get("source") if isinstance(entry, dict) else None
    if source is None:
        return None
    if isinstance(source, dict) and source.get("source") == "github" and source.get("repo") == cowork.MARKETPLACE_REPO:
        return None
    return source if isinstance(source, dict) else {"source": source}


def _ours_without_ref(data: dict) -> bool:
    known = data.get("extraKnownMarketplaces")
    entry = known.get(cowork.MARKETPLACE) if isinstance(known, dict) else None
    source = entry.get("source") if isinstance(entry, dict) else None
    return isinstance(source, dict) and source.get("repo") == cowork.MARKETPLACE_REPO and not source.get("ref")


def marketplace_settings(data: dict) -> dict:
    """~/.claude/settings.json с каталогом amemo: источник — ветка выпуска (OUR_SOURCE), автообновление включено, если
    человек сам его не задал (у сторонних каталогов оно выключено по умолчанию, а marketplace.json включить его не
    может). Чужой источник каталога amemo не меняется."""
    data = json.loads(json.dumps(data))
    if other_marketplace(data) is not None:
        return data
    known = data.get("extraKnownMarketplaces")
    if known is None:
        known = data["extraKnownMarketplaces"] = {}
    if not isinstance(known, dict):
        raise install.InstallError("extraKnownMarketplaces is not a JSON object")
    entry = known.get(cowork.MARKETPLACE)
    entry = dict(entry) if isinstance(entry, dict) else {}
    entry["source"] = dict(OUR_SOURCE)
    if not isinstance(entry.get("autoUpdate"), bool):       # the person's own choice stays
        entry["autoUpdate"] = True
    known[cowork.MARKETPLACE] = entry
    return data


def _claude_settings(env: Mapping[str, str]) -> Path:
    lay = platforms.layout("claude-code", env)
    return lay.hooks_json                                    # ~/.claude/settings.json (или CLAUDE_CONFIG_DIR)


def connect_claude_code(env: Mapping[str, str], *, dry_run: bool = False) -> Result:
    """Плагин amemo@amemo из каталога (ветка выпуска) с автообновлением; стоит старый — он обновляется; прямая установка
    снимается. Успех — новый плагин в `claude plugin list --json`, а не текст ответа; только после него пишется
    settings.json. Плагин не встал (нет сети, нет ветки выпуска) — ничего из каталога не остаётся, а если прямой
    установки нет, ставится она. changed — изменилось ли что-нибудь на самом деле."""
    claude = _which("claude", env)
    if claude is None:
        report = install.install("claude-code", env, dry_run=dry_run)
        return Result("claude-code", True, bool(report.changes or report.commands),
                      notes=["claude is missing from PATH: amemo used the direct installation."])
    path = _claude_settings(env)
    plugins = claude_plugins(env)
    own = _own(plugins)
    change = install._json_change(path, marketplace_settings, 0o600, removing=False)
    if dry_run:
        return Result("claude-code", True, own is None or _old(own) or change is not None or
                      install.inspect("claude-code", env) is not None)
    errors, changed = [], False
    if own is not None and _old(own):
        errors = _run_all(env, [claude, "plugin", "marketplace", "update", cowork.MARKETPLACE],
                          [claude, "plugin", "update", cowork.MARKETPLACE_ID, "--scope", "user"])
        forget_plugins()
        own = _own(claude_plugins(env))
        if own is None or _old(own):
            reason = "; ".join(errors) or "Claude Code keeps the old one"
            return Result("claude-code", False, error=f"the plugin did not update ({reason})")
        changed = True
    elif own is None and not release_ref(fresh=True):
        errors.append(f"the release branch {cowork.MARKETPLACE_REF} does not exist yet")
    elif own is None:
        if change is not None and _ours_without_ref(install._load_json(path, install._read(path))):
            install._apply(change)            # an earlier build wrote no ref: Claude Code refuses #ref until it has one
            change = None
        errors = _run_all(env, [claude, "plugin", "marketplace", "add",
                                f"{cowork.MARKETPLACE_REPO}#{cowork.MARKETPLACE_REF}", "--scope", "user"],
                          [claude, "plugin", "install", cowork.MARKETPLACE_ID, "--scope", "user"])
        forget_plugins()
        own = _own(claude_plugins(env))
        changed = own is not None
    if own is None:
        reason = "; ".join(errors) or "the plugin is not in claude plugin list"
        if install.inspect("claude-code", env) is not None:
            return Result("claude-code", False, error=f"the plugin did not install ({reason}); the direct installation "
                                                      f"stays")
        if plugins:                           # копия из аккаунта загружена: прямая рядом с ней — amemo дважды
            return Result("claude-code", False, error=f"the plugin did not install ({reason})")
        report = install.install("claude-code", env)
        return Result("claude-code", True, bool(report.changes or report.commands),
                      notes=[f"The plugin did not install ({reason}). amemo used the direct installation."])
    change = install._json_change(path, marketplace_settings, 0o600, removing=False)
    if change is not None:
        install._apply(change)
    removed = install.uninstall("claude-code", env)
    notes = ["Run /reload-plugins in an open Claude Code session or start a new one."] if changed else []
    if removed.changes or removed.commands:
        notes.append("The direct installation was removed: the plugin replaces it.")
    return Result("claude-code", True, changed or change is not None or bool(removed.changes or removed.commands),
                  notes=notes)


LOCK = "connections.lock"


LOCK_WAIT = 120.0                      # с: дольше другой подключатель не ждём — отказ словами


class Busy(install.InstallError):
    """Другой подключатель (кнопка, мастер, amemo connect или install) работает дольше LOCK_WAIT."""


@contextmanager
def connect_lock(env: Mapping[str, str], state_dir: Path | None, wait: float | None = None):
    """Один подключатель за раз на машине: служба (кнопки, мастер), `amemo connect`, `amemo install` и `uninstall`
    ждут друг друга — двойное нажатие или кнопка во время мастера не пишут одни файлы вперемешку и не ставят плагин
    дважды. Ждём не дольше wait (LOCK_WAIT), потом Busy."""
    import time

    folder = Path(state_dir) if state_dir is not None else home_(env) / ".cache" / "amemo"
    folder.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + (LOCK_WAIT if wait is None else wait)
    while True:
        with try_file_lock(folder / LOCK) as taken:
            if taken:
                yield
                return
        if time.monotonic() >= deadline:
            raise Busy("another connection is being set up on this computer (Connections, the wizard or amemo "
                       "connect/install); try again when it finishes")
        time.sleep(0.2)


OFF = "claude-code.off"                 # «Отключить» у Claude Code: метка выбора человека в папке состояния


def turned_off(env: Mapping[str, str], state_dir: Path | None) -> bool:
    """Человек отключил Claude Code кнопкой и не подключал снова: запуск приложения для Windows
    (`amemo install claude-code --unless-synced`) тогда ничего не ставит."""
    folder = Path(state_dir) if state_dir is not None else home_(env) / ".cache" / "amemo"
    return (folder / OFF).exists()


def keep_off(env: Mapping[str, str], state_dir: Path | None, off: bool) -> None:
    folder = Path(state_dir) if state_dir is not None else home_(env) / ".cache" / "amemo"
    if off:
        folder.mkdir(parents=True, exist_ok=True)
        (folder / OFF).write_text("", encoding="utf-8")
    else:
        (folder / OFF).unlink(missing_ok=True)


@contextmanager
def _held(lock):
    """Отпустить уже взятый замок по выходе из блока."""
    try:
        yield
    finally:
        lock.__exit__(None, None, None)


def connect(program: str, env: Mapping[str, str], *, dry_run: bool = False, replace: bool = False,
            state_dir: Path | None = None, shown: str | None = None) -> Result:
    """connect под замком подключения (connect_lock). shown — отпечаток описания человека, которое показал экран
    перед заменой (shown_hash): если в файле теперь другое, замена не идёт."""
    try:
        lock = connect_lock(env, state_dir) if not dry_run else contextlib.nullcontext()
        lock.__enter__()
    except Busy as e:
        return Result(program, False, error=str(e))
    except OSError as e:                      # the state folder cannot hold the lock: say so, do not fail the request
        return Result(program, False, error=f"cannot take the connect lock: {e}")
    with _held(lock):
        try:
            if replace and shown is not None:
                now = row(BY_ID[program], env) if program in BY_ID else None
                current = (now.conflict or {}).get("hash") if now is not None else None
                if current != shown:
                    return Result(program, False, error="the settings changed after you looked at them: nothing was "
                                                        "replaced; look at both texts again")
            result = _connect(program, env, dry_run=dry_run, replace=replace)
            if program == "claude-code" and result.ok and not dry_run:
                keep_off(env, state_dir, False)
            return result
        finally:
            forget_plugins()


def _connect(program: str, env: Mapping[str, str], *, dry_run: bool = False, replace: bool = False) -> Result:
    """Подключить одну программу её лучшим способом. Ошибка — Result(ok=False, error=…), а не исключение.
    replace — заменить описание amemo, которое человек написал сам (только по кнопке строки после подтверждения,
    показавшего оба текста); «Подключить всё» и мастер так не делают."""
    if program not in BY_ID or BY_ID[program].kind == "cloud":
        return Result(program, False, error="this program cannot be connected from this computer")
    try:
        if program == "claude-code":
            return connect_claude_code(env, dry_run=dry_run)
        if program == "claude-app":
            report = cowork.build(env, dry_run=dry_run)
            return Result(program, True, report.action is not None, left="upload_plugin", notes=[str(report.path)])
        report = install.install(program, env, dry_run=dry_run, replace=replace)
        left = "restart" if program == "claude-desktop" else None
        return Result(program, True, bool(report.changes or report.commands), left=left)
    except (install.InstallError, install.AgentCommandError, OSError) as e:
        return Result(program, False, error=str(e))


def disconnect(program: str, env: Mapping[str, str], state_dir: Path | None = None) -> Result:
    """«Отключить» (строка «Подключений», после подтверждения): убрать у программы только то, что amemo в неё записал
    (install.uninstall: свой сервер MCP, хуки, навыки; копия .amemo-backup, сделанная при подключении, остаётся), а у
    Claude Code — ещё плагин amemo из каталога amemo и сам каталог, если его добавил amemo. Под тем же замком, что
    подключение. Ошибка — Result(ok=False, error=…)."""
    try:
        lock = connect_lock(env, state_dir)
        lock.__enter__()
    except Busy as e:
        return Result(program, False, error=str(e))
    except OSError as e:
        return Result(program, False, error=f"cannot take the connect lock: {e}")
    with _held(lock):
        try:
            result = _disconnect(program, env)
            if program == "claude-code" and result.ok:
                try:
                    keep_off(env, state_dir, True)
                except OSError as e:
                    return Result(program, False, error=f"cannot keep the choice to disconnect: {e}")
            return result
        finally:
            forget_plugins()


def remove_plugin(env: Mapping[str, str]) -> tuple[bool, str | None, list[str]]:
    """Убрать плагин amemo, поставленный из каталога amemo (`claude plugin uninstall`), и сам каталог, если его
    добавил amemo, а не человек (`claude plugin marketplace remove`). Плагин, пришедший из аккаунта claude.ai, другой —
    его убирает человек. Ответ: (убран ли плагин, ошибка или None, заметки)."""
    claude = _which("claude", env)
    if claude is None or not any(p.get("id") == cowork.MARKETPLACE_ID for p in claude_plugins(env) or []):
        return False, None, []
    code, text = _run([claude, "plugin", "uninstall", cowork.MARKETPLACE_ID, "--scope", "user"], env)
    if code != 0:
        return False, f"plugin uninstall: {text}".strip(), []
    notes = []
    path = _claude_settings(env)
    current = install._load_json(path, install._read(path)) if path.exists() else {}
    if other_marketplace(current) is None:
        code, text = _run([claude, "plugin", "marketplace", "remove", cowork.MARKETPLACE, "--scope", "user"], env)
        if code != 0:
            notes.append(f"plugin marketplace remove: {text}".strip())
    return True, None, notes


def _disconnect(program: str, env: Mapping[str, str]) -> Result:
    if program not in AUTO:
        return Result(program, False, error="amemo does not write the settings of this program")
    changed, notes = False, []
    try:
        if program == "claude-code":
            removed, error, more = remove_plugin(env)
            if error is not None:
                return Result(program, False, error=error)
            changed, notes = removed, more
            if install.inspect("claude-code", env) is None:
                return Result(program, True, changed, notes=notes)
        report = install.uninstall(program, env)
        return Result(program, True, changed or bool(report.changes or report.commands), notes=notes + report.notes)
    except (install.InstallError, install.AgentCommandError, OSError) as e:
        return Result(program, False, error=str(e))


def connect_all(env: Mapping[str, str], state_dir: Path | None = None, *, dry_run: bool = False) -> list[Result]:
    """«Подключить всё»: каждую найденную программу из AUTO, которая не подключена или подключена не лучшим способом,
    и zip плагина для приложения Claude, если плагина в аккаунте нет."""
    try:
        lock = connect_lock(env, state_dir) if not dry_run else contextlib.nullcontext()
        lock.__enter__()
    except Busy as e:
        return [Result("all", False, error=str(e))]
    except OSError as e:
        return [Result("all", False, error=f"cannot take the connect lock: {e}")]
    with _held(lock):
        try:
            results = _connect_all(env, state_dir, dry_run=dry_run)
            if not dry_run and any(r.program == "claude-code" and r.ok for r in results):
                keep_off(env, state_dir, False)
            return results
        finally:
            forget_plugins()


ONE_APP = "Claude Desktop and the Claude app are one program: amemo connects it once, through the plugin"


def _connect_all(env: Mapping[str, str], state_dir: Path | None, *, dry_run: bool) -> list[Result]:
    results = []
    current_rows = rows(env, state_dir)
    by = {r.id: r for r in current_rows}
    app = by.get("claude-app")
    app_plugin = app is not None and app.installed and (app.plugin_version is not None or "plugin_zip" in app.actions)
    for current in current_rows:
        if current.id == "claude-desktop" and app_plugin and current.installed and "connect" in current.actions:
            results.append(Result(current.id, False, left="decide", error=ONE_APP))   # never both by one button
            continue
        if not current.installed or current.kind == "cloud":
            continue
        if current.conflict is not None:          # the person's own description: never replaced by one button
            results.append(Result(current.id, False, left="decide",
                                  error="amemo is described twice in the settings: choose in Connections"))
            continue
        wants = "connect" in current.actions or "update_plugin" in current.actions or \
            "plugin_and_direct" in current.problems
        if current.id in AUTO and (wants or (current.state == "broken" and "fix" in current.actions)):
            results.append(_connect(current.id, env, dry_run=dry_run))
        elif current.id == "claude-app" and "plugin_zip" in current.actions:
            results.append(_connect("claude-app", env, dry_run=dry_run))
    return results


# --- проверка ---

@dataclass
class Check:
    program: str
    reason: str                                  # ok | service_down | not_configured | old_version | failed
    detail: str | None = None

    @property
    def ok(self) -> bool:
        return self.reason == "ok"

    def to_json(self) -> dict:
        return {"program": self.program, "ok": self.ok, "reason": self.reason, "detail": self.detail}


INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                   "clientInfo": {"name": "amemo-connections-check", "version": __version__}}}
SEARCH = {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
          "params": {"name": "amemo_search", "arguments": {"query": "amemo"}}}


def _server_of(program: str, env: Mapping[str, str]) -> dict | None:
    """Запись сервера amemo в настройках программы; None — не настроена."""
    lay = platforms.layout(program, env)
    if lay.servers_json is not None:
        data = install._load_json(lay.servers_json, install._read(lay.servers_json))
        return (data.get("mcpServers") or {}).get(platforms.SERVER)
    if lay.mcp_toml is not None:
        return (install._parse_toml(lay.mcp_toml, install._read(lay.mcp_toml)).get("mcp_servers") or {}).get(
            platforms.SERVER)
    if lay.mcp_json is not None:
        return (install._load_json(lay.mcp_json, install._read(lay.mcp_json)).get("mcpServers") or {}).get(
            platforms.SERVER)
    if lay.opencode_json is not None:
        found = install._opencode_servers(install._load_json(lay.opencode_json, install._read(lay.opencode_json)))
        entry = found.get(platforms.SERVER)
        if isinstance(entry, dict) and isinstance(entry.get("command"), list) and entry["command"]:
            return {"command": entry["command"][0], "args": entry["command"][1:],
                    "env": entry.get("environment") or {}}
    return None


def _answer_ok(body: dict) -> str | None:
    """Ответ tools/call: None — поиск прошёл, иначе пояснение."""
    if "error" in body:
        return str(body["error"].get("message") or body["error"])
    result = body.get("result") or {}
    if result.get("isError"):
        content = result.get("content") or [{}]
        return str(content[0].get("text") or "the search returned an error")[:300]
    return None


def check_stdio(command: list[str], extra_env: Mapping[str, str], env: Mapping[str, str],
                timeout: float = CHECK_TIMEOUT) -> tuple[str, str | None]:
    """Запустить команду MCP программы, как её запускает программа: initialize и один поиск по stdio."""
    lines = "\n".join(json.dumps(m) for m in (INIT, {"jsonrpc": "2.0", "method": "notifications/initialized"},
                                              SEARCH)) + "\n"
    try:
        done = subprocess.run(command, input=lines, env={**env, **extra_env, seen.PROBE_ENV: "1"}, capture_output=True,
                              text=True,
                              encoding="utf-8", errors="replace", timeout=timeout)
    except FileNotFoundError:
        return "not_configured", f"the command does not exist: {command[0]}"
    except subprocess.TimeoutExpired:
        return "failed", f"no answer in {int(timeout)} s"
    except OSError as e:
        return "failed", str(e)
    answers = {}
    for line in done.stdout.splitlines():
        try:
            message = json.loads(line)
        except ValueError:
            continue
        if isinstance(message, dict) and "id" in message:
            answers[message["id"]] = message
    if 2 not in answers:
        tail = (done.stderr or "").strip().splitlines()[-1:] or ["the server did not answer"]
        return "failed", tail[0][:300]
    problem = _answer_ok(answers[2])
    return ("failed", problem) if problem else ("ok", None)


def _post(url: str, body: dict, headers: Mapping[str, str], timeout: float) -> tuple[dict, Mapping[str, str]]:
    request = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST",
                                     headers={"Content-Type": "application/json",
                                              "Accept": "application/json, text/event-stream", **headers})
    with urllib.request.urlopen(request, timeout=timeout) as response:      # noqa: S310 — адрес из настроек amemo
        raw = response.read().decode("utf-8", "replace")
        got = dict(response.headers.items())
    if raw.lstrip().startswith("{"):
        return json.loads(raw), got
    for line in raw.splitlines():                                          # text/event-stream: строка data:
        if line.startswith("data:"):
            return json.loads(line[5:].strip()), got
    return {}, got


def check_url(url: str, headers: Mapping[str, str], timeout: float = CHECK_TIMEOUT) -> tuple[str, str | None]:
    """Обратиться по адресу, как программа: initialize и один поиск по HTTP. X-Amemo-Probe — не обращение программы."""
    headers = {**headers, "X-Amemo-Probe": "1"}
    try:
        _, got = _post(url, INIT, headers, timeout)
        sid = {k.lower(): v for k, v in got.items()}.get("mcp-session-id")
        more = {**headers, **({"Mcp-Session-Id": sid} if sid else {})}
        _post(url, {"jsonrpc": "2.0", "method": "notifications/initialized"}, more, timeout)
        answer, _ = _post(url, SEARCH, more, timeout)
    except urllib.error.HTTPError as e:
        return "failed", f"HTTP {e.code}"
    except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as e:
        return "service_down", str(getattr(e, "reason", e))
    except ValueError as e:
        return "failed", f"not an MCP answer: {e}"
    problem = _answer_ok(answer)
    return ("failed", problem) if problem else ("ok", None)


def _expand(value: str, env: Mapping[str, str]) -> str:
    """${VAR:-default} и ${VAR} из адреса плагина."""
    import re

    return re.sub(r"\$\{([A-Z_][A-Z0-9_]*)(?::-([^}]*))?\}", lambda m: env.get(m.group(1)) or (m.group(2) or ""),
                  value)


def check(program: str, env: Mapping[str, str], state_dir: Path | None = None) -> Check:
    """«Проверить»: настоящий вызов так, как его делает программа."""
    if program not in BY_ID or BY_ID[program].kind == "cloud":
        return Check(program, "not_configured", "this program is not set up on this computer")
    if program in ("claude-code", "claude-app"):
        judged = [_judged(claude_plugins(env))] if program == "claude-code" else account_plugins(env)
        plugins = [p for p in judged if p is not None]
        if plugins:
            if any(_old(p) for p in plugins):
                return Check(program, "old_version", "the amemo plugin is older than this amemo")
            reason, detail = check_url(_expand(cowork.SERVER_URL, env),
                                       {"X-Amemo-Agent": f"model:{cowork.MODEL}",
                                        cowork.PLUGIN_HEADER: str(cowork.PLUGIN_API)})
            return Check(program, reason, detail)
        if program == "claude-app":
            return Check(program, "not_configured", "no amemo plugin in your Claude account")
    try:
        server = _server_of(program, env)
    except (install.InstallError, ValueError) as e:
        return Check(program, "not_configured", str(e))
    if not isinstance(server, dict):
        return Check(program, "not_configured", "amemo is not in the program's settings")
    url = server.get("url") or server.get("httpUrl")
    if isinstance(url, str):
        headers = {str(k): str(v) for k, v in (server.get("headers") or {}).items()}
        return Check(program, *check_url(_expand(url, env), headers))
    command = [str(server.get("command") or ""), *map(str, server.get("args") or [])]
    extra = {str(k): str(v) for k, v in (server.get("env") or {}).items()}
    return Check(program, *check_stdio(command, extra, env))


RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"


# what starts the amemo service: `amemo serve`, `python -m amemo.service` or the app started in the background
_STARTS_AMEMO = re.compile(r"amemo(\.exe)?\"?\s+serve\b|-m\s+amemo\.service\b|amemo[^\n]*\s--background\b")
_OFF = ("false", "0", "no")


def _desktop_entry(text: str) -> str | None:
    """The command of an XDG autostart entry, or None when the entry is turned off (Hidden=true or
    X-GNOME-Autostart-enabled=false: the desktop does not run it)."""
    fields: dict[str, str] = {}
    section = ""
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("["):
            section = line
        elif section == "[Desktop Entry]" and "=" in line:
            key, _, value = line.partition("=")
            fields.setdefault(key.strip(), value.strip())
    if fields.get("Hidden", "").lower() == "true" or fields.get("X-GNOME-Autostart-enabled", "").lower() in _OFF:
        return None
    return fields.get("Exec", "")


def _launchd_job(path: Path) -> str | None:
    """The command of a launchd job (XML or binary plist), or None when launchd does not start it at login: neither
    RunAtLoad nor KeepAlive is set."""
    import plistlib

    try:
        with path.open("rb") as f:
            job = plistlib.load(f)
    except Exception:                          # a half-written or broken plist (ExpatError, AttributeError…)
        return None
    if not isinstance(job, dict) or not (job.get("RunAtLoad") is True or job.get("KeepAlive") not in (None, False, {})):
        return None
    args = job.get("ProgramArguments")
    words = [str(a) for a in args] if isinstance(args, list) else []
    return " ".join([str(job.get("Program") or ""), *words]).strip()


def _starts_amemo(path: Path) -> bool:
    if path.suffix == ".plist":
        command = _launchd_job(path)
    else:
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return False
        command = _desktop_entry(text) if path.suffix == ".desktop" else text
    return bool(command and _STARTS_AMEMO.search(command))


def _safe_starts(path: Path) -> bool:
    """_starts_amemo for one file; any error reading it means that file does not start amemo."""
    try:
        return _starts_amemo(path)
    except Exception:
        return False


def _config_home(home: Path, env: Mapping[str, str]) -> Path:
    """The user's config folder: XDG_CONFIG_HOME when it is an absolute path, else ~/.config."""
    base = env.get("XDG_CONFIG_HOME") or ""
    return Path(base) if os.path.isabs(base) else home / ".config"


def _autostart_files(home: Path, config: Path) -> list[Path]:
    """Where the system keeps what starts at login: XDG autostart and enabled systemd units (Linux), launchd agents
    and daemons (macOS)."""
    found: list[Path] = []
    for folder, pattern in ((config / "autostart", "*.desktop"),
                            (config / "systemd" / "user", "*.wants/*"),
                            (Path("/etc/systemd/system"), "*.wants/*"),
                            (home / "Library" / "LaunchAgents", "*.plist"),
                            (Path("/Library/LaunchAgents"), "*.plist"),
                            (Path("/Library/LaunchDaemons"), "*.plist")):
        try:
            found += sorted(folder.glob(pattern))
        except OSError:
            continue
    return found


def _in_container() -> bool:
    return Path("/.dockerenv").exists() or Path("/run/.containerenv").exists()


def autostart(home: Path | None = None, env: Mapping[str, str] | None = None) -> bool | None:
    """Запускается ли amemo вместе с системой. Windows — значение в HKCU/…/Run с amemo (его ставит приложение для
    Windows, tauri-plugin-autostart). Linux и macOS — включённая запись автозапуска (XDG autostart без Hidden и
    X-GNOME-Autostart-enabled=false, включённый юнит systemd, агент launchd с RunAtLoad или KeepAlive), которая
    запускает службу amemo; папка настроек — XDG_CONFIG_HOME. В контейнере — None: решает хост, экран молчит. Программы,
    подключённые адресом, видят amemo только пока он запущен, а свободный порт может занять другая программа."""
    if os.name != "nt":
        if _in_container():
            return None
        home = home or Path.home()
        config = _config_home(home, os.environ if env is None else env)
        return any(_safe_starts(p) for p in _autostart_files(home, config))
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as key:
            for i in range(winreg.QueryInfoKey(key)[1]):
                name, value, _ = winreg.EnumValue(key, i)
                if "amemo" in f"{name} {value}".lower():
                    return True
    except OSError:
        return None
    return False


def summary(env: Mapping[str, str], state_dir: Path | None = None) -> dict:
    """Ответ GET /connections и `amemo connect --json` без действия."""
    return {"amemo_version": __version__, "plugin_api": cowork.PLUGIN_API, "min_plugin_api": cowork.MIN_PLUGIN_API,
            "wizard_due": wizard_due(state_dir), "autostart": autostart(), "checked_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "programs": [r.to_json() for r in rows(env, state_dir)]}


def environment() -> dict[str, str]:
    """Окружение для поиска программ из службы: окружение процесса."""
    return dict(os.environ)
