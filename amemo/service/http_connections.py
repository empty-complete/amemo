"""«Приложения» по HTTP (спецификация 2026-12-15, часть 1 и мастер): программы этой машины и их подключение к amemo.

Только личная служба и только человек: строки называют файлы и программы этой машины, а подключение пишет их
настройки. Чтение — владелец базы (api.is_owner), действия — session.person_only (cookie приложения, без заголовка
агента и без токена). Сервер команды и общая служба отвечают 404: подключают программы на своём компьютере.

GET  /api/v1/connections                 — места по семьям (families.py), строки программ, версии, wizard_due;
POST /api/v1/connections/connect         — {"program": ИМЯ | МЕСТО | "all", "replace": false} → результаты; replace —
                                           только для одного места после подтверждения. С "all" можно задать family;
POST /api/v1/connections/disconnect      — {"program": ИМЯ | МЕСТО} → убрать то, что amemo записал в её настройки;
POST /api/v1/connections/check           — {"program": ИМЯ} → reason ok | service_down | not_configured | old_version | failed;
POST /api/v1/connections/look            — {"place": "wsl:Debian"} → посмотреть, есть ли в дистрибутиве Claude Code и
                                           Codex. Как и подключение и отключение, может разбудить дистрибутив;
POST /api/v1/connections/wizard          — {"steps": {connect: accepted | skipped, cloud: …}} → мастер пройден.
"""
from __future__ import annotations

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api
from ..agents import connections, families, seen, wsl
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


def _program(body: dict, *, allow_all: bool = False, places: bool = False) -> str:
    """Программа из тела; places — годится и место в дистрибутиве WSL, который есть на этом компьютере."""
    program = body.get("program")
    inside = wsl.split(program) if places and isinstance(program, str) else None
    if not isinstance(program, str) or not (program in connections.BY_ID or (allow_all and program == "all")
                                            or (inside is not None and inside[1] in wsl.names())):
        raise problems.Problem(400, "bad_request", "program: one of " + ", ".join(connections.BY_ID)
                               + (" or all" if allow_all else "")
                               + (", or a place of a WSL distribution of this computer" if places else ""))
    return program


async def _summary(request: Request, env) -> dict:
    """Места и строки программ для каждого ответа раздела, и после подключения или отключения тоже: сайты, входы и
    ключи — по настоящему доступу из облака и выданному доступу, иначе ответ действия вернул бы им «нужен доступ»."""
    app = request.app
    cloud, access = getattr(app.state, "cloud", None), None
    if cloud is not None:
        def given() -> dict:
            from .. import oauth
            with app.state.pool.connection() as conn:
                return {"grants": oauth.grants(conn), "restored": oauth.switched_off(conn)}
        from . import http_cloud
        address = http_cloud.state_of(app, cloud)                 # то же состояние, что у строки «Адрес MCP»
        access = {"state": address["state"], "detail": address["detail"], **await run_in_threadpool(given)}
    data = await run_in_threadpool(connections.summary, env, app.state.settings.state, access)
    if access is not None:
        connections.with_cloud(data["programs"], access["state"] == "on", access["grants"],
                               enabled=access["state"] != "off")
    return data


async def get_connections(request: Request) -> JSONResponse:
    _reader(request)
    return JSONResponse(await _summary(request, connections.environment()), headers=NO_STORE)


async def post_connect(request: Request) -> JSONResponse:
    _local(request)
    session.person_only(request, "connecting programs to amemo")
    body = await _body(request)
    program = _program(body, allow_all=True, places=True)
    family = body.get("family")
    if "family" in body and (program != "all" or not isinstance(family, str) or family not in dict(families.FAMILIES)):
        raise problems.Problem(400, "bad_request", "family: claude, chatgpt or others, only with all")
    replace = body.get("replace", False)
    if not isinstance(replace, bool) or (replace and program == "all"):
        raise problems.Problem(400, "bad_request", "replace: true or false, and only for one program")
    shown = body.get("shown")
    if replace and not (isinstance(shown, str) and shown.startswith("sha256:")):
        raise problems.Problem(400, "bad_request", "shown: the hash of the text the person saw (conflict.hash) is "
                               "required with replace")
    env, state_dir = connections.environment(), request.app.state.settings.state
    if program == "all":
        results = await run_in_threadpool(connections.connect_all, env, state_dir, family=family)
    else:
        results = [await run_in_threadpool(lambda: connections.connect(program, env, replace=replace,
                                                                       state_dir=state_dir, shown=shown))]
    return JSONResponse({"results": [r.to_json() for r in results], **await _summary(request, env)}, headers=NO_STORE)


async def post_disconnect(request: Request) -> JSONResponse:
    _local(request)
    session.person_only(request, "disconnecting a program from amemo")
    program = _program(await _body(request), places=True)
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


async def post_look(request: Request) -> JSONResponse:
    _local(request)
    session.person_only(request, "looking into a WSL distribution")
    place = (await _body(request)).get("place")
    name = place[len(seen.WSL):] if isinstance(place, str) and place.startswith(seen.WSL) else None
    if name is None or name not in wsl.names():
        raise problems.Problem(400, "bad_request", "place: wsl:NAME of a WSL distribution of this computer")
    env, state_dir = connections.environment(), request.app.state.settings.state

    def look() -> wsl.Look:
        with connections.running(state_dir, [place]):
            return wsl.look(name, env, state_dir)
    found = await run_in_threadpool(look)
    return JSONResponse({"place": place, "found": [wsl.place(program, name) for program in found.found],
                         "reason": found.reason, "detail": found.detail, **await _summary(request, env)},
                        headers=NO_STORE)


async def post_wizard(request: Request) -> JSONResponse:
    _local(request)
    session.person_only(request, "finishing the apps step of the first launch")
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
          Route("/api/v1/connections/look", post_look, methods=["POST"]),
          Route("/api/v1/connections/wizard", post_wizard, methods=["POST"])]
