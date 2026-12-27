"""Codex custom Responses provider with run-local, independently collected model evidence.

The child receives a loopback URL. Only this process holds the OpenAI API key. Forward one fixed route to
OpenAI over validated TLS. Inspect the provider's completed Responses envelopes as they pass, retaining
only IDs, model names and token counts in memory. An incomplete request, retry or ambiguous stream cannot attest.
"""
from __future__ import annotations

import hashlib
import http.client
import json
import secrets
import threading
from contextlib import closing, contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .attest import ModelEvidence

MAX_BODY = 32 * 1024 * 1024
TOKEN_ENV = "AMEMO_CODEX_RELAY_TOKEN"
MAX_LINE = 16 * 1024 * 1024


def provider_args(url, *, key_env=TOKEN_ENV):
    settings = ['model_provider="amemo"', 'model_providers.amemo.name="OpenAI Responses"',
                'model_providers.amemo.base_url=' + json.dumps(url), 'model_providers.amemo.wire_api="responses"',
                'model_providers.amemo.supports_websockets=false', 'model_providers.amemo.requires_openai_auth=false']
    settings.append("model_providers.amemo.env_key=" + json.dumps(key_env))
    return [arg for setting in settings for arg in ("-c", setting)]


class Observations:
    def __init__(self):
        self.results = []
        self.used = []                           # tokens of each exchange; None — the provider named none
        self.lock = threading.Lock()

    def begin(self):
        with self.lock:
            self.results.append(None)
            self.used.append(None)
            return len(self.results) - 1

    def complete(self, index, response_id, models, usage=None):
        with self.lock:
            self.results[index] = (response_id, tuple(sorted(models)))
            self.used[index] = usage

    def refused(self, index):
        """The provider answered with an error: this exchange used nothing."""
        from .executors import Usage

        with self.lock:
            self.used[index] = Usage(0, 0, 0, 0, 0)

    def usage(self):
        """Tokens of the whole run, also of a failed one; None when one exchange did not say."""
        from .executors import together

        with self.lock:
            return together(self.used)

    def evidence(self, requested, stdout, run_id):
        from .executors import _strict_json

        with self.lock:
            results = tuple(self.results)
        reason = "no_model"
        models = tuple(sorted({m for row in results if row for m in row[1]}))
        try:
            events = [_strict_json(line)["type"] for line in stdout.splitlines()]
        except (ValueError, KeyError, TypeError, RecursionError):
            events = []
        if (events[:2] != ["thread.started", "turn.started"] or events[-1:] != ["turn.completed"] or
                any(t not in ("item.started", "item.updated", "item.completed") for t in events[2:-1])):
            reason = "run_failed"
        elif results and all(results) and len({row[0] for row in results}) == len(results):
            if models == (requested,):
                reason = None
            elif models:
                reason = "multiple_models" if len(models) > 1 else "model_mismatch"
        digest = hashlib.sha256(json.dumps(results).encode() + b"\0" + stdout.encode()).hexdigest()
        return ModelEvidence("codex-api", requested, requested if reason is None else None,
                             "observed" if reason is None else "unknown", digest, run_id, models, reason)


def _events(upstream, downstream):
    """Stream SSE verbatim and yield JSON data only at a complete event boundary."""
    from .executors import _strict_json

    data = bytearray()
    while line := upstream.readline(MAX_LINE + 1):
        if len(line) > MAX_LINE:
            raise ValueError("SSE line too long")
        downstream.write(line)
        line = line.rstrip(b"\r\n")
        if line.startswith(b"data:"):
            data.extend(line[5:].lstrip(b" ") + b"\n")
            if len(data) > MAX_LINE:
                raise ValueError("SSE event too long")
        elif not line and data:
            payload = bytes(data).strip()
            data.clear()
            if payload != b"[DONE]":
                yield _strict_json(payload)
    if data:
        raise ValueError("partial event")


def _stream(upstream, downstream):
    from .executors import openai_usage

    models = set()

    def headers(values):
        for name, value in values:
            if name.lower() in ("openai-model", "x-openai-model"):
                if not isinstance(value, str) or not value:
                    raise ValueError("invalid serving model header")
                models.add(value)

    headers(upstream.getheaders())
    response_id = used = None
    for event in _events(upstream, downstream):
        kind = event["type"]
        if response_id or kind in ("error", "response.failed", "response.incomplete"):
            raise ValueError("unexpected event")
        if "headers" in event:
            headers(event["headers"].items())
        if kind in ("response.created", "response.in_progress", "response.completed"):
            response = event["response"]
            if "headers" in response:
                headers(response["headers"].items())
            if response.get("model"):
                models.add(response["model"])
            if kind == "response.completed":
                if response.get("status") != "completed" or response.get("error"):
                    raise ValueError("incomplete response")
                response_id = response["id"]
                if (not isinstance(response_id, str) or not response_id or
                        not isinstance(response.get("model"), str) or not response["model"]):
                    raise ValueError("missing response identity")
                used = openai_usage(response.get("usage"), response["model"])
    if not response_id:
        raise ValueError("missing completion")
    return response_id, models, used


@contextmanager
def provider(key, model):
    from .executors import _strict_json

    token = secrets.token_urlsafe(32)
    observed = Observations()

    class Server(ThreadingHTTPServer):
        daemon_threads = False  # join handlers before taking the evidence snapshot

    class Relay(BaseHTTPRequestHandler):
        timeout = 15

        def log_message(self, *_):
            pass

        def do_POST(self):
            if self.path != "/v1/responses":
                self.send_error(404)
                return
            supplied = self.headers.get("Authorization", "").encode("latin-1")
            if not secrets.compare_digest(supplied, ("Bearer " + token).encode()):
                self.send_error(403)
                return
            index = observed.begin()
            started = False
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= MAX_BODY or self.headers.get("Transfer-Encoding"):
                    self.send_error(400)
                    return
                raw = self.rfile.read(length)
                request = _strict_json(raw)
                if request.get("model") != model or request.get("stream") is not True:
                    self.send_error(400)
                    return
                request["store"] = False
                headers = {"Authorization": "Bearer " + key, "Content-Type": "application/json",
                           "Accept": "text/event-stream"}
                with closing(http.client.HTTPSConnection("api.openai.com", timeout=90)) as conn:
                    conn.request("POST", "/v1/responses", body=json.dumps(request).encode(), headers=headers)
                    with conn.getresponse() as res:
                        self.send_response(res.status)
                        content_type = res.getheader("Content-Type") or ""
                        self.send_header("Content-Type", content_type)
                        self.end_headers()
                        started = True
                        if res.status != 200 or content_type.split(";")[0].strip() != "text/event-stream":
                            if res.status != 200:
                                observed.refused(index)
                            self.wfile.write(res.read(65536))
                            return
                        response_id, models, used = _stream(res, self.wfile)
                        observed.complete(index, response_id, models, used)
            except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError, AttributeError, RecursionError):
                if not started:
                    self.send_error(502)

    with Server(("127.0.0.1", 0), Relay) as server:
        server.handle_error = lambda *_: None  # never log client data, URLs or provider errors
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/v1", token, observed
        finally:
            server.shutdown()
            thread.join()
