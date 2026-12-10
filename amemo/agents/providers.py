"""Agent providers for the keeper, like Orca's Settings → Agents (plan 2026-12-08-amemo-keeper-agents, Task 5):
which CLIs are installed, whether the owner is signed in, and which models the connected account offers.

Every probe is bounded and sends no prompt, except exact(): saving a Claude alias runs one minimal turn to read the
exact ID from modelUsage. Model IDs come from the provider, never from free text. Checked 2026-12-08:
* Claude Code — `claude auth status` (JSON, exit 1 when signed out; email and subscriptionType when signed in), run
  without ANTHROPIC_API_KEY (agents.accounts.claude_env), so it reports the subscription login. There is no model
  listing command, and `claude models` is taken as a prompt. With the owner's API-key account: GET /v1/models;
  otherwise the aliases.
* Codex — `codex login status` (text on stdout or stderr), `codex debug models` (JSON catalogue of the account).
* OpenAI API — GET /v1/models with OPENAI_API_KEY (the codex-api client).
* OpenCode — `opencode models`: one provider/model per line.
* Antigravity — `agy` has no flag to pass an MCP config, restrict tools or ignore user settings. It is listed only
  when amemo has an executor for it and `agy help` names every flag in help_flags.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass

from ..maintenance import attest, executors
from . import accounts

TIMEOUT = 15
TTL = 600                                     # seconds a model list or an account state is reused
ALIASES = (("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku"))
OPENAI_TEXT = re.compile(r"^(?:gpt-|o[0-9])")
OPENAI_SKIP = ("audio", "realtime", "tts", "transcribe", "image", "search", "embedding", "moderation")


class ProviderError(ValueError):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code = status, code


@dataclass(frozen=True)
class Provider:
    id: str
    name: str
    client: str                            # executors client
    executable: str
    always: bool = True                    # listed even when not installed
    help_flags: tuple[str, ...] = ()       # otherwise listed only when `<executable> help` names all of them


REGISTRY = (
    Provider("claude", "Claude", "claude-code", "claude"),
    Provider("chatgpt", "ChatGPT", "codex", "codex"),
    Provider("openai", "OpenAI API", "codex-api", "codex"),
    Provider("opencode", "OpenCode", "opencode", "opencode"),
    Provider("antigravity", "Antigravity", "antigravity", "agy", always=False,
             help_flags=("--print", "--model", "--output-format", "--mcp-config", "--allowed-tools")),
)
BY_ID = {p.id: p for p in REGISTRY}
_cache: dict = {}


def reset() -> None:
    """Forget cached accounts, help texts and model lists (tests; the next read probes again)."""
    _cache.clear()


def _cached(key, refresh: bool, make):
    hit = _cache.get(key)
    if hit and not refresh and time.monotonic() - hit[0] < TTL:
        return hit[1]
    value = make()
    _cache[key] = (time.monotonic(), value)
    return value


def _which(p: Provider, env) -> str | None:
    return shutil.which(p.executable, path=env.get("PATH") or None)


def _probe(p: Provider, args: list[str], env) -> tuple[int | None, str, str]:
    """(exit code, stdout, stdout + stderr) of one prompt-free CLI call in an empty folder; None when it could not
    start or timed out."""
    from .chat import _client_env

    with tempfile.TemporaryDirectory(prefix="amemo-probe-") as tmp:
        try:
            res = subprocess.run([_which(p, env) or p.executable, *args], env=_client_env(env, p.client), cwd=tmp,
                                 stdin=subprocess.DEVNULL, capture_output=True, timeout=TIMEOUT)
        except (OSError, subprocess.SubprocessError):
            return None, "", ""
    out = res.stdout.decode("utf-8", "replace")
    return res.returncode, out, out + "\n" + res.stderr.decode("utf-8", "replace")


def _http_json(url: str, headers: dict) -> dict:
    request = urllib.request.Request(url, headers={**headers, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as res:
            return json.loads(res.read(8 * 1024 * 1024))
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise ProviderError(409, "auth_required", "the provider refused the API key") from None
        raise ProviderError(503, "models_unavailable", f"the provider answered {e.code}") from None
    except (OSError, ValueError):
        raise ProviderError(503, "models_unavailable", "the provider did not answer") from None


def _listed(p: Provider, env) -> bool:
    if p.client not in executors.SUPPORTED:
        return False
    if p.always:
        return True
    if _which(p, env) is None:
        return False
    code, _out, text = _cached(("help", p.id), False, lambda: _probe(p, ["help"], env))
    return code == 0 and all(flag in text for flag in p.help_flags)


def _account(p: Provider, env) -> dict:
    if _which(p, env) is None:
        return {"state": "missing", "label": None}
    if p.client == "codex-api":
        return {"state": "api_key" if env.get("OPENAI_API_KEY", "").strip() else "signed_out", "label": None}
    if p.client == "claude-code":
        code, out, _ = _probe(p, ["auth", "status"], env)
        try:
            data = json.loads(out)
        except ValueError:
            return {"state": "unknown" if code == 0 else "signed_out", "label": None}
        if code != 0 or not isinstance(data, dict) or not data.get("loggedIn"):
            return {"state": "signed_out", "label": None}
        if data.get("authMethod") in ("api_key", "api_key_helper"):
            return {"state": "api_key", "label": None}
        label = data.get("email") or data.get("orgName")
        plan = data.get("subscriptionType")
        return {"state": "signed_in", "label": label if isinstance(label, str) else None,
                "plan": plan if isinstance(plan, str) and plan else None}
    if p.client == "codex":
        code, _, text = _probe(p, ["login", "status"], env)
        if code == 0 and "Logged in using ChatGPT" in text:
            return {"state": "signed_in", "label": None}
        if code == 0 and "Logged in using an API key" in text:
            return {"state": "api_key", "label": None}
        return {"state": "signed_out", "label": None}
    if p.client == "opencode":
        try:
            return {"state": "signed_in" if _opencode(p, env)["models"] else "signed_out", "label": None}
        except ProviderError:
            return {"state": "signed_out", "label": None}
    return {"state": "unknown", "label": None}


def listing(env, *, refresh: bool = False) -> dict:
    """{providers: [AgentProvider]} in registry order. Account states are cached for TTL seconds."""
    out = []
    for p in REGISTRY:
        if not _listed(p, env):
            continue
        out.append({"id": p.id, "name": p.name, "client": p.client, "installed": _which(p, env) is not None,
                    "account": _cached(("account", p.id), refresh, lambda p=p: _account(p, env))})
    return {"providers": out}


def _exact(model_id: str, client: str) -> bool:
    try:
        attest.pin(model_id, client=client)
    except attest.Unpinned:
        return False
    return True


def _claude(p: Provider, env) -> dict:
    # only the key of an API-key account the owner chose; an ANTHROPIC_API_KEY of the service is not Claude Code's
    key = env.get(accounts.CLAUDE_KEY, "").strip()
    if not key:
        return {"source": "aliases", "models": [{"id": a, "label": label, "exact": False} for a, label in ALIASES]}
    data = _http_json("https://api.anthropic.com/v1/models?limit=1000",
                      {"x-api-key": key, "anthropic-version": "2023-06-01"})
    models = [{"id": m["id"], "label": m.get("display_name") or m["id"], "exact": True}
              for m in data.get("data", []) if isinstance(m, dict) and _exact(m.get("id"), "claude-code")]
    return {"source": "api", "models": models}


def _codex(p: Provider, env) -> dict:
    code, out, _ = _probe(p, ["debug", "models"], env)
    try:
        catalogue = json.loads(out)["models"] if code == 0 else None
    except (ValueError, KeyError, TypeError):
        catalogue = None
    if not isinstance(catalogue, list):
        raise ProviderError(503, "models_unavailable", "Codex did not list its models")
    models = [{"id": m["slug"], "label": m.get("display_name") or m["slug"], "exact": True}
              for m in catalogue if isinstance(m, dict) and m.get("visibility", "list") == "list"
              and _exact(m.get("slug"), "codex")]
    return {"source": "cli", "models": models}


def _openai(p: Provider, env) -> dict:
    key = env.get("OPENAI_API_KEY", "").strip()
    if not key:
        raise ProviderError(409, "auth_required", "set OPENAI_API_KEY for the amemo service")
    data = _http_json("https://api.openai.com/v1/models", {"Authorization": "Bearer " + key})
    ids = sorted(m["id"] for m in data.get("data", []) if isinstance(m, dict) and isinstance(m.get("id"), str)
                 and OPENAI_TEXT.match(m["id"]) and not any(s in m["id"] for s in OPENAI_SKIP)
                 and _exact(m["id"], "codex-api"))
    return {"source": "api", "models": [{"id": i, "label": i, "exact": True} for i in ids]}


def _opencode(p: Provider, env) -> dict:
    code, out, _ = _probe(p, ["models"], env)
    if code != 0:
        raise ProviderError(503, "models_unavailable", "OpenCode did not list its models")
    ids = [line.strip() for line in out.splitlines() if _exact(line.strip(), "opencode")]
    return {"source": "cli", "models": [{"id": i, "label": i, "exact": True} for i in ids]}


LISTERS = {"claude-code": _claude, "codex": _codex, "codex-api": _openai, "opencode": _opencode}


def models(provider_id: str, env, *, refresh: bool = False) -> dict:
    """ProviderModels of one listed, installed provider; cached for TTL seconds unless refresh."""
    p = BY_ID.get(provider_id)
    if p is None or p.client not in LISTERS or not _listed(p, env):
        raise ProviderError(404, "not_found", "unknown agent provider")
    if _which(p, env) is None:
        raise ProviderError(409, "executor_missing", f"{p.name} is not installed on the service computer")
    return _cached(("models", p.id), refresh, lambda: {"provider": p.id, **LISTERS[p.client](p, env)})


def exact(client: str, model: str, env) -> str:
    """The model ID to store. Provider IDs are exact already. A Claude alias (opus, sonnet, haiku) becomes the exact
    ID that one minimal headless turn reports in modelUsage; anything else is refused."""
    if client != "claude-code" or model not in dict(ALIASES):
        return model
    from .chat import _client_env

    claude = shutil.which("claude", path=env.get("PATH") or None) or "claude"
    cmd = [claude, "-p", "--model", model, "--output-format", "json", "--no-session-persistence",
           "--disable-slash-commands", "--setting-sources", "", "--strict-mcp-config",
           "--mcp-config", '{"mcpServers":{}}', "--tools", ""]
    with tempfile.TemporaryDirectory(prefix="amemo-alias-") as tmp:
        res = executors.spawn(cmd, env=_client_env(env, client), timeout=60, cwd=tmp,
                              input_text="Reply with the single word OK.")
    if res.state != "done":
        raise ProviderError(503, res.reason or "client_error", "Claude Code could not run the chosen model")
    try:
        usage = json.loads(res.stdout)["modelUsage"]
    except (ValueError, KeyError, TypeError):
        usage = None
    names = [m for m, info in (usage or {}).items()
             if isinstance(info, dict) and info.get("canonicalModel") == m and model in m and _exact(m, client)]
    if len(names) != 1:
        raise ProviderError(503, "model_unresolved", f"the alias {model} did not name one exact model")
    return names[0]


LOGIN = {"claude": ("claude", "/login"), "chatgpt": ("codex", "login"), "opencode": ("opencode", "auth", "login")}


def login(provider_id: str, env, *, windows: bool | None = None, popen=None) -> dict:
    """Open the provider's own sign-in in a terminal of this computer: on Windows `start cmd /k claude /login` (the
    service runs on the owner's desktop); elsewhere only the command to run. The terminal gets the environment
    without ANTHROPIC_API_KEY, so Claude Code signs in to the subscription, not to an API key."""
    p = BY_ID.get(provider_id)
    if p is None or provider_id not in LOGIN or not _listed(p, env):
        raise ProviderError(404, "not_found", "this provider has no sign-in command")
    command = " ".join(LOGIN[provider_id])
    windows = os.name == "nt" if windows is None else windows
    if not windows or _which(p, env) is None:
        return {"opened": False, "command": command}
    # signing in is always the subscription: no key at all, not even a chosen account's
    child = accounts.claude_env(accounts.drop_private(env)) if p.client == "claude-code" else accounts.drop_private(env)
    try:
        (popen or subprocess.Popen)(["cmd", "/c", "start", "", "cmd", "/k", *LOGIN[provider_id]], env=child,
                                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        return {"opened": False, "command": command}
    _cache.pop(("account", p.id), None)
    return {"opened": True, "command": command}
