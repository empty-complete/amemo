"""«Люди» своего amemo (net-4; спецификация 2026-12-24-amemo-people-directory-design, «Адреса», «Своя служба»).

Все адреса — только человек своего приложения (session.person_only); на сервере команды выключены (access.HTTP, LOC).
Агент, модель, токен и `amemo mcp` получают 403 на каждом: «Имя у меня», номера и список людей им не отдаются.
"""
from __future__ import annotations

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import identity, people
from . import problems, session
from .app import API, connection
from .http_v1 import _body


async def _run(request: Request, what: str, operation):
    """operation(conn, me) в пуле потоков: me — uid человека своего приложения строкой."""
    session.person_only(request, what)
    agent = request.app.state.settings.agent

    def run():
        with connection(request) as conn:
            me = str(identity.ensure(conn, agent))
            try:
                return operation(conn, me)
            except people.PeopleError as e:
                raise problems.Problem(e.status, e.code, str(e)) from None
    return await run_in_threadpool(run)


async def listing(request: Request) -> JSONResponse:
    q, group = request.query_params.get("q"), request.query_params.get("group")
    return JSONResponse(await _run(request, "reading people",
                                   lambda c, me: people.listing(c, me, q=q, group=group)))


async def one_person(request: Request) -> JSONResponse:
    who = request.path_params["who"]
    return JSONResponse(await _run(request, "reading a person", lambda c, me: people.person(c, who, me)))


async def label(request: Request) -> JSONResponse:
    who = request.path_params["who"]
    body = await _body(request)
    if "label" not in body:
        raise problems.Problem(400, "bad_request", "label is required (null clears it)")

    def run(c, me):
        people.set_label(c, who, body["label"])
        return people.person(c, who, me)
    return JSONResponse(await _run(request, "naming a person", run))


async def remove(request: Request) -> Response:
    who = request.path_params["who"]
    await _run(request, "removing a person", lambda c, me: people.remove(c, who))
    return Response(status_code=204)


async def back(request: Request) -> Response:
    who = request.path_params["who"]
    await _run(request, "returning a person", lambda c, me: people.remove(c, who, back=True))
    return Response(status_code=204)


async def same(request: Request) -> Response:
    who = request.path_params["who"]
    body = await _body(request)
    await _run(request, "joining two people", lambda c, me: people.one(c, who, body.get("with")))
    return Response(status_code=204)


async def separate(request: Request) -> Response:
    who = request.path_params["who"]
    await _run(request, "separating a person", lambda c, me: people.separate(c, who))
    return Response(status_code=204)


async def apart(request: Request) -> Response:
    who = request.path_params["who"]
    body = await _body(request)
    await _run(request, "telling two people apart", lambda c, me: people.apart(c, who, body.get("from")))
    return Response(status_code=204)


ROUTES = [
    Route(f"{API}/people", listing, methods=["GET"]),
    Route(f"{API}/people/{{who}}", one_person, methods=["GET"]),
    Route(f"{API}/people/{{who}}", label, methods=["PATCH"]),
    Route(f"{API}/people/{{who}}", remove, methods=["DELETE"]),
    Route(f"{API}/people/{{who}}/return", back, methods=["POST"]),
    Route(f"{API}/people/{{who}}/one", same, methods=["POST"]),
    Route(f"{API}/people/{{who}}/one", separate, methods=["DELETE"]),
    Route(f"{API}/people/{{who}}/apart", apart, methods=["POST"]),
]
