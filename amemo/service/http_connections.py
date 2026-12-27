"""«Подключения» по HTTP (спецификация 2026-12-15, часть 1 и мастер): программы этой машины и их подключение к amemo.

Только личная служба и только человек: строки называют файлы и программы этой машины, а подключение пишет их
настройки. Чтение — владелец базы (api.is_owner), действия — session.person_only (cookie приложения, без заголовка
агента и без токена). Сервер команды и общая служба отвечают 404: подключают программы на своём компьютере.

GET  /api/v1/connections                 — строки программ, версии, wizard_due;
POST /api/v1/connections/connect         — {"program": ИМЯ | "all", "replace": false} → результаты; replace —
                                           только для одной программы, после подтверждения человеком;
POST /api/v1/connections/disconnect      — {"program": ИМЯ} → убрать то, что amemo записал в её настройки;
POST /api/v1/connections/check           — {"program": ИМЯ} → reason ok | service_down | not_configured | old_version | failed;
POST /api/v1/connections/wizard          — {"steps": {connect: accepted | skipped, cloud: …}} → мастер пройден.
"""
from __future__ import annotations

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api
from ..agents import connections
from . import problems, session
from .http_v1 import _body

NO_STORE = {"Cache-Control": "no-store"}


def _local(request: Request) -> None:
    state = request.app.state
    if state.team or state.settings.tokens is not None:
        raise problems.Problem(404, "not_found", "connections are set up in the amemo app on your own computer")


def _reader(request: Request) -> None:
    _local(request)
    if not api.is_owner(request.state.agent, request.state.can_write, request.app.state.settings.agent):
        raise problems.Problem(403, "forbidden", "only the owner of this amemo sees the programs of this computer")


def _program(body: dict, *, allow_all: bool = False) -> str:
    program = body.get("program")
    if not isinstance(program, str) or not (program in connections.BY_ID or (allow_all and program == "all")):
        raise problems.Problem(400, "bad_request", "program: one of " + ", ".join(connections.BY_ID)
                               + (" or all" if allow_all else ""))
    return program


async def _summary(request: Request, env) -> dict:
    """Строки программ для каждого ответа раздела, и после подключения или отключения тоже: строки облачных чатов —
    по настоящему доступу из облака и выданному доступу, иначе ответ действия вернул бы им «нужен доступ»."""
    app = request.app
    data = await run_in_threadpool(connections.summary, env, app.state.settings.state)
    cloud = getattr(app.state, "cloud", None)
    if cloud is not None:
        def grants():
            from .. import oauth
            with app.state.pool.connection() as conn:
                return oauth.grants(conn)
        from . import http_cloud
        state = http_cloud.state_of(app, cloud)["state"]          # то же состояние, что у раздела «Облачные чаты»
        given = await run_in_threadpool(grants) if state == "on" else []
        connections.with_cloud(data["programs"], state == "on", given, enabled=state != "off")
    return data


async def get_connections(request: Request) -> JSONResponse:
    _reader(request)
    return JSONResponse(await _summary(request, connections.environment()), headers=NO_STORE)


async def post_connect(request: Request) -> JSONResponse:
    _local(request)
    session.person_only(request, "connecting programs to amemo")
    body = await _body(request)
    program = _program(body, allow_all=True)
    replace = body.get("replace", False)
    if not isinstance(replace, bool) or (replace and program == "all"):
        raise problems.Problem(400, "bad_request", "replace: true or false, and only for one program")
    shown = body.get("shown")
    if replace and not (isinstance(shown, str) and shown.startswith("sha256:")):
        raise problems.Problem(400, "bad_request", "shown: the hash of the text the person saw (conflict.hash) is "
                               "required with replace")
    env, state_dir = connections.environment(), request.app.state.settings.state
    if program == "all":
        results = await run_in_threadpool(connections.connect_all, env, state_dir)
    else:
        results = [await run_in_threadpool(lambda: connections.connect(program, env, replace=replace,
                                                                       state_dir=state_dir, shown=shown))]
    return JSONResponse({"results": [r.to_json() for r in results], **await _summary(request, env)}, headers=NO_STORE)


async def post_disconnect(request: Request) -> JSONResponse:
    _local(request)
    session.person_only(request, "disconnecting a program from amemo")
    program = _program(await _body(request))
    env, state_dir = connections.environment(), request.app.state.settings.state
    result = await run_in_threadpool(connections.disconnect, program, env, state_dir)
    return JSONResponse({"results": [result.to_json()], **await _summary(request, env)}, headers=NO_STORE)


async def post_check(request: Request) -> JSONResponse:
    _local(request)
    session.person_only(request, "checking a program's connection")
    program = _program(await _body(request))
    result = await run_in_threadpool(connections.check, program, connections.environment(),
                                     request.app.state.settings.state)
    return JSONResponse(result.to_json(), headers=NO_STORE)


async def post_wizard(request: Request) -> JSONResponse:
    _local(request)
    session.person_only(request, "finishing the connection wizard")
    body = await _body(request)
    steps = body.get("steps") or {}
    if not isinstance(steps, dict):
        raise problems.Problem(400, "bad_request", "steps: an object of step → accepted | skipped")
    await run_in_threadpool(connections.wizard_done, request.app.state.settings.state, steps)
    return JSONResponse({"wizard_due": False}, headers=NO_STORE)


ROUTES = [Route("/api/v1/connections", get_connections, methods=["GET"]),
          Route("/api/v1/connections/connect", post_connect, methods=["POST"]),
          Route("/api/v1/connections/disconnect", post_disconnect, methods=["POST"]),
          Route("/api/v1/connections/check", post_check, methods=["POST"]),
          Route("/api/v1/connections/wizard", post_wizard, methods=["POST"])]
