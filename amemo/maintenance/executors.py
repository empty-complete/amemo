"""Headless agent clients for the background pass: argv, availability, spawn, and model evidence.

Claude Code can attest a model. Its ``--output-format json`` result names the model(s) that served the run as
the keys of the top-level ``modelUsage`` (real capture: tests/fixtures/linking/claude_print_result.json). ``codex exec
--json`` emits no event that carries a model ID (real capture: codex_exec_events.jsonl), so ordinary Codex sign-in runs have
unknown model identity. The separate Codex API connection observes provider responses in responses.py.

Nothing here touches the database or writes logs. Client output is returned only on success, so the caller can hash
and parse it; failures carry a fixed reason code. ``Result`` never shows its output in ``repr``. Credentials reach a
child only through its environment, never through argv or files.

Every finished run also carries ``usage`` — the tokens the client itself named, whatever the outcome (usage()): the
output of a failed run is dropped, its numbers are not.

Неудача несёт ещё код выхода и ``tail`` — конец того, что клиент сказал об ошибке, очищенный (без <private>, без
ключей, ограниченный по длине): его видит человек, выбравший модель, и журнал службы. В ``repr`` его нет.

На Windows клиент запускается своей настоящей программой, не через cmd.exe: command_line() ищет его по PATH окружения
ребёнка и разворачивает обёртку npm (claude.cmd → node.exe cli.js или .exe, который обёртка называет), потому что
cmd.exe заново разбирает аргументы (пустые строки, кавычки, %, переводы строк). В командной строке нет пустых
аргументов (``--setting-sources=``, ``--tools=``), настройка MCP передаётся файлом.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

from .attest import ModelEvidence, Unpinned, pin

SUPPORTED = ("claude-code", "codex", "codex-api", "opencode")
OBSERVABLE = ("claude-code", "codex-api")                    # clients whose structured output names the serving model
EXECUTABLES = {"claude-code": "claude", "codex": "codex", "codex-api": "codex", "opencode": "opencode"}
SKILLS = ("amemo-link", "amemo-link-review")
CHILD_ENV_VARS = ("AMEMO_RUN_CREDENTIAL", "AMEMO_DSN", "AMEMO_CONFIG")   # names only; values stay in the env
DETAIL_LIMIT = 200
_POLL = 0.2
_REAP = 5.0
_WINDOWS = os.name == "nt"


@dataclass(frozen=True)
class Usage:
    """Tokens of one run as its client named them. None — the client did not say (never a zero)."""
    input: int | None = None                     # without the part read from or written to the cache
    cache_write: int | None = None
    cache_read: int | None = None
    output: int | None = None
    reasoning: int | None = None                 # a part of output, not an addition to it
    hour: int | None = None                      # the part of cache_write kept for an hour (it costs more)
    model: str | None = None                     # the one model named by the run; None — none or several
    listed: int | None = None                    # Claude Code's own list price, millionths of a dollar


@dataclass(frozen=True)
class Result:
    state: str                                   # done | failed | skipped
    reason: str | None                           # see spawn()
    stdout: str = field(default="", repr=False)  # raw client output when state == "done", else ""
    detail: str | None = None                    # fixed, non-sensitive context; never client text
    exit_code: int | None = None                 # код выхода клиента, если он доработал до конца
    tail: str = field(default="", repr=False)    # при неудаче: очищенный конец его текста об ошибке (tail())
    usage: Usage | None = None                   # tokens in any state; None — the client named none


# ---------- availability and argv ----------

@lru_cache(maxsize=32)
def _supports(executable, stamp, size, path, client):
    # Help is local. The binary stat invalidates a previous result after an upgrade.
    command, flags = (("run", ("--standalone", "--archived", "--format", "--model")) if client == "opencode"
                      else ("exec", ("--json", "--config", "--ephemeral", "--ignore-user-config", "--ignore-rules")))
    try:
        runtime_names = ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "COMSPEC", "TEMP", "TMP",
                         "LD_LIBRARY_PATH")
        runtime = {name: os.environ[name] for name in runtime_names if name in os.environ}
        res = subprocess.run([executable, command, "--help"], env={**runtime, "PATH": path}, capture_output=True,
                             stdin=subprocess.DEVNULL, timeout=5)
        return res.returncode == 0 and all(flag.encode() in res.stdout for flag in flags)
    except (OSError, subprocess.SubprocessError):
        return False


def available(client: str, env: dict | None = None) -> str | None:
    """Check the executable, required credentials and supported headless command-line options."""
    if client not in SUPPORTED:
        return "executor_unsupported"
    env = os.environ if env is None else env
    path = env.get("PATH") or os.defpath
    executable = shutil.which(EXECUTABLES[client], path=path)
    if not executable:
        return "executor_missing"
    if client == "codex-api" and not env.get("OPENAI_API_KEY", "").strip():
        return "auth_required"
    if client in ("codex-api", "opencode"):
        try:
            st = os.stat(executable)
        except OSError:
            return "executor_missing"
        if not _supports(executable, st.st_mtime_ns, st.st_size, path, client):
            return "executor_incompatible"
    return None


def skill_prompt(skill: str, task: str) -> str:
    """The shipped skill text followed by the task. Headless runs get no Skill tool and no user skill folders."""
    if skill not in SKILLS:
        raise ValueError(f"skill {skill!r} is not a maintenance skill")
    from ..agents.install import skill_text
    return f"{skill_text(skill).rstrip()}\n\n---\n\n{task}"


def _effort(flag: str, effort: str | None) -> list[str]:
    return [flag, effort] if effort else []


def claude_argv(claude: str, *, model: str, prompt: str, mcp_config: Path, effort: str | None = None) -> list[str]:
    """Headless, pinned, nothing saved, no user settings or hooks, no built-in tools, only the amemo MCP server.

    The permission mode stays the default: the amemo MCP tools are pre-approved and nothing else exists. effort —
    the owner's level for this model (`--effort`); None — the client's default.
    """
    return [claude, "-p",
            "--output-format", "json",
            "--model", pin(model),
            *_effort("--effort", effort),
            "--no-session-persistence",
            "--setting-sources=",
            "--strict-mcp-config", "--mcp-config", str(mcp_config),
            "--tools=",
            "--allowedTools", "mcp__amemo__*",
            "--", prompt]


def claude_turn_argv(claude: str, *, model: str, mcp_config: Path, effort: str | None = None,
                     pictures: bool = False, partial: bool = False) -> list[str]:
    """Один ход Claude Code без окна, запрос — в stdin: без инструментов, серверов MCP, настроек пользователя и
    slash-команд, ничего не сохраняется (чат Каталиста и проверка выбранной модели). Ни одного пустого аргумента:
    cmd.exe их теряет или дробит. partial — ответ приходит событиями по мере письма (agents.chat_grow)."""
    formats = (["--input-format", "stream-json"] if pictures else []) + (
        ["--output-format", "stream-json", "--verbose"] if pictures or partial else ["--output-format", "json"]) + (
        ["--include-partial-messages"] if partial else [])
    return [claude, "-p", "--model", model, *_effort("--effort", effort), *formats,
            "--no-session-persistence", "--disable-slash-commands", "--setting-sources=", "--strict-mcp-config",
            "--mcp-config", str(mcp_config), "--tools="]


def claude_init_argv(claude: str, *, mcp_config: Path) -> list[str]:
    """Claude Code без окна, который ждёт управляющие сообщения в stdin: на initialize он отвечает своим списком
    моделей (SDKControlInitializeResponse.models) и, получив конец ввода, выходит без хода модели."""
    return [claude, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
            "--no-session-persistence", "--disable-slash-commands", "--setting-sources=", "--strict-mcp-config",
            "--mcp-config", str(mcp_config), "--tools="]


def empty_mcp_config(folder: Path) -> Path:
    """Файл без серверов MCP для --strict-mcp-config: путь переживает любую оболочку, JSON в аргументе — нет."""
    path = Path(folder) / "amemo-no-mcp.json"
    path.write_text('{"mcpServers": {}}', encoding="utf-8")
    return path


def codex_effort(effort: str | None) -> list[str]:
    """Усилие хода Codex (developers.openai.com/codex/config-reference, model_reasoning_effort); None — по умолчанию
    модели."""
    return ["-c", "model_reasoning_effort=" + json.dumps(effort)] if effort else []


def codex_tool_limits(cwd, model, instructions, effort: str | None = None, *, pictures=False):
    """Apply the same shell-free, tool-limited catalog to interactive and API-backed maintenance turns. The catalog
    names the chosen effort as the model's only level, so Codex sends exactly it."""
    catalog = cwd / "models.json"
    levels = [{"effort": effort, "description": effort}] if effort else []
    catalog.write_text(json.dumps({"models": [{
        "slug": model, "display_name": model, "description": "Catalyst", "base_instructions": instructions,
        "supported_reasoning_levels": levels, **({"default_reasoning_level": effort} if effort else {}),
        "support_verbosity": False, "shell_type": "disabled",
        "apply_patch_tool_type": None, "experimental_supported_tools": [], "node_repl_disabled": True,
        "supports_search_tool": False, "input_modalities": ["text", "image"] if pictures else ["text"],
        "supported_in_api": True,
        "priority": 1, "visibility": "list", "truncation_policy": {"mode": "tokens", "limit": 16000},
    }]}), encoding="utf-8")
    cmd = []
    for feature in ("shell_tool", "unified_exec", "shell_snapshot", "code_mode", "code_mode_host",
                    "multi_agent", "multi_agent_v2", "goals", "plugins", "apps", "hooks", "view_image", "image_generation"):
        cmd.extend(("--disable", feature))
    # skip_host_skill_discovery is an unstable Codex feature; without the switch its warning arrives as an
    # error item before the turn starts, and the event stream no longer matches a completed run
    return cmd + ["--enable", "skip_host_skill_discovery", "-c", "suppress_unstable_features_warning=true",
                  "-c", 'approval_policy="never"',
                  "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0",
                  "-c", "model_catalog_json=" + json.dumps(str(catalog))] + codex_effort(effort)


def codex_argv(codex: str, *, model: str, prompt: str, amemo: list[str], effort: str | None = None) -> list[str]:
    """Ephemeral, read-only, without user config or rules, with only the amemo stdio MCP server."""
    if not amemo:
        raise ValueError("the amemo command is required")
    env_vars = "[" + ",".join(json.dumps(name) for name in CHILD_ENV_VARS) + "]"
    return [codex, "exec", "--json",
            "-m", pin(model),
            "-s", "read-only",
            "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check",
            "-c", f"mcp_servers.amemo.command={json.dumps(amemo[0])}",
            "-c", f"mcp_servers.amemo.args={json.dumps([*amemo[1:], 'mcp'])}",
            "-c", f"mcp_servers.amemo.env_vars={env_vars}",
            *codex_effort(effort),
            "--", prompt]


# ---------- model evidence ----------

def _unique(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise ValueError("duplicate key")
        out[key] = value
    return out


def _no_constant(_name):
    raise ValueError("non-standard constant")


def _strict_json(text: str):
    return json.loads(text, object_pairs_hook=_unique, parse_constant=_no_constant)


def _claude_models(text: str, requested: str) -> tuple[tuple[str, ...], str | None]:
    """(reported models, reason). reason is None only for one clean, single-model, successful result object."""
    try:
        data = _strict_json(text)
    except (ValueError, RecursionError):
        return (), "malformed_output"
    if not isinstance(data, dict) or data.get("type") != "result":
        return (), "malformed_output"
    usage = data.get("modelUsage")
    models = tuple(usage) if isinstance(usage, dict) else ()
    if (data.get("is_error") is not False or data.get("subtype") != "success"
            or data.get("terminal_reason") != "completed" or data.get("errors")):
        return models, "run_failed"
    if not models:
        return (), "no_model"
    if len(models) != 1:
        return models, "multiple_models"
    info = usage[models[0]]
    if models[0] != requested or not isinstance(info, dict) or info.get("canonicalModel") != models[0]:
        return models, "model_mismatch"
    return models, None


def evidence(client: str, requested, stdout, *, run_id: str | None = None) -> ModelEvidence:
    """Model evidence from one completed run's raw output. Anything but one clean exact match is ``unknown``."""
    if isinstance(stdout, bytes):
        raw = stdout
        try:
            text = stdout.decode("utf-8")
        except UnicodeDecodeError:
            text = None
    elif isinstance(stdout, str):
        raw, text = stdout.encode("utf-8", "surrogatepass"), stdout
    else:
        raw, text = b"", None
    digest = hashlib.sha256(raw).hexdigest()

    def unknown(reason: str, models: tuple[str, ...] = ()) -> ModelEvidence:
        return ModelEvidence(client=client, requested=requested if isinstance(requested, str) else None,
                             model=None, source="unknown", evidence_sha256=digest, run_id=run_id,
                             models=models, reason=reason)

    try:
        pin(requested, client=client)
    except Unpinned:
        return unknown("model_unpinned")
    if client != "claude-code":  # Codex API observations are collected at the provider boundary.
        return unknown("no_model")
    if text is None:
        return unknown("malformed_output")
    models, reason = _claude_models(text, requested)
    if reason:
        return unknown(reason, models)
    return ModelEvidence(client=client, requested=requested, model=requested, source="observed",
                         evidence_sha256=digest, run_id=run_id, models=models)


# ---------- usage ----------

def _count(value) -> int | None:
    return value if type(value) is int and 0 <= value < 10**12 else None


def _total(values) -> int | None:
    """A sum of parts; an unknown part makes it unknown."""
    values = list(values)
    return None if not values or None in values else sum(values)


def together(parts) -> Usage | None:
    """Several turns as one run; None when one of them said nothing: a smaller number would look like the whole."""
    parts = list(parts)
    if not parts or None in parts:
        return None
    models = {part.model for part in parts if part.input or part.output}
    return Usage(model=models.pop() if len(models) == 1 else None,
                 **{name: _total(getattr(part, name) for part in parts) for name in (
                     "input", "cache_write", "cache_read", "output", "reasoning", "hour", "listed")})


def _part(row, name) -> dict:
    value = row.get(name)
    return value if isinstance(value, dict) else {}


def anthropic_usage(row, model: str | None = None) -> Usage | None:
    """``usage`` of a Claude message: input_tokens does not hold the cached part."""
    if not isinstance(row, dict) or _count(row.get("input_tokens")) is None:
        return None
    return Usage(_count(row.get("input_tokens")), _count(row.get("cache_creation_input_tokens")),
                 _count(row.get("cache_read_input_tokens")), _count(row.get("output_tokens")),
                 _count(_part(row, "output_tokens_details").get("thinking_tokens")),
                 hour=_count(_part(row, "cache_creation").get("ephemeral_1h_input_tokens")), model=model)


def openai_usage(row, model: str | None = None) -> Usage | None:
    """``usage`` of an OpenAI response or of a Codex turn: input_tokens holds the cached part, so it is taken out."""
    total = _count(row.get("input_tokens")) if isinstance(row, dict) else None
    if total is None:
        return None
    details = _part(row, "input_tokens_details")
    read = _count(row.get("cached_input_tokens", details.get("cached_tokens")))
    write = _count(row.get("cache_write_input_tokens", details.get("cache_write_tokens")))
    return Usage(max(total - (read or 0) - (write or 0), 0), write, read, _count(row.get("output_tokens")),
                 _count(row.get("reasoning_output_tokens", _part(row, "output_tokens_details").get("reasoning_tokens"))),
                 model=model)


def _claude_usage(event) -> Usage | None:
    """modelUsage of the result — also of a failed one; without it the same numbers from its ``usage``."""
    rows = event.get("modelUsage")
    infos = [info for info in rows.values() if isinstance(info, dict)] if isinstance(rows, dict) else []

    def total(name):
        return _total(_count(info.get(name)) for info in infos)

    if not infos or len(infos) != len(rows) or total("inputTokens") is None:
        return anthropic_usage(event.get("usage"))
    prices = [info.get("costUSD") for info in infos]
    listed = (round(sum(prices) * 1_000_000)
              if all(type(price) in (int, float) and 0 <= price < 10**6 for price in prices) else None)
    return Usage(total("inputTokens"), total("cacheCreationInputTokens"), total("cacheReadInputTokens"),
                 total("outputTokens"), total("thinkingTokens"), hour=total("cacheCreationEphemeral1hInputTokens"),
                 model=next(iter(rows)) if len(rows) == 1 else None, listed=listed)


def _step_usage(event) -> Usage | None:
    """One step of OpenCode. Reasoning stands beside the output or inside it, by version: only the step's own total
    tells, and without one it is not added, so that nothing is counted twice."""
    row = _part(_part(event, "part"), "tokens")
    cache = _part(row, "cache")
    parts = [_count(v) for v in (row.get("input"), cache.get("write"), cache.get("read"), row.get("output"))]
    reasoning = _count(row.get("reasoning"))
    if parts[0] is None or parts[3] is None:
        return None
    if reasoning and _count(row.get("total")) == sum(n or 0 for n in parts) + reasoning:
        parts[3] += reasoning
    return Usage(*parts, reasoning)


def usage(stdout) -> Usage | None:
    """What one run used, read from its own output whatever the outcome: Claude Code's result, Codex's
    turn.completed, the steps of OpenCode. None — the client named nothing (a failed Codex turn carries only an
    error)."""
    found, steps = None, []
    for event in _events(stdout or ""):
        if not isinstance(event, dict):
            continue
        kind = event.get("type")
        if kind == "result":
            found = _claude_usage(event) or found
        elif kind == "turn.completed":
            found = openai_usage(event.get("usage")) or found
        elif kind == "step_finish":
            steps.append(_step_usage(event))
    return found or together(steps)


# ---------- failure classification and sanitizing ----------

_FAILURES = (
    ("auth_required", re.compile(r"oauth token has expired|please run /login|invalid api key|not logged in|"
                                 r"authentication_error|\b401\b|unauthori[sz]ed|login required", re.I)),
    ("usage_limit", re.compile(r"usage limit|rate[ _]limit|\b429\b|quota|credit balance is too low", re.I)),
    ("model_unavailable", re.compile(r"model[^\n]{0,80}(?:is not supported|not found|does not exist|"
                                     r"not available)|not_found_error|issue with the selected model|"
                                     r"may not exist or you may not have access", re.I)),
)


def _events(stdout: str) -> list:
    """The whole output as one JSON document (Claude), else one document per line (Codex JSONL)."""
    try:
        return [_strict_json(stdout)]
    except (ValueError, RecursionError):
        pass
    events = []
    for line in stdout.splitlines():
        try:
            events.append(_strict_json(line))
        except (ValueError, RecursionError):
            continue
    return events


def claude_stream_reply(stdout: str) -> str:
    """With image input Claude Code emits JSON lines. Only the final result is the reply."""
    for event in reversed(_events(stdout)):
        if isinstance(event, dict) and event.get("type") == "result":
            if event.get("is_error") is False:
                return event["result"]
            break
    raise ValueError("no successful result")


def _error_text(stdout: str) -> str:
    """Error fields of the client's structured output only; reply text of a successful turn is ignored."""
    parts = []
    for event in _events(stdout):
        if not isinstance(event, dict):
            continue
        if event.get("type") == "result" and event.get("is_error") is not False:
            parts += [str(event.get("result") or ""), str(event.get("api_error_status") or ""),
                      str(event.get("errors") or "")]
        elif event.get("type") in ("error", "turn.failed"):
            parts += [str(event.get("message") or ""), str((event.get("error") or {}).get("message") or "")]
    return "\n".join(parts)


def failure_reason(stdout: str, stderr: str = "") -> str | None:
    """auth_required | usage_limit | model_unavailable, or None when the client's error is not recognised."""
    text = _error_text(stdout or "") + "\n" + (stderr or "")
    for reason, pattern in _FAILURES:
        if pattern.search(text):
            return reason
    return None


def _reports_error(stdout: str) -> bool:
    """True when an exit-0 client still reported failure (Claude is_error, Codex error / turn.failed)."""
    return any(isinstance(e, dict) and (e.get("type") in ("error", "turn.failed") or (
        e.get("type") == "result" and e.get("is_error") is not False)) for e in _events(stdout))


_SECRETS = re.compile(r"amr_[A-Za-z0-9_-]+|Bearer\s+\S+|sk-[A-Za-z0-9_-]{8,}|"
                      r"eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", re.I)
_PRIVATE = re.compile(r"<private>.*?(?:</private>|\Z)", re.I | re.S)


def sanitize(text: str) -> str:
    """For any caller that must show client text: drop <private> spans (unclosed hides the rest), redact
    credentials, bound the length."""
    return _SECRETS.sub("[redacted]", _PRIVATE.sub("[private]", text or ""))[:DETAIL_LIMIT]


_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|[\x00-\x08\x0b-\x1f\x7f]")
TAIL_LIMIT = 300


def tail(stdout: str, stderr: str = "") -> str:
    """Что клиент сказал о своей неудаче — для человека: поля ошибки его JSON, иначе конец stderr, иначе конец stdout,
    если это не JSON. Очищено как в sanitize() (ключи вычищаются до обрезки, поэтому полключа не показывается), одна
    строка, не больше TAIL_LIMIT знаков с конца; никогда не окружение и не ответ удачного хода."""
    text = _error_text(stdout or "").strip()
    if not text:
        text = (stderr or "").strip()
    if not text and stdout and not _events(stdout):
        text = stdout.strip()
    text = _SECRETS.sub("[redacted]", _PRIVATE.sub("[private]", text))
    text = " ".join(_ANSI.sub(" ", text).split())
    return text if len(text) <= TAIL_LIMIT else "…" + text[-(TAIL_LIMIT - 1):]


# ---------- the command line of a client ----------

_SHIM_TARGET = re.compile(r'"%~?dp0%?\\?([^"%]+?\.(?:js|mjs|cjs|exe))"', re.I)
_CMD_UNSAFE = re.compile(r'[\r\n%&|<>^]')


class UnsafeShim(OSError):
    """Клиент — обёртка для cmd.exe, которую amemo не развернул, а cmd.exe изменил бы один из аргументов."""


def _path_of(env) -> str | None:
    # на Windows в копии окружения ключ записан так, как его написала система (Path)
    return next((v for k, v in (env or {}).items() if k.upper() == "PATH" and v), None)


def _windows_program(found: str, path: str | None) -> list[str]:
    """Настоящая программа за найденным по PATH: обёртка npm (claude.cmd, а вместо .ps1 или sh-скрипта без расширения —
    лежащая рядом .cmd) заменяется .exe, который она называет, или node.exe с её скриптом — тогда cmd.exe аргументы
    не переразбирает."""
    file = Path(found)
    if file.suffix.lower() not in (".exe", ".com", ".cmd", ".bat"):
        sibling = next((file.with_suffix(ext) for ext in (".exe", ".cmd", ".bat")
                        if file.with_suffix(ext).is_file()), None)
        if sibling is None:
            return [found]
        file = sibling
    if file.suffix.lower() not in (".cmd", ".bat"):
        return [str(file)]
    try:
        text = file.read_text(encoding="utf-8", errors="replace")[:65536]
    except OSError:
        return [str(file)]
    targets = [t for t in _SHIM_TARGET.findall(text) if re.split(r"[\\/]", t)[-1].lower() != "node.exe"]
    if not targets:
        return [str(file)]
    target = file.parent.joinpath(*(part for part in re.split(r"[\\/]", targets[-1]) if part))
    if not target.is_file():
        return [str(file)]
    if target.suffix.lower() == ".exe":
        return [str(target)]
    node = file.parent / "node.exe"
    node = str(node) if node.is_file() else shutil.which("node", path=path)
    return [node, str(target)] if node else [str(file)]


def command_line(argv: list[str], env: dict | None = None, *, windows: bool = _WINDOWS) -> list[str]:
    """argv с программой, найденной по PATH окружения ребёнка; на Windows обёртка npm развёрнута (_windows_program).
    Оставшаяся .cmd или .bat идёт через cmd.exe, а он меняет переводы строк, %, &, |, <, > и ^: такой аргумент
    вызывает UnsafeShim, а не доходит до клиента изменённым."""
    if not argv:
        return argv
    path = _path_of(env)
    found = shutil.which(argv[0], path=path) or argv[0]
    program = _windows_program(found, path) if windows else [found]
    if windows and Path(program[0]).suffix.lower() in (".cmd", ".bat"):
        bad = next((a for a in argv[1:] if _CMD_UNSAFE.search(a)), None)
        if bad is not None:
            raise UnsafeShim(f"{Path(program[0]).name} is a cmd.exe shim amemo could not unwrap; cmd.exe would "
                             "change an argument")
    return [*program, *argv[1:]]


# ---------- spawn ----------

def _kill_tree(proc) -> None:
    if _WINDOWS:
        try:
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=_REAP)
        except (OSError, subprocess.SubprocessError):
            pass
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass
    try:
        proc.kill()
    except OSError:
        pass


def _reap_group(proc) -> None:
    """After the client exits, stop anything it left in its process group (for example an MCP server)."""
    if not _WINDOWS:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass


def spawn(argv: list[str], *, env: dict, timeout: float, cwd: Path | None = None,
          cancel: threading.Event | None = None, input_text: str | None = None, heard=None) -> Result:
    """Run a client in its own process group, with optional text on stdin followed by EOF. heard — called with every
    block of its output as it comes.

    state/reason: done/None; skipped/executor_missing; failed/ timeout | cancelled | killed | spawn_failed |
    output_undecodable | auth_required | usage_limit | model_unavailable | client_error | exit_<code>.
    On timeout or cancel the whole process tree is killed. stderr is read only to classify the failure. usage holds
    the tokens the client named by then, in every state.
    """
    kwargs = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if _WINDOWS else {"start_new_session": True}
    try:
        argv = command_line(argv, env)
        proc = subprocess.Popen(argv, env=env, cwd=cwd, stdin=subprocess.PIPE if input_text is not None else subprocess.DEVNULL,
                                stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, **kwargs)
    except (FileNotFoundError, NotADirectoryError):
        return Result("skipped", "executor_missing", tail=f"{Path(argv[0]).name}: not found on the PATH of the service")
    except OSError as e:
        # например [WinError 193]: по PATH нашёлся файл, который Windows не может запустить
        return Result("failed", "spawn_failed", tail=sanitize(f"{Path(argv[0]).name}: {e}"))
    # Read both pipes in threads and wait on the client itself: a leftover child that inherited stdout must not
    # keep the run open until the timeout.
    chunks = {"out": [], "err": []}
    readers = [threading.Thread(target=_drain, args=(pipe, chunks[key], heard if key == "out" else None), daemon=True)
               for key, pipe in (("out", proc.stdout), ("err", proc.stderr))]
    for reader in readers:
        reader.start()
    if input_text is not None:
        writer = threading.Thread(target=_write_input, args=(proc.stdin, input_text), daemon=True)
        writer.start()
    deadline = time.monotonic() + max(float(timeout), 0.0)
    try:
        while True:
            if cancel is not None and cancel.is_set():
                return _stop(proc, "cancelled", readers, chunks["out"])
            left = deadline - time.monotonic()
            if left <= 0:
                return _stop(proc, "timeout", readers, chunks["out"])
            try:
                proc.wait(timeout=min(_POLL, left))
                break
            except subprocess.TimeoutExpired:
                continue
    except BaseException:
        _kill_tree(proc)
        raise
    _reap_group(proc)
    for reader in readers:
        reader.join(_REAP)
    out, err = b"".join(chunks["out"]), b"".join(chunks["err"])
    used = usage(out.decode("utf-8", "replace"))
    try:
        stdout = out.decode("utf-8")
    except UnicodeDecodeError:
        return Result("failed", "output_undecodable", exit_code=proc.returncode,
                      tail=tail("", err.decode("utf-8", "replace")), usage=used)
    stderr = err.decode("utf-8", "replace")
    code = proc.returncode
    if code < 0:
        return Result("failed", "killed", exit_code=code, tail=tail(stdout, stderr), usage=used)
    if code != 0:
        return Result("failed", failure_reason(stdout, stderr) or f"exit_{code}", exit_code=code,
                      tail=tail(stdout, stderr), usage=used)
    if _reports_error(stdout):
        return Result("failed", failure_reason(stdout, stderr) or "client_error", exit_code=code,
                      tail=tail(stdout, stderr), usage=used)
    return Result("done", None, stdout, exit_code=code, usage=used)


def _drain(pipe, sink: list, heard=None) -> None:
    try:
        for block in iter(lambda: pipe.read1(65536), b""):
            sink.append(block)
            if heard is not None:
                heard(block)
    except (OSError, ValueError):
        pass


def _write_input(pipe, text: str) -> None:
    try:
        with pipe:
            pipe.write(text.encode("utf-8"))
    except (OSError, ValueError):
        pass  # The client may have exited or been cancelled before consuming its whole prompt.


def _stop(proc, reason: str, readers=(), out=()) -> Result:
    _kill_tree(proc)
    try:
        proc.wait(timeout=_REAP)
    except (subprocess.TimeoutExpired, OSError):
        pass
    for reader in readers:
        reader.join(_REAP)
    return Result("failed", reason, usage=usage(b"".join(out).decode("utf-8", "replace")))

