"""One OpenAI-compatible address for the person's panel questions and spoken changes.

Only a check or an answer opens a connection. No program, tool, proxy or redirect between amemo and the address.
"""
from __future__ import annotations

import hashlib
import http.client
import json
import re
import time
from dataclasses import dataclass, field
from datetime import timezone
from threading import Lock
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
    without_search: bool = False

    def __post_init__(self):
        if (not isinstance(self.key, str) or len(self.key) > accounts.KEY_MAX
                or not re.fullmatch(r"[!-~]*", self.key)):
            raise chat.ChatError(400, "own_key_invalid", "the model key must be a token")
        if not _name(self.name, self.key):
            raise chat.ChatError(400, "own_name_invalid", "enter the model name")
        if (not isinstance(self.address, str) or len(self.address) > 2048 or not self.address.isprintable()
                or any(c in self.address for c in ("?", "#", "\\", " "))
                or _contains_key(self.address, self.key)):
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


def _contains_key(value, key):
    # Short placeholders such as "ollama" can also be the host, a model name or an ordinary word.
    return len(key) >= accounts.KEY_MIN and key in value


def _name(value, key):
    return (isinstance(value, str) and 0 < len(value) <= 156 and value.isprintable()
            and value == value.strip() and not _contains_key(value, key))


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
    status = None
    try:
        with remote.checked(model.address, model.host, port, end, loopback=True, cancel=cancel) as (conn, expired):
            conn.set_debuglevel(0)
            conn.connect()
            # A local model can spend minutes loading before it sends its first byte.
            conn.sock.settimeout(max(end - time.monotonic(), 0.001))
            if expired or (cancel and cancel.is_set()):
                return None, {}
            conn.request(method, path, body=body, headers=headers)
            status = 0  # sent, no headers yet: stopping an answer here can still cost tokens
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
    start = 0
    while True:
        while start < len(text) and text[start].isspace():
            start += 1
        if not text.startswith("<think>", start):
            break
        end = text.find("</think>", start + len("<think>"))
        if end == -1:
            return ""
        start = end + len("</think>")
    text = text[start:].rstrip()
    if not text or len(text) > chat.ANSWER_LIMIT or chat._broken(text):
        return ""
    return text.replace(key, accounts.hint(key)) if _contains_key(text, key) else text


def _usage(data):
    row = data.get("usage")
    if isinstance(row, dict):
        return executors.openai_usage({"input_tokens": row.get("prompt_tokens"),
                                       "input_tokens_details": row.get("prompt_tokens_details"),
                                       "output_tokens": row.get("completion_tokens"),
                                       "output_tokens_details": row.get("completion_tokens_details")})


def _missing_model(error):
    """Some providers give only the HTTP status as their code. Their message may contain the key."""
    if not isinstance(error, dict):
        return False
    if error.get("code") in ("model_not_found", "invalid_model"):
        return True
    message = error.get("message")
    return isinstance(message, str) and re.search(
        r"\bnot a valid model\b|\bmodel\b.{0,512}\b(?:not found|does not exist)\b", message, re.I) is not None


def _ask(model, prompt, end, cancel=None):
    started = spending.now()
    status, data = _request(model, end, prompt=prompt, cancel=cancel)
    text = _text(data, model.key) if status == 200 else ""
    if cancel and cancel.is_set():
        reason = "cancelled"
    elif status in (401, 403):
        reason = "own_key_refused"
    elif status == 404 or (status in (400, 422) and _missing_model(data.get("error"))):
        reason = "own_no_model"
    else:
        reason = None if text else "own_silent"
    # Sent without headers in return: a stop and the end of the wait may both have cost tokens.
    if status or (status == 0 and (reason == "cancelled" or time.monotonic() >= end)):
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


def read(conn):
    row = conn.execute("SELECT address, secret, name, result, checked_at, active FROM own_model").fetchone()
    if not row:
        return {"model": None}
    address, key, name, result, checked, active = row
    hint = accounts.hint(key) if len(key) > 4 else ("…" if key else None)
    return {"model": {"address": address, "hint": hint, "name": name, "result": result,
                      "checked_at": checked.astimezone(timezone.utc).isoformat(), "active": active}}


def selected(conn):
    """One immutable destination for the whole turn, including the request after a search."""
    row = conn.execute("SELECT address, secret, name, result='no_search' FROM own_model WHERE active").fetchone()
    return Model(*row) if row else None


def choose(conn, name):
    if not _name(name, ""):
        raise chat.ChatError(400, "own_name_invalid", "enter the model name")
    if not conn.execute("UPDATE own_model SET active=true WHERE name=%s RETURNING 1", (name,)).fetchone():
        raise chat.ChatError(409, "own_not_checked", "check and save this model first")


def _submitted(conn, body):
    if not {"address", "name"} <= body.keys() or body.keys() - {"address", "key", "name"}:
        raise chat.ChatError(400, "bad_request", "enter the address, model name and optional key")
    model = Model(body["address"], body.get("key", ""), body["name"])
    if "key" not in body:
        row = conn.execute("SELECT secret FROM own_model WHERE address=%s", (model.address,)).fetchone()
        if row:
            return Model(model.address, row[0], model.name)
    return model


def _fingerprint(model):
    return hashlib.sha256(json.dumps([model.address, model.key, model.name]).encode()).digest()


class Checks:
    """One successful check in this service run. A later check or a removal supersedes even a check in flight."""

    def __init__(self):
        self.lock = Lock()
        self.pending = self.proof = None

    def test(self, conn, body):
        with self.lock:
            self.proof = None
            self.pending = ticket = object()
            model = _submitted(conn, body)
        with spending.journal(conn, asked=True):
            out = check(model.address, model.key, model.name)
        when = spending.now()
        with self.lock:
            if self.pending is ticket and out["result"] in WORKS:
                self.proof = (_fingerprint(model), out["result"], when)
        return {**out, "checked_at": when.isoformat()}

    def save(self, conn, body):
        with self.lock, conn.transaction():
            model = _submitted(conn, body)
            if not self.proof or self.proof[0] != _fingerprint(model):
                raise chat.ChatError(409, "own_not_checked", "check this address, key and model first")
            _, result, when = self.proof
            conn.execute("INSERT INTO own_model (address, secret, name, result, checked_at) VALUES (%s,%s,%s,%s,%s) "
                         "ON CONFLICT (id) DO UPDATE SET address=excluded.address, secret=excluded.secret, "
                         "name=excluded.name, result=excluded.result, checked_at=excluded.checked_at",
                         (model.address, model.key, model.name, result, when))
            choose(conn, model.name)
            return read(conn)

    def remove(self, conn):
        with self.lock:
            self.pending = self.proof = None
            conn.execute("DELETE FROM own_model")
            return {"model": None}
