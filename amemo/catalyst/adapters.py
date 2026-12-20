"""One text-only Responses call to a fixed API. No model-specified URLs, tools, retries or subprocess."""
from __future__ import annotations

import hashlib
import http.client
import json
from contextlib import closing

from ..maintenance.attest import ModelEvidence
from .dispatch import Refused


def text_response(spec, credentials, instruction, inputs, parents, attempt):
    # The registered adapter supplies a hard token bound and the corresponding
    # monetary upper bound. Reserve UTF-8 bytes plus protocol overhead for input.
    if spec.client != "codex-api" or not spec.tokens or spec.calls != 1 or spec.cost is None:
        raise Refused("adapter_unavailable")
    user = json.dumps({"inputs": inputs, "dependencies": parents}, ensure_ascii=False)
    remaining = spec.tokens - len(user.encode()) - len(instruction.encode()) - 256
    if remaining < 16:
        raise Refused("input_limit")
    request = {"model": spec.model, "instructions": instruction, "input": user,
               "max_output_tokens": min(remaining, 4096), "store": False, "tools": []}
    if spec.effort:
        request["reasoning"] = {"effort": spec.effort}
    with closing(http.client.HTTPSConnection("api.openai.com", timeout=45)) as upstream:
        upstream.request("POST", "/v1/responses", json.dumps(request).encode(),
                         {"Authorization": "Bearer " + credentials["OPENAI_API_KEY"], "Content-Type": "application/json"})
        with upstream.getresponse() as res:
            if res.status != 200:
                raise Refused("provider_refused")
            raw = res.read(262145)
            header = res.getheader("openai-model")
    if len(raw) > 262144:
        raise Refused("output_limit")
    reply = json.loads(raw)
    if reply.get("status") != "completed" or not reply.get("id") or not reply.get("model"):
        raise Refused("incomplete_response")
    models = tuple(sorted({reply["model"], header} if header else {reply["model"]}))
    observed = models == (spec.model,)
    evidence = ModelEvidence(spec.client, spec.model, spec.model if observed else None,
                             "observed" if observed else "unknown", hashlib.sha256(raw).hexdigest(),
                             str(attempt), models, None if observed else "model_mismatch")
    output = [part["text"] for item in reply["output"] if item.get("type") == "message"
              for part in item["content"] if part.get("type") == "output_text"]
    if not output:
        raise Refused("incomplete_response")
    return "\n".join(output), evidence, reply.get("usage", {}).get("total_tokens")
