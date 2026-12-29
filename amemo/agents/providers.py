"""Agent providers for the keeper, like Orca's Settings → Agents (plan 2026-12-08-amemo-keeper-agents, Task 5):
which CLIs are installed, whether the owner is signed in, and which models the connected account offers.

One provider per company; how the owner signs in is an account of that provider (agents.accounts): Claude — the
Claude Code sign-in or an Anthropic API key; OpenAI — the Codex sign-in or an OpenAI API key. The OpenAI client at run
time follows the active account: codex (sign-in) or codex-api (key).

Every probe is bounded and sends no prompt. Model IDs come from the client or the provider, never from free text.
Checked 2026-12-14:
* Claude Code 2.1.330 — `claude --setting-sources= auth status` (JSON, exit 1 when signed out). Models: the client's
  own list from its initialize handshake (`--input-format stream-json`, control request `initialize`; the answer is
  SDKControlInitializeResponse.models of the Agent SDK reference, code.claude.com/docs/en/agent-sdk/typescript:
  value, resolvedModel, displayName, supportedEffortLevels). No model turn runs. When the client does not answer:
  GET /v1/models with the owner's API-key account, else models-fallback.json (marked stale). Effort: `--effort`.
  Вход проверяется так же, как его увидит ход без окна: без ANTHROPIC_API_KEY и без собственных настроек Claude Code
  (--setting-sources=). Ключ, который дают только эти настройки (блок env или apiKeyHelper — apiKeySource в
  `auth status` без --setting-sources), или ANTHROPIC_API_KEY службы — не этот вход: строка — signed_out с note
  (settings_key, env_key).
* Codex 0.174 — `codex login status`; `codex debug models` (JSON catalogue of the account: slug, display_name,
  supported_reasoning_levels, default_reasoning_level). Effort: `-c model_reasoning_effort=…`
  (developers.openai.com/codex/config-reference).
* OpenAI with an API-key account — GET /v1/models (the codex-api client); effort levels from the Codex catalogue
  when Codex lists the same model.
* OpenCode — `opencode models`: one provider/model per line. OpenCode documents no listing of a model's variants
  (opencode.ai/docs/models: `provider/model#variant`), so it has no effort control here.
* Antigravity — `agy` has no flag to pass an MCP config, restrict tools or ignore user settings. It is listed only
  when amemo has an executor for it and `agy help` names every flag in help_flags.
"""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from ..maintenance import attest, executors
from . import accounts

log = logging.getLogger("amemo.agents")

TIMEOUT = 15
CHECK_TIMEOUT = 60                            # секунд на один ход без окна в exact()
TTL = 600                                     # seconds a model list or an account state is reused
UNKNOWN_TTL = 60                              # …and the state of a client that did not answer about its sign-in
UNKNOWN = {"state": "unknown", "label": None}
# псевдонимы Claude Code (code.claude.com/docs/en/model-config, «Model aliases»): сохраняется только точный ID
ALIASES = ("default", "best", "fable", "opus", "sonnet", "haiku")
EFFORT = re.compile(r"[a-z]{2,16}")
FALLBACK = Path(__file__).with_name("models-fallback.json")
INIT_ID = "amemo-models"
OPENAI_TEXT = re.compile(r"^(?:gpt-|o[0-9])")
OPENAI_SKIP = ("audio", "realtime", "tts", "transcribe", "image", "search", "embedding", "moderation")


class ProviderError(ValueError):
    def __init__(self, status: int, code: str, message: str, **extra):
        super().__init__(message)
        self.status, self.code, self.extra = status, code, extra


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
    Provider("openai", "OpenAI", "codex", "codex"),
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
    if hit and not refresh and time.monotonic() - hit[0] < (UNKNOWN_TTL if hit[1] == UNKNOWN else TTL):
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

    child = _client_env(env, p.client)
    with tempfile.TemporaryDirectory(prefix="amemo-probe-") as tmp:
        try:
            res = subprocess.run(executors.command_line([_which(p, env) or p.executable, *args], child), env=child,
                                 cwd=tmp, stdin=subprocess.DEVNULL, capture_output=True, timeout=TIMEOUT)
        except (OSError, subprocess.SubprocessError):
            return None, "", ""
    out = res.stdout.decode("utf-8", "replace")
    return res.returncode, out, out + "\n" + res.stderr.decode("utf-8", "replace")


CLAUDE_MODELS = "https://api.anthropic.com/v1/models?limit=1000"
OPENAI_MODELS = "https://api.openai.com/v1/models"


def _claude_headers(key: str) -> dict:
    return {"x-api-key": key, "anthropic-version": "2023-06-01"}


def _openai_headers(key: str) -> dict:
    return {"Authorization": "Bearer " + key}


def _answer(url: str, headers: dict) -> dict:
    request = urllib.request.Request(url, headers={**headers, "Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=TIMEOUT) as res:
        return json.loads(res.read(8 * 1024 * 1024))


def key_refused(provider: str, key) -> bool:
    """Does the provider say that it does not know this key? Asked before the key is kept. No answer is no refusal,
    nor is 403: a key may answer questions and still not list the models."""
    if provider not in accounts.KEY_PROVIDERS or not isinstance(key, str) or not key.strip():
        return False                                        # accounts.add says what is wrong
    url, headers = ((CLAUDE_MODELS, _claude_headers(key.strip())) if provider == "claude"
                    else (OPENAI_MODELS, _openai_headers(key.strip())))
    try:
        _answer(url, headers)
    except urllib.error.HTTPError as e:
        return e.code == 401
    except (OSError, ValueError):
        pass
    return False


def _http_json(url: str, headers: dict) -> dict:
    try:
        return _answer(url, headers)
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
    """Вход клиента. Проба, которая не запустилась или промолчала до конца срока (code None), о входе ничего не
    говорит: unknown, а не signed_out."""
    if _which(p, env) is None:
        return {"state": "missing", "label": None}
    if p.client == "claude-code":
        # ход без окна идёт с --setting-sources=, и проверка входа — тоже
        code, out, _ = _probe(p, ["--setting-sources=", "auth", "status"], env)
        data = _auth(out)
        if data is None:
            return UNKNOWN if code in (0, None) else {"state": "signed_out", "label": None}
        if code != 0 or not data.get("loggedIn"):
            note = _ignored_key(p, env)
            return {"state": "signed_out", "label": None, **({"note": note} if note else {})}
        if data.get("authMethod") in ("api_key", "api_key_helper"):
            return {"state": "api_key", "label": None}
        # subscriptionType is not read: no documented field tells the plans apart, and a wrong name is worse than none
        label = data.get("email") or data.get("orgName")
        return {"state": "signed_in", "label": label if isinstance(label, str) else None}
    if p.client == "codex":
        code, _, text = _probe(p, ["login", "status"], env)
        if code == 0 and "Logged in using ChatGPT" in text:
            return {"state": "signed_in", "label": None}
        if code == 0 and "Logged in using an API key" in text:
            return {"state": "api_key", "label": None}
        return UNKNOWN if code is None else {"state": "signed_out", "label": None}
    if p.client == "opencode":
        code, out, _ = _probe(p, ["models"], env)
        if code is None:
            return UNKNOWN
        return {"state": "signed_in" if code == 0 and _opencode_ids(out) else "signed_out", "label": None}
    return UNKNOWN


def _auth(out: str) -> dict | None:
    try:
        data = json.loads(out)
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def _ignored_key(p: Provider, env) -> str | None:
    """Почему Claude Code где-то выглядит вошедшим, а у хода без окна входа нет: env_key — в окружении службы есть
    ANTHROPIC_API_KEY или ANTHROPIC_AUTH_TOKEN, их amemo не передаёт; settings_key — ключ дают собственные настройки
    Claude Code (блок env или apiKeyHelper), а ход без окна их не читает. Иначе None."""
    if any(k.upper() in accounts.CLAUDE_STRIP and str(v).strip() for k, v in env.items()):
        return "env_key"
    code, out, _ = _probe(p, ["auth", "status"], env)
    data = _auth(out) or {}
    if code == 0 and data.get("loggedIn") and data.get("apiKeySource") in ("ANTHROPIC_API_KEY", "apiKeyHelper"):
        return "settings_key"
    return None


def row(p: Provider, env, *, refresh: bool = False) -> dict | None:
    """AgentProvider of one provider; None — it is not listed on this computer. A silent client holds it for TIMEOUT
    seconds per probe."""
    if not _listed(p, env):
        return None
    return {"id": p.id, "name": p.name, "client": p.client, "installed": _which(p, env) is not None,
            "account": _cached(("account", p.id), refresh, lambda: _account(p, env))}


def listing(env, *, refresh: bool = False) -> dict:
    """{providers: [AgentProvider]} in registry order. Account states are cached for TTL seconds."""
    rows = [row(p, env, refresh=refresh) for p in REGISTRY]
    return {"providers": [r for r in rows if r is not None]}


def known_account(provider: str) -> dict | None:
    """The last account state read, however old; None — not read yet, or forgotten with the chosen account."""
    hit = _cache.get(("account", provider))
    return hit[1] if hit else None


def _exact(model_id: str, client: str) -> bool:
    try:
        attest.pin(model_id, client=client)
    except attest.Unpinned:
        return False
    return True


def _model(model_id: str, label: str | None = None, *, aliases=(), efforts=(), default_effort=None) -> dict:
    """Одна строка списка: точный ID, имя, псевдонимы, которые сейчас указывают на неё, и уровни усилия."""
    return {"id": model_id, "label": label or model_id, "exact": True, "aliases": list(aliases),
            "efforts": [e for e in efforts if isinstance(e, str) and EFFORT.fullmatch(e)],
            "default_effort": default_effort if isinstance(default_effort, str) and default_effort in efforts else None}


def _claude_init(p: Provider, env, timeout: float = TIMEOUT) -> list | None:
    """Список моделей, который Claude Code отдаёт при рукопожатии initialize, без хода модели; None — не ответил."""
    from .chat import _client_env

    child = _client_env(env, p.client)
    request = json.dumps({"type": "control_request", "request_id": INIT_ID, "request": {"subtype": "initialize"}})
    with tempfile.TemporaryDirectory(prefix="amemo-probe-") as tmp:
        argv = executors.claude_init_argv(_which(p, env) or p.executable,
                                          mcp_config=executors.empty_mcp_config(Path(tmp)))
        try:
            res = subprocess.run(executors.command_line(argv, child), env=child, cwd=tmp,
                                 input=(request + "\n").encode(), capture_output=True, timeout=timeout)
        except (OSError, subprocess.SubprocessError):
            return None
    for line in res.stdout.decode("utf-8", "replace").splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        answer = event.get("response") if isinstance(event, dict) and event.get("type") == "control_response" else None
        if (isinstance(answer, dict) and answer.get("subtype") == "success"
                and answer.get("request_id", INIT_ID) == INIT_ID):
            models = (answer.get("response") or {}).get("models")
            return models if isinstance(models, list) else None
    return None


def _claude_entries(raw: list) -> list[dict]:
    """Строки initialize, сведённые к точным ID: у каждого точного ID — его имя, псевдонимы и уровни усилия."""
    out: dict[str, dict] = {}
    for m in raw:
        if not isinstance(m, dict) or not isinstance(m.get("value"), str):
            continue
        value = m["value"]
        model_id = m.get("resolvedModel") if isinstance(m.get("resolvedModel"), str) else value
        if not _exact(model_id, "claude-code"):
            continue                       # [1m] и прочие варианты одной модели
        levels = m.get("supportedEffortLevels") if m.get("supportsEffort") else None
        entry = out.setdefault(model_id, _model(model_id, efforts=levels if isinstance(levels, list) else ()))
        if value != model_id:
            entry["aliases"].append(value)
        name = m.get("displayName")
        if isinstance(name, str) and name and value != "default" and (entry["label"] == model_id or value == model_id):
            entry["label"] = name
    return list(out.values())


def _fallback(provider: str) -> dict:
    data = json.loads(FALLBACK.read_text(encoding="utf-8"))
    models = [_model(m["id"], m["label"], aliases=m.get("aliases", ()), efforts=m.get("efforts", ()))
              for m in data[provider]]
    return {"source": "fallback", "stale": True, "checked": data["checked"], "models": models}


def _claude(p: Provider, env) -> dict:
    raw = _claude_init(p, env)
    if raw is not None:
        models = _claude_entries(raw)
        if models:
            return {"source": "cli", "models": models}
    # only the key of an API-key account the owner chose; an ANTHROPIC_API_KEY of the service is not Claude Code's
    key = env.get(accounts.CLAUDE_KEY, "").strip()
    if not key:
        return _fallback("claude")
    data = _http_json(CLAUDE_MODELS, _claude_headers(key))
    models = [_model(m["id"], m.get("display_name"))
              for m in data.get("data", []) if isinstance(m, dict) and _exact(m.get("id"), "claude-code")]
    return {"source": "api", "models": models}


def _codex_catalogue(p: Provider, env) -> list | None:
    code, out, _ = _probe(p, ["debug", "models"], env)
    try:
        catalogue = json.loads(out)["models"] if code == 0 else None
    except (ValueError, KeyError, TypeError):
        catalogue = None
    entries = catalogue if isinstance(catalogue, list) else None
    if entries is not None:
        _cache[("pictures", client(p.id, env))] = (time.monotonic(), {
            m["slug"] for m in entries if isinstance(m, dict) and isinstance(m.get("slug"), str)
            and isinstance(m.get("input_modalities"), list) and "image" in m["input_modalities"]})
    return entries


PICTURE_CLIENTS = ("claude-code", "codex", "codex-api")


def _save_pictures(state, name, marks):
    """Only model ids from a successful catalogue. No account data, keys or prompts."""
    if state is None or name not in PICTURE_CLIENTS:
        return
    try:
        state.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=state, mode="w", encoding="utf-8", delete=False) as out:
            json.dump(sorted(marks), out)
        os.replace(out.name, state / f"chat-pictures-{name}.json")
    except OSError:
        log.warning("picture capabilities could not be cached")


def restore_pictures(state):
    """On a cold cache read the last local catalogues without probing a client."""
    for name in PICTURE_CLIENTS:
        key = ("pictures", name)
        if key in _cache:
            continue
        path = state / f"chat-pictures-{name}.json"
        try:
            values = json.loads(path.read_text(encoding="utf-8")) if path.stat().st_size <= 256 * 1024 else []
            marks = set(values) if isinstance(values, list) and all(isinstance(v, str) for v in values) else set()
        except (ValueError, OSError):
            marks = set()
        _cache.setdefault(key, (time.monotonic(), marks))


def pictures(client_name: str, model: str) -> bool:
    """Only proven image inputs. Reading the chat never starts a client to probe its models."""
    if client_name == "claude-code":
        if not re.fullmatch(r"claude-(?:opus|sonnet|haiku|fable)-[0-9][0-9.-]*", model or ""):
            return False
        if efforts(client_name, model) is not None or any(m["id"] == model for m in _fallback("claude")["models"]):
            return True
    if client_name in PICTURE_CLIENTS:
        return model in _cache.get(("pictures", client_name), (None, ()))[1]
    return False


def _codex_entry(m: dict, model_id: str | None = None) -> dict:
    levels = [r.get("effort") for r in m.get("supported_reasoning_levels") or () if isinstance(r, dict)]
    return _model(model_id or m["slug"], m.get("display_name"), efforts=levels,
                  default_effort=m.get("default_reasoning_level"))


def _codex(p: Provider, env) -> dict:
    catalogue = _codex_catalogue(p, env)
    if catalogue is None:
        raise ProviderError(503, "models_unavailable", "Codex did not list its models")
    models = [_codex_entry(m) for m in catalogue if isinstance(m, dict) and m.get("visibility", "list") == "list"
              and _exact(m.get("slug"), "codex")]
    return {"source": "cli", "models": models}


def _openai(p: Provider, env) -> dict:
    key = env.get("OPENAI_API_KEY", "").strip()
    if not key:
        raise ProviderError(409, "auth_required", "add an OpenAI API key account")
    data = _http_json(OPENAI_MODELS, _openai_headers(key))
    ids = sorted(m["id"] for m in data.get("data", []) if isinstance(m, dict) and isinstance(m.get("id"), str)
                 and OPENAI_TEXT.match(m["id"]) and not any(s in m["id"] for s in OPENAI_SKIP)
                 and _exact(m["id"], "codex-api"))
    # уровни усилия знает каталог Codex; ключ API их не называет
    known = {m.get("slug"): m for m in (_codex_catalogue(p, env) or ()) if isinstance(m, dict)}
    return {"source": "api", "models": [_codex_entry(known[i], i) if i in known else _model(i) for i in ids]}


def _opencode_ids(out: str) -> list[str]:
    return [line.strip() for line in out.splitlines() if _exact(line.strip(), "opencode")]


def _opencode(p: Provider, env) -> dict:
    code, out, _ = _probe(p, ["models"], env)
    if code != 0:
        raise ProviderError(503, "models_unavailable", "OpenCode did not list its models")
    return {"source": "cli", "models": [_model(i) for i in _opencode_ids(out)]}


LISTERS = {"claude-code": _claude, "codex": _codex, "codex-api": _openai, "opencode": _opencode}


def client(provider_id: str, env) -> str | None:
    """Клиент, которым провайдер работает сейчас: у OpenAI он следует активной учётной записи."""
    p = BY_ID.get(provider_id)
    if p is None:
        return None
    return accounts.openai_client(env) if p.id == "openai" else p.client


def models(provider_id: str, env, *, refresh: bool = False, state=None) -> dict:
    """ProviderModels of one listed, installed provider; cached for TTL seconds unless refresh. stale — the client
    gave no list, and the list is the dated fallback file."""
    p = BY_ID.get(provider_id)
    if p is None or p.client not in LISTERS or not _listed(p, env):
        raise ProviderError(404, "not_found", "unknown agent provider")
    if _which(p, env) is None:
        raise ProviderError(409, "executor_missing", f"{p.name} is not installed on the service computer")
    kind = client(p.id, env)

    def read():
        key = ("pictures", kind)
        previous = _cache.get(key)
        result = {"provider": p.id, "client": kind, "stale": False, "checked": None, **LISTERS[kind](p, env)}
        if kind == "claude-code" and not result["stale"]:
            _cache[key] = (time.monotonic(), {m["id"] for m in result["models"]})
        if key in _cache and _cache[key] is not previous:
            _save_pictures(state, kind, _cache[key][1])
        return result

    return _cached(("models", p.id, kind), refresh, read)


def efforts(client_name: str, model_id: str) -> list[str] | None:
    """Уровни усилия модели по последнему списку провайдера в кэше; None — списка нет, проверить нечем."""
    for (kind, *rest), (_at, value) in list(_cache.items()):
        if kind == "models" and rest and rest[-1] == client_name:
            for m in value.get("models", ()):
                if m["id"] == model_id:
                    return m["efforts"]
    return None


CLIENT_NAMES = {"claude-code": "Claude Code", "codex": "Codex", "codex-api": "Codex", "opencode": "OpenCode"}

# Неудача выбранной модели: по коду на причину. Интерфейс переводит код (error.code.<код>); этот английский текст —
# подробность для агентов, журнала и английского интерфейса.
FAILURES = {
    "agent_missing": "{name} was not found on the computer where amemo runs. Install it there, or add its folder to "
                     "the PATH of the amemo service, then try again.",
    "agent_signed_out": "{name} is not signed in on the computer where amemo runs. Sign in there (for Claude Code: "
                        "run claude, then /login), not inside WSL or on another computer, then try again.",
    "agent_key_ignored": "{name} here signs in only with {source}, which amemo does not pass to the agent. Sign in "
                         "with claude, then /login, on this computer, or add the key as an API-key account in "
                         "Catalyst settings.",
    "agent_key_refused": "{name} refused the chosen account or API key. Check the key, or choose another account.",
    "agent_model_unavailable": "The model is not available to the account {name} uses here. Choose another model.",
    "agent_limit": "{name} hit a rate or usage limit. Try again later, or choose another model.",
    "agent_timeout": "{name} did not finish within {seconds} seconds. Try again.",
    "agent_bad_output": "{name} printed something other than the expected JSON result. Update it, then try again.",
    "agent_failed": "{name} stopped with exit code {exit_code}. Try again; the service log has the details.",
}
_SOURCES = {"env_key": "ANTHROPIC_API_KEY of the amemo service",
            "settings_key": "a key from its own settings (env or apiKeyHelper)"}


def _failure_code(res, client: str, child_env, env) -> tuple[str, str | None]:
    """(код FAILURES, note) для неудачного executors.Result."""
    reason = res.reason or ""
    if reason in ("executor_missing", "spawn_failed"):
        return "agent_missing", None
    if reason == "timeout":
        return "agent_timeout", None
    if reason == "auth_required":
        if client == "claude-code" and child_env.get("ANTHROPIC_API_KEY"):
            return "agent_key_refused", None
        if client == "codex-api":
            return "agent_key_refused", None
        note = _ignored_key(BY_ID["claude"], env) if client == "claude-code" else None
        return ("agent_key_ignored", note) if note else ("agent_signed_out", None)
    if reason == "usage_limit":
        return "agent_limit", None
    if reason == "model_unavailable":
        return "agent_model_unavailable", None
    if reason in ("output_undecodable", "malformed_output"):
        return "agent_bad_output", None
    return "agent_failed", None


def failure(res, client: str, model: str, child_env, env) -> ProviderError:
    """ProviderError, который видит человек, когда выбранная модель не запустилась: код причины, что делать и
    очищенный конец вывода клиента (расширения client_output, exit_code). В журнал службы — то же и исходная причина;
    окружение — никогда."""
    code, note = _failure_code(res, client, child_env, env)
    name = CLIENT_NAMES.get(client, client)
    exit_code = res.exit_code
    text = FAILURES[code].format(name=name, seconds=CHECK_TIMEOUT, source=_SOURCES.get(note, ""),
                                 exit_code="unknown" if exit_code is None else exit_code)
    if res.tail:
        text += f" {name} said: {res.tail}"
    log.warning("checking %s model %s failed: %s (reason %s, exit code %s); client said: %s",
                name, model, code, res.reason, exit_code, res.tail or "nothing")
    extra = {"client_output": res.tail or None, "exit_code": exit_code}
    if note:
        extra["note"] = note
    return ProviderError(503, code, text, **extra)


def exact(client: str, model: str, env, effort: str | None = None) -> str:
    """The model ID to store. Provider IDs are exact already. A Claude alias (opus, fable, …) becomes the exact ID
    the client names for it in its initialize answer, without a model turn. Only a client that does not answer runs
    one minimal headless turn and reads the ID from modelUsage. Anything else is refused. Неудачный ход — failure():
    почему и что сказал клиент."""
    if client != "claude-code" or model not in ALIASES:
        return model
    raw = _claude_init(BY_ID["claude"], env, timeout=min(TIMEOUT, CHECK_TIMEOUT))
    named = [m["id"] for m in _claude_entries(raw or []) if model in m["aliases"]]
    if len(named) == 1:
        return named[0]
    from ..catalyst import spending
    from .chat import _client_env

    child = _client_env(env, client)
    claude = shutil.which("claude", path=executors._path_of(child)) or "claude"
    with tempfile.TemporaryDirectory(prefix="amemo-alias-") as tmp:
        cmd = executors.claude_turn_argv(claude, model=model, mcp_config=executors.empty_mcp_config(Path(tmp)),
                                         effort=effort)
        started = spending.now()
        res = executors.spawn(cmd, env=child, timeout=CHECK_TIMEOUT, cwd=tmp,
                              input_text="Reply with the single word OK.")
        spending.note(client, model, started, res, effort=effort, key=spending.key_of(client, child))
    if res.state != "done":
        raise failure(res, client, model, child, env)
    try:
        usage = json.loads(res.stdout)["modelUsage"]
    except (ValueError, KeyError, TypeError):
        usage = None
    if not isinstance(usage, dict):
        raise failure(executors.Result("failed", "malformed_output", exit_code=res.exit_code,
                                       tail=executors.tail("", res.stdout)), client, model, child, env)
    names = [m for m, info in usage.items()
             if isinstance(info, dict) and info.get("canonicalModel") == m and model in m and _exact(m, client)]
    if len(names) != 1:
        raise ProviderError(503, "model_unresolved", f"the alias {model} did not name one exact model")
    return names[0]


LOGIN = {"claude": ("claude", "/login"), "openai": ("codex", "login"), "opencode": ("opencode", "auth", "login")}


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
