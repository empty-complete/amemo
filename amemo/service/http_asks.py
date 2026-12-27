"""Заявки на доступ (net-14; spec «Доступ», «Заявки»; amemo/asks.py).

Team server: POST /api/v1/asks, /asks/look, /asks/withdraw without a sign-in (30 a minute per address);
GET /api/v1/team/asks and POST /api/v1/team/asks/{id} for an administrator, a person. Own amemo: the same POST
/api/v1/asks sends the person's request through remote.outside(); GET /api/v1/asks lists the own requests (asking the
answer of the waiting ones whose time came), DELETE /api/v1/asks/{id} withdraws or removes one, POST
/api/v1/asks/{id}/connect joins with the kept code after «вас приняли».
"""
from __future__ import annotations

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import asks
from . import access, problems, session
from .app import API
from .http_team import _address, _principal
from .http_v1 import _body, _call

PERSON = "requests for access"
NO_STORE = {"Cache-Control": "no-store"}


def _counted(request: Request) -> None:
    """The common limit of the requests without a sign-in: 30 a minute per address, private addresses too (behind
    Docker's proxy every client may come as the gateway)."""
    key = access.limit_key(_address(request) or "unknown")
    limiter = request.app.state.limits.asks
    wait = limiter.blocked(key)
    if wait is not None:
        raise problems.Problem(429, "too_many_requests", f"too many requests from this address: try again in {wait} s",
                               headers={"Retry-After": str(wait)})
    limiter.hit(key)


async def post_ask(request: Request) -> JSONResponse:
    body = await _body(request)
    if request.app.state.team:
        _counted(request)
        server = request.app.state.settings.public_url
        out = await _call(request, lambda conn: asks.ask(conn, body, address=_address(request), server=server))
        return JSONResponse(out, status_code=201, headers=NO_STORE)
    session.person_only(request, PERSON)
    agent = request.state.agent
    out = await _call(request, lambda conn: asks.mine_ask(conn, body.get("link"), agent=agent, name=body.get("name"),
                                                          note=body.get("note"), via=body.get("via")))
    return JSONResponse(out, status_code=201, headers=NO_STORE)


def _server(request: Request) -> None:
    if not request.app.state.team:
        raise problems.Problem(404, "not_found", "no such request")
    _counted(request)


async def look(request: Request) -> JSONResponse:
    _server(request)
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: asks.look(conn, body.get("code_hash"))), headers=NO_STORE)


async def withdraw(request: Request) -> Response:
    _server(request)
    body = await _body(request)
    await _call(request, lambda conn: asks.withdraw(conn, body.get("code_hash")))
    return Response(status_code=204)


async def team_asks(request: Request) -> JSONResponse:
    _principal(request)
    return JSONResponse(await _call(request, asks.listing), headers=NO_STORE)


async def team_answer(request: Request) -> JSONResponse:
    principal = _principal(request)
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: asks.answer(
        conn, request.path_params["aid"], body, actor=principal.person, address=_address(request))))


async def mine(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    return JSONResponse({"asks": await _call(request, asks.mine)}, headers=NO_STORE)


async def mine_drop(request: Request) -> Response:
    session.person_only(request, PERSON)
    await _call(request, lambda conn: asks.mine_drop(conn, request.path_params["aid"]))
    return Response(status_code=204)


async def mine_connect(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    import threading

    from .. import api, sync
    from .http_sync import _first_exchange
    agent = request.state.agent
    body = await _body(request) if await request.body() else {}
    keep, rebuilt = body.get("keep"), body.get("rebuilt")           # rebuilt: the answer to rebuilt_question
    made = await _call(request, lambda conn: asks.mine_connect(
        conn, request.path_params["aid"], agent=agent,
        connect=lambda url, code: api.remote_connect(conn, agent=agent, url=url, code=code, keep=keep,
                                                     rebuilt=rebuilt)))
    if made.get("keep") == "brief":                  # «кратко»: no copy, no first exchange
        return JSONResponse(made, status_code=201)
    sync.BUSY.add(made["name"])
    threading.Thread(target=_first_exchange, args=(request.app, made["name"]), daemon=True,
                     name=f"amemo-first-exchange-{made['name']}").start()
    return JSONResponse(made, status_code=201)


ROUTES = [
    Route(f"{API}/asks", post_ask, methods=["POST"]),
    Route(f"{API}/asks", mine, methods=["GET"]),
    Route(f"{API}/asks/look", look, methods=["POST"]),
    Route(f"{API}/asks/withdraw", withdraw, methods=["POST"]),
    Route(f"{API}/asks/{{aid}}", mine_drop, methods=["DELETE"]),
    Route(f"{API}/asks/{{aid}}/connect", mine_connect, methods=["POST"]),
    Route(f"{API}/team/asks", team_asks, methods=["GET"]),
    Route(f"{API}/team/asks/{{aid}}", team_answer, methods=["POST"]),
]
