"""A program that calls the HTTP API of its own amemo: a request that does not come from the person.

It is held by the same rights as the tools of MCP (amemo/rights.py). Which program it is, says the header
X-Amemo-Agent; no header — «every other program» (AMEMO_MODEL_AGENT may name it). Three places hold it:

- app.connection puts the rights around the work of a handler: what is closed does not exist for its queries, and what
  is only read is not written;
- refusal — a route whose queries do not know the crystals (what access.PROGRAM_HTTP does not name) answers only a
  program that reads every crystal;
- Answer — no answer leaves with the address of a record or a crystal the program does not see, as with MCP
  (cloud_scope.clean).

The person is not held: the cookie of their app, the page itself before it has that cookie (the first requests; with
the cookie of an earlier start it only reads, session.py), their own token on a shared service. With the header even
such a request is the one of a program (as in session.person_only). A team server has members, not programs, and is
left as it is. The limit is honest, not a wall: a process of the same user can ask for the cookie as the page does
(session.py)."""
from __future__ import annotations

import json

import anyio
from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import Request
from starlette.types import Message, Receive, Scope, Send

from .. import cloud_scope, rights
from . import access, problems

PREFIX = f"{access.V}/"
CONTRACT = f"{access.V}/openapi.json"            # no data of a crystal in it, but example addresses
# the answers that name the base itself: amemo mcp knows the service of its own base by this id (mcp_bridge.find). It is
# also the id of the main crystal, and stays when that one is closed
BASE = {f"{access.V}/session": "base", f"{access.V}/base": "base_id"}
JSON_TYPES = frozenset({"application/json", problems.MEDIA_TYPE})


def who(scope: Scope) -> tuple[str, ...] | None:
    """The program behind a request whose sign-in is decided, as crystal_right names it; None — the person, the run of
    a maintenance pass (it has a scope of its own), or an address without data of the crystals."""
    state, path = scope["state"], scope["path"]
    if not path.startswith(PREFIX) or path == CONTRACT or state["run_principal"] is not None:
        return None
    header = Headers(scope=scope).get("x-amemo-agent")
    if header is not None:
        return rights.program_of(header.strip())
    if state["agent"].startswith("person:") or state["grant_agent"] is not None:
        return None
    return rights.program_of(state["agent"])


async def refusal(scope: Scope):
    """The refusal of a route that is not divided by crystals to a program with a closed one, or None."""
    app = scope["app"]
    key, _ = access.route_of(app, scope)
    if key is None or key in access.PROGRAM_HTTP:             # no such route: the router says so
        return None
    program = scope["state"]["program"]
    try:
        whole = await anyio.to_thread.run_sync(_reads_all, app, program)
    except Exception as e:                                    # noqa: BLE001 — not known: the answer is about that
        return await problems.handle(Request(scope), e)
    return None if whole else problems.response(403, "forbidden", rights.not_whole(program))


def _reads_all(app, program: tuple[str, ...]) -> bool:
    with app.state.pool.connection() as conn:
        return "deny" not in rights.modes(conn, app.state.settings.agent, program).values()


class Answer:
    """send of the request of a program: a JSON answer is held until it is whole and leaves without what the program
    does not see. Everything else (a file, a stream of events) passes as it comes."""

    def __init__(self, scope: Scope, receive: Receive, send: Send) -> None:
        self.scope, self.receive, self.send = scope, receive, send
        self.start: Message | None = None
        self.parts: list[bytes] = []

    async def __call__(self, message: Message) -> None:
        if message["type"] == "http.response.start" and self._is_json(message):
            self.start = message
        elif message["type"] == "http.response.body" and self.start is not None:
            self.parts.append(message.get("body", b""))
            if not message.get("more_body", False):
                await self._leave(self.start, b"".join(self.parts))
        else:
            await self.send(message)

    @staticmethod
    def _is_json(message: Message) -> bool:
        return MutableHeaders(scope=message).get("content-type", "").partition(";")[0].strip().lower() in JSON_TYPES

    async def _leave(self, start: Message, body: bytes) -> None:
        self.start = None
        if cloud_scope.mentions(body.decode("utf-8", "replace")):        # else nothing is named: nothing to look up
            try:
                shown = await anyio.to_thread.run_sync(_cleaned, self.scope, start["status"], body)
            except Exception as e:                            # noqa: BLE001 — not cleaned: it does not leave
                response = await problems.handle(Request(self.scope), e)
                await response(self.scope, self.receive, self.send)
                return
            if shown is not body:
                MutableHeaders(scope=start)["content-length"] = str(len(shown))
                body = shown
        await self.send(start)
        await self.send({"type": "http.response.body", "body": body})


def _cleaned(scope: Scope, status: int, body: bytes) -> bytes:
    """The body without what the program does not see; nothing to take out — the same bytes."""
    app, data = scope["app"], json.loads(body)
    with app.state.pool.connection() as conn, \
            rights.using(conn, rights.of(conn, app.state.settings.agent, scope["state"]["program"])) as seen:
        limits, base = cloud_scope.Scope(seen), BASE.get(scope["path"])
        if status < 400 and base is not None:
            shown = {base: data[base], **cloud_scope.clean(conn, limits, {k: v for k, v in data.items() if k != base})}
        elif status < 400 or not isinstance(data, dict):
            shown = cloud_scope.clean(conn, limits, data)
        else:
            problem = problems.Problem(status, data.get("code", ""), data.get("detail"))
            problem.extra = {k: v for k, v in data.items() if k not in problems.RESERVED}
            told = problems.cleaned(conn, limits, problem)
            shown = data if told is problem else problems.body(status, told.code, told.detail, extra=told.extra)
    return body if shown is data else json.dumps(shown, ensure_ascii=False, separators=(",", ":")).encode()
