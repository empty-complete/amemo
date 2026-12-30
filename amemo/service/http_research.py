"""Authenticated local research proposals and their browser settings."""

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import team
from ..agents.chat import ChatError
from ..catalyst import browser, research
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_chat import _login, _owner, changed
from .http_v1 import _body, _call


async def endpoint(request):
    session.person_only(request, "Catalyst research")
    _owner(request)
    state = request.app.state
    owner, login = state.catalyst_owner, _login(request)
    body = {} if request.method == "GET" else await _body(request)

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        if request.url.path.endswith("/browser"):
            value = research.policy(conn, owner) if request.method == "GET" else research.configure(conn, owner, body)
            return {**value, "dynamic": browser.isolation_available()}
        operation = research.prepare if request.url.path.endswith("/offers") else research.decide
        return operation(conn, state.catalyst_registry, owner, login, body)

    try:
        result = await _call(request, call)
    except (Refused, ChatError) as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    if request.url.path.endswith("/decisions") and result.get("thread"):       # the research started in this chat
        changed(request, result["thread"])
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


ROUTES = [
    Route(API + "/catalyst/research/offers", endpoint, methods=["POST"]),
    Route(API + "/catalyst/research/decisions", endpoint, methods=["POST"]),
    Route(API + "/catalyst/research/browser", endpoint, methods=["GET", "PUT"]),
]
