"""Slow-request log: a request over SLOW_MS writes one line with its phases (and the client's own phases)."""
from __future__ import annotations

import contextvars
import logging
import re
import time
from contextlib import contextmanager

log = logging.getLogger("amemo.service")
SLOW_MS = 1000
HEADER = "x-amemo-client-phases"
_CLIENT = re.compile(r"[a-z_]{1,24}=\d{1,7}(;[a-z_]{1,24}=\d{1,7}){0,11}")
_current: contextvars.ContextVar[_Request | None] = contextvars.ContextVar("amemo_request_timing", default=None)


def client_phases(value: str | None) -> str | None:
    """Only `name=ms;name=ms` from the browser reaches the log."""
    return value if value and len(value) <= 300 and _CLIENT.fullmatch(value) else None


class _Request:
    def __init__(self):
        self.phases: dict[str, float] = {}

    @contextmanager
    def phase(self, name: str):
        start = time.perf_counter()
        try:
            yield
        finally:
            self.phases[name] = self.phases.get(name, 0.0) + (time.perf_counter() - start) * 1000


@contextmanager
def request(method: str, path: str, *, slow_ms: int = SLOW_MS, client: str | None = None):
    t = _Request()
    token = _current.set(t)
    start = time.perf_counter()
    try:
        yield t
    finally:
        _current.reset(token)
        total = (time.perf_counter() - start) * 1000
        if total >= slow_ms:
            parts = " ".join(f"{k}={v:.0f}ms" for k, v in t.phases.items())
            extra = f" client[{client}]" if client else ""
            log.info("slow request %s %s %.0fms %s%s", method, path, total, parts, extra)


@contextmanager
def phase(name: str):
    """A phase of the current request; outside a timed request it does nothing."""
    t = _current.get()
    if t is None:
        yield
        return
    with t.phase(name):
        yield


class Middleware:
    """Pure ASGI: times http requests to /api/ (not the channel /api/v1/live: a stream is long by design); contextvars carry the timer into the thread pool
    (anyio.to_thread.run_sync, under starlette's run_in_threadpool, runs the function in a copy of the context)."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/") or scope["path"].startswith("/api/v1/live"):
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers") or [])
        client = client_phases(headers.get(HEADER.encode(), b"").decode("latin-1") or None)
        with request(scope["method"], scope["path"], client=client):
            await self.app(scope, receive, send)
