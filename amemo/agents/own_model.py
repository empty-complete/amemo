"""One OpenAI-compatible address, for the person's questions in the panel only.

Only a check or an answer opens a connection. No program, tool, proxy or redirect between amemo and the address.
"""
from __future__ import annotations

import http.client
import json
import re
import time
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from .. import remote
from ..catalyst import spending
from ..maintenance import executors
from . import accounts, chat

OUTSIDE = 90
HERE = 300
LIST_TIMEOUT = 10
ANSWER_BYTES = 1 << 20
LIST_BYTES = 4 << 20
PROBE = 'Return only a JSON object for a note lookup about rain, in this form: {"search":"rain"}.'
WORKS = ("answers", "no_search")


@dataclass(frozen=True)
class Model:
    address: str
    key: str = field(repr=False)
    name: str

    def __post_init__(self):
        if (not isinstance(self.key, str) or len(self.key) > accounts.KEY_MAX
                or not re.fullmatch(r"[!-~]*", self.key)):
            raise chat.ChatError(400, "own_key_invalid", "the model key must be a token")
        if not _name(self.name, self.key):
            raise chat.ChatError(400, "own_name_invalid", "enter the model name")
        if (not isinstance(self.address, str) or len(self.address) > 2048 or not self.address.isprintable()
                or any(c in self.address for c in ("?", "#", "\\", " "))
                or (self.key and self.key in self.address)):
            raise chat.ChatError(400, "bad_address", "enter the model address")
        try:
            parts = urlsplit(self.address)
            host = self.host
            if (not host or parts.scheme not in ("http", "https") or parts.username is not None
                    or parts.port == 0 or parts.netloc.endswith(":")
                    or ("[" in parts.netloc and not re.fullmatch(r"\[[0-9a-fA-F:.]+\](?::[0-9]+)?", parts.netloc))
                    or not re.fullmatch(r"[a-z0-9.:-]+", host)
                    or (host in remote.LOOPBACK and parts.hostname != host)):
                raise ValueError
        except ValueError:
            raise chat.ChatError(400, "bad_address", "enter the model address") from None
        if parts.scheme == "http" and host not in remote.LOOPBACK:
            raise chat.ChatError(400, "not_https", "use https outside this computer")

    @property
    def host(self):
        return (urlsplit(self.address).hostname or "").encode("idna").decode("ascii").lower()

    @property
    def timeout(self):
        return HERE if self.host in remote.LOOPBACK else OUTSIDE


def _name(value, key):
    return (isinstance(value, str) and 0 < len(value) <= 156 and value.isprintable()
            and value == value.strip() and not (key and key in value))


def _request(model, end, *, prompt=None, cancel=None):
    """Only a status and parsed data. Even a bad HTTP status line or a diagnostic may repeat the key."""
    parts = urlsplit(model.address)
    port = parts.port or (443 if parts.scheme == "https" else 80)
    path = remote.request_path(parts).rstrip("/")
    headers = {"Accept": "application/json"}
    if model.key:
        headers["Authorization"] = "Bearer " + model.key
    if prompt is None:
        method, path, body, limit = "GET", path + "/models", None, LIST_BYTES
    else:
        method, path, limit = "POST", path + "/chat/completions", ANSWER_BYTES
        headers["Content-Type"] = "application/json"
        body = json.dumps({"model": model.name, "stream": False,
                           "messages": [{"role": "user", "content": prompt}]}).encode()
    status = 0
    try:
        with remote.checked(model.address, model.host, port, end, loopback=True, cancel=cancel) as (conn, expired):
            conn.set_debuglevel(0)
            conn.connect()
            # A local model can spend minutes loading before it sends its first byte.
            conn.sock.settimeout(max(end - time.monotonic(), 0.001))
            if expired or (cancel and cancel.is_set()):
                return 0, {}
            conn.request(method, path, body=body, headers=headers)
            with conn.getresponse() as response:
                status = response.status
                if status != 200 and status not in (400, 422):
                    return status, {}
                data = remote.parse_json(remote.read_bounded(response, limit, deadline=end))
            if not expired and isinstance(data, dict):
                return status, data
    except remote.RemoteError as exc:
        if exc.code == "address_private":
            raise chat.ChatError(400, "address_private", "the model address leads to a private network") from None
    except (OSError, ValueError, http.client.HTTPException):
        pass
    return status, {}


def _text(data, key):
    try:
        text = data["choices"][0]["message"]["content"]
    except (KeyError, TypeError, IndexError):
        return ""
    if not isinstance(text, str):
        return ""
    text = text.strip()
    while text.startswith("<think>"):
        text = text.partition("</think>")[2].strip()
    if not text or len(text) > chat.ANSWER_LIMIT or chat._broken(text) or (key and key in text):
        return ""
    return text


def _usage(data):
    row = data.get("usage")
    if isinstance(row, dict):
        return executors.openai_usage({"input_tokens": row.get("prompt_tokens"),
                                       "input_tokens_details": row.get("prompt_tokens_details"),
                                       "output_tokens": row.get("completion_tokens"),
                                       "output_tokens_details": row.get("completion_tokens_details")})


def _ask(model, prompt, end, cancel=None):
    started = spending.now()
    status, data = _request(model, end, prompt=prompt, cancel=cancel)
    text = _text(data, model.key) if status == 200 else ""
    error = data.get("error")
    code = error.get("code") if isinstance(error, dict) else None
    if cancel and cancel.is_set():
        reason = "cancelled"
    elif status in (401, 403):
        reason = "own_key_refused"
    elif status == 404 or (status in (400, 422) and code in ("model_not_found", "invalid_model")):
        reason = "own_no_model"
    else:
        reason = None if text else "own_silent"
    result = executors.Result("failed" if reason else "done", reason, usage=_usage(data))
    spending.note("own", model.name, started, result, key=model.key)
    if reason:
        raise chat.ChatError(503, reason, "the model did not answer")
    return text


def answer(model, prompt, cancel=None):
    return _ask(model, prompt, time.monotonic() + model.timeout, cancel)


def check(address, key, name):
    """The list is a convenience, never evidence for or against the requested model."""
    model = Model(address, key, name)
    end = time.monotonic() + model.timeout
    status, data = _request(model, min(end, time.monotonic() + LIST_TIMEOUT))
    offered = data.get("data") if status == 200 else None
    models = [m["id"] for m in offered if isinstance(m, dict) and _name(m.get("id"), key)] \
        if isinstance(offered, list) else []
    try:
        reply = _ask(model, PROBE, end)
    except chat.ChatError as exc:
        if exc.code not in ("own_key_refused", "own_no_model", "own_silent"):
            raise
        result = exc.code.removeprefix("own_")
    else:
        reply, _ = chat.split_theme(reply)
        choice = chat._reply_object(chat.split_followups(reply)[0])
        query = choice.get("search") if isinstance(choice, dict) else None
        result = "answers" if isinstance(query, str) and query.strip() else "no_search"
    return {"result": result, "models": models}
