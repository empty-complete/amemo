"""One text-only API request to a fixed provider. No tools, redirects, automatic retries or subprocess."""
from __future__ import annotations

import hashlib
import http.client
import json
from contextlib import closing

from ..maintenance.attest import ModelEvidence
from .dispatch import Refused

PROVIDERS = {"claude-api": "claude", "codex-api": "openai"}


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


def text_response(spec, credentials, instruction, inputs, parents, attempt):
    # The registered adapter supplies a hard token bound and the corresponding
    # monetary upper bound. Reserve UTF-8 bytes plus protocol overhead for input.
    if spec.client not in PROVIDERS or not spec.tokens or spec.calls != 1 or spec.cost is None:
        raise Refused("adapter_unavailable")
    user = json.dumps({"inputs": inputs, "dependencies": parents}, ensure_ascii=False)
    remaining = spec.tokens - len(user.encode()) - len(instruction.encode()) - 256
    if remaining < 16:
        raise Refused("input_limit")
    host, path, headers, body = _request(spec, credentials, instruction, user, min(remaining, 4096))
    with closing(http.client.HTTPSConnection(host, timeout=45)) as upstream:
        upstream.request("POST", path, json.dumps(body).encode(), {**headers, "Content-Type": "application/json"})
        with upstream.getresponse() as res:
            if res.status != 200:
                raise Refused("provider_refused")
            raw = res.read(262145)
            header = res.getheader("openai-model") if spec.client == "codex-api" else None
    if len(raw) > 262144:
        raise Refused("output_limit")
    reply = json.loads(raw)
    if not reply.get("id") or not reply.get("model"):
        raise Refused("incomplete_response")
    output, tokens = _answer(spec.client, reply)
    if not output:
        raise Refused("incomplete_response")
    models = tuple(sorted({reply["model"], header} if header else {reply["model"]}))
    observed = models == (spec.model,)
    evidence = ModelEvidence(spec.client, spec.model, spec.model if observed else None,
                             "observed" if observed else "unknown", hashlib.sha256(raw).hexdigest(),
                             str(attempt), models, None if observed else "model_mismatch")
    return "\n".join(output), evidence, tokens
