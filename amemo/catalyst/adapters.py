"""One text-only request: an API request to a fixed provider (no tools, redirects, automatic retries or
subprocess), or one headless turn of the owner's own Claude Code or Codex.

The sign-in turn reuses the keeper chat's command lines (agents.chat, maintenance.executors): documented options
only, no tools, no MCP servers, no user settings, nothing saved. The child keeps the client's own login; the
service never reads it. API keys of the service environment are removed, so a subscription is never billed to a key.
"""
from __future__ import annotations

import hashlib
import http.client
import json
import os
import re
import tempfile
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

from ..maintenance.attest import ModelEvidence
from . import spending
from .dispatch import Refused

PROVIDERS = {"claude-api": "claude", "codex-api": "openai"}
SIGNIN = ("claude-code", "codex")
SIGNIN_TIMEOUT = 75   # inside the 90-second step lease
API_KEYS = ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")
# A client turn that came back without an answer: the owner sees why. provider_refused only for no login or a missing
# program; any other failure (network, overload, crash, an unknown exit) is provider_failed and can be tried again.
TURN_CODES = {"timeout": "provider_timeout", "usage_limit": "provider_limit", "auth_required": "provider_refused",
              "executor_missing": "provider_refused", "spawn_failed": "provider_refused"}
REFUSED_TURN = ("provider_refused", "provider_limit", "provider_timeout", "provider_failed")
TEMPORARY = ("provider_failed", "provider_timeout")


RESET_MARGIN = timedelta(minutes=2)
RECENT = timedelta(minutes=15)


def reset_time(text, now=None):
    """The moment a client says its limit resets («resets 3pm», «try again in 2 hours», «…|1767225600»), or None."""
    now = now or datetime.now().astimezone()
    if m := re.search(r"\|(\d{10})\b", text):
        return datetime.fromtimestamp(int(m[1]), timezone.utc)
    if (m := re.search(r"try again in\s+(?:(\d+)\s*d(?:ays?)?\s*)?(?:(\d+)\s*h(?:ours?)?\s*)?(?:(\d+)\s*m)?", text, re.I)
            ) and any(m.groups()):
        return now + timedelta(days=int(m[1] or 0), hours=int(m[2] or 0), minutes=int(m[3] or 0))
    if m := re.search(r"(?:resets?|try again at)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?", text, re.I):
        hour, minute = int(m[1]), int(m[2] or 0)
        if m[3]:
            hour = hour % 12 + (12 if m[3].lower().startswith("p") else 0)
        if hour > 23 or minute > 59:
            return None
        # Clients name whole minutes: the real reset can be up to a minute later, so a margin follows the named
        # time; a time a few minutes ago means «soon», not tomorrow.
        at = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
        if at > now and now - (at - timedelta(days=1)) > RECENT:
            return at + RESET_MARGIN
        if at > now or now - at <= RECENT:     # also «11:59pm» read a minute after midnight
            return now + RESET_MARGIN
        return at + timedelta(days=1) + RESET_MARGIN
    return None


def _signin_command(spec, cwd, instruction, answer):
    from ..agents import chat
    from ..maintenance import executors
    if spec.client == "codex":
        return chat.codex_command(cwd, spec.model, answer, spec.effort, base=instruction)
    return executors.claude_turn_argv("claude", model=spec.model, mcp_config=executors.empty_mcp_config(cwd),
                                      effort=spec.effort)


def signin_response(spec, instruction, inputs, parents, attempt, *, env=None, spawn=None):
    """One headless turn of the owner's Claude Code or Codex. Model evidence: Claude Code names the serving model
    (observed); Codex does not (unknown), which is enough for a run but never for an independence claim."""
    from ..agents import accounts, chat
    from ..maintenance import executors
    if spec.client not in SIGNIN or spec.calls != 1:
        raise Refused("adapter_unavailable")
    user = json.dumps({"inputs": inputs, "dependencies": parents}, ensure_ascii=False)
    base = accounts.drop_private(os.environ if env is None else env)
    base = {k: v for k, v in base.items() if k.upper() not in API_KEYS}
    with tempfile.TemporaryDirectory(prefix="amemo-catalyst-") as tmp:
        cwd = Path(tmp)
        answer = cwd / "answer.txt"
        command = _signin_command(spec, cwd, instruction, answer)
        prompt = user if spec.client == "codex" else instruction + "\n\n" + user
        started = spending.now()
        result = (spawn or executors.spawn)(command, env=chat.client_env(base, spec.client, spec.model),
                                            timeout=SIGNIN_TIMEOUT, cwd=cwd, input_text=prompt)
        spending.note(spec.client, spec.model, started, result, effort=spec.effort)
        if result.state != "done":
            # A known outcome: no answer came back. "skipped" means nothing started (no run is counted).
            refused = Refused(TURN_CODES.get(result.reason, "provider_failed"))
            # no run is counted when nothing started, the client has no login or the subscription is at its limit
            refused.runs = 0 if result.state == "skipped" or result.reason in ("auth_required", "usage_limit") else 1
            refused.reset = reset_time(result.tail or "") if result.reason == "usage_limit" else None
            raise refused
        try:
            if spec.client == "codex":
                with answer.open(encoding="utf-8") as file:
                    text = file.read(262145)
            else:
                text = json.loads(result.stdout)["result"]
        except (OSError, ValueError, KeyError, TypeError):
            raise Refused("incomplete_response") from None
    if not isinstance(text, str) or not text.strip():
        raise Refused("incomplete_response")
    if len(text) > 262144:
        raise Refused("output_limit")
    evidence = executors.evidence(spec.client, spec.model, result.stdout, run_id=str(attempt))
    return text.strip(), evidence, None


def _request(spec, credentials, instruction, user, output_limit):
    if spec.client == "claude-api":
        body = {"model": spec.model, "system": instruction, "messages": [{"role": "user", "content": user}],
                "max_tokens": output_limit}
        if spec.effort:
            body["output_config"] = {"effort": spec.effort}
        return ("api.anthropic.com", "/v1/messages", {"x-api-key": credentials["ANTHROPIC_API_KEY"],
                                                       "anthropic-version": "2023-06-01"}, body)
    body = {"model": spec.model, "instructions": instruction, "input": user,
            "max_output_tokens": output_limit, "service_tier": "default", "store": False, "tools": []}
    if spec.effort:
        body["reasoning"] = {"effort": spec.effort}
    return "api.openai.com", "/v1/responses", {"Authorization": "Bearer " + credentials["OPENAI_API_KEY"]}, body


def _answer(client, reply):
    usage = reply.get("usage") or {}
    if client == "claude-api":
        if reply.get("type") != "message" or reply.get("role") != "assistant" or reply.get("stop_reason") != "end_turn":
            raise Refused("incomplete_response")
        parts = [p["text"] for p in reply["content"] if p.get("type") == "text"]
        tokens = None
        if "input_tokens" in usage and "output_tokens" in usage:
            tokens = sum(usage.get(k) or 0 for k in ("input_tokens", "output_tokens", "cache_read_input_tokens",
                                                      "cache_creation_input_tokens"))
        return parts, tokens
    if reply.get("status") != "completed" or reply.get("error"):
        raise Refused("incomplete_response")
    return ([part["text"] for item in reply["output"] if item.get("type") == "message"
             for part in item["content"] if part.get("type") == "output_text"], usage.get("total_tokens"))


def room(spec, instruction, inputs, parents):
    """What a request on an API key leaves for the answer: its token bound minus the UTF-8 bytes of the input, the
    instruction and the protocol. Under 16 nothing is sent (input_limit); jobs checks it before a step is sent."""
    user = json.dumps({"inputs": inputs, "dependencies": parents}, ensure_ascii=False)
    return spec.tokens - len(user.encode()) - len(instruction.encode()) - 256


def _note(spec, credentials, started, reply, reason):
    """The tokens of a request on the person's own key, also of one whose answer was refused here."""
    from ..maintenance import executors
    read = executors.anthropic_usage if spec.client == "claude-api" else executors.openai_usage
    reply = reply if isinstance(reply, dict) else {}
    named = reply.get("model")
    used = read(reply.get("usage"), named if isinstance(named, str) else None)
    spending.note(spec.client, spec.model, started,
                  executors.Result("failed" if reason else "done", reason, usage=used), effort=spec.effort,
                  key=credentials.get("ANTHROPIC_API_KEY" if spec.client == "claude-api" else "OPENAI_API_KEY"))


def text_response(spec, credentials, instruction, inputs, parents, attempt):
    # The registered adapter supplies a hard token bound and the corresponding
    # monetary upper bound. Reserve UTF-8 bytes plus protocol overhead for input.
    if spec.client in SIGNIN:
        return signin_response(spec, instruction, inputs, parents, attempt)
    if spec.client not in PROVIDERS or not spec.tokens or spec.calls != 1 or spec.cost is None:
        raise Refused("adapter_unavailable")
    user = json.dumps({"inputs": inputs, "dependencies": parents}, ensure_ascii=False)
    remaining = room(spec, instruction, inputs, parents)
    if remaining < 16:
        raise Refused("input_limit")
    host, path, headers, body = _request(spec, credentials, instruction, user, min(remaining, 4096))
    started, reply, reason = spending.now(), None, "provider_failed"
    try:
        reply, header, digest = _send(spec, host, path, headers, body)
        out = _text(spec, reply, header, digest, attempt)
        reason = None
        return out
    except Refused as refused:
        reason = refused.code
        raise
    finally:
        _note(spec, credentials, started, reply, reason)


def _send(spec, host, path, headers, body):
    """(the reply, the serving model the provider names in a header, sha256 of the raw reply)."""
    with closing(http.client.HTTPSConnection(host, timeout=45)) as upstream:
        upstream.request("POST", path, json.dumps(body).encode(), {**headers, "Content-Type": "application/json"})
        with upstream.getresponse() as res:
            if res.status != 200:
                raise Refused("provider_refused")
            raw = res.read(262145)
            header = res.getheader("openai-model") if spec.client == "codex-api" else None
    if len(raw) > 262144:
        raise Refused("output_limit")
    return json.loads(raw), header, hashlib.sha256(raw).hexdigest()


def _text(spec, reply, header, digest, attempt):
    if not reply.get("id") or not reply.get("model"):
        raise Refused("incomplete_response")
    output, tokens = _answer(spec.client, reply)
    if not output:
        raise Refused("incomplete_response")
    models = tuple(sorted({reply["model"], header} if header else {reply["model"]}))
    observed = models == (spec.model,)
    evidence = ModelEvidence(spec.client, spec.model, spec.model if observed else None,
                             "observed" if observed else "unknown", digest,
                             str(attempt), models, None if observed else "model_mismatch")
    return "\n".join(output), evidence, tokens
