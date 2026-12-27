"""Файл переехал или изменился (литература, lit-9; спецификация, разделы 6.5 и 6.6).

POST /objects/{id}/versions/{n}/place — «Указать»: билет окна выбора (вид file) или один путь в браузере; тот же
  отпечаток — место записано, другой — 409 other_file («Это другой файл.»); билет тогда остаётся для «Ещё файл».
POST /documents/check — «Проверить файлы»: {"not_found": 3, "changed": 1}; "cut": true — искали не везде.
POST /documents/find (http_held) — «Найти» теперь ищет и документы, которые не нашлись: {"found", "total"}.
Всё — только человек своей службы; на сервере команды нет."""
from __future__ import annotations

import os
from pathlib import Path

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import moved, objects, places, team
from ..catalyst.dispatch import Refused
from . import problems, session, tickets
from .app import API
from .http_add import _forbidden
from .http_v1 import _body, _call


def _problem(exc):
    if isinstance(exc, moved.MovedError):
        return problems.Problem(404 if exc.code == "not_found" else 409, exc.code, str(exc))
    return problems.Problem(exc.status, exc.code, exc.code.replace("_", " "))


def chosen(settings, body: dict, *, folder: bool) -> Path:
    """Путь из билета окна выбора или, в браузере, один путь человека; правило путей places.allowed."""
    if set(body) == {"ticket"}:
        try:
            _kind, paths = tickets.take(settings.state, body["ticket"])
        except tickets.TicketRefused:
            raise problems.Problem(409, "ticket_unavailable", "the ticket is used, older than a minute or unknown") \
                from None
    elif set(body) == {"paths"} and isinstance(body["paths"], list) and len(body["paths"]) == 1 \
            and isinstance(body["paths"][0], str):
        if os.environ.get("AMEMO_DESKTOP_PIPE") == "1":
            raise problems.Problem(403, "ticket_required", "the service of the desktop app takes a ticket")
        paths = body["paths"]
    else:
        raise problems.Problem(422, "invalid_request", "send {ticket} or {paths: [one path]}")
    if not paths:
        raise problems.Problem(409, "ticket_unavailable", "nothing was chosen")
    try:
        return Path(places.allowed(paths[0], forbidden=_forbidden(settings), folder=folder))
    except places.PathRefused as e:
        raise problems.Problem(422, e.code, str(e)) from None


async def place_endpoint(request):
    session.person_only(request, "Locating a file")
    try:
        oid = objects.object_uuid(request.path_params["id"])
        n = int(request.path_params["n"])
    except ValueError:
        raise problems.Problem(404, "not_found", "no such version") from None
    body = await _body(request)
    file = chosen(request.app.state.settings, body, folder=False)
    agent = request.state.agent

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        moved.bind(conn, request.app.state.store, oid, n, file, agent=agent)
        return {"state": "in_place"}

    try:
        return JSONResponse(await _call(request, call), headers={"Cache-Control": "no-store"})
    except (Refused, moved.MovedError) as exc:
        if exc.code == "other_file" and "ticket" in body:
            tickets.back(request.app.state.settings.state, body["ticket"], "file", [str(file)])
        raise _problem(exc) from None


async def check_endpoint(request):
    session.person_only(request, "Checking files")
    agent = request.state.agent

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        return moved.check_all(conn, request.app.state.store, agent=agent)

    try:
        return JSONResponse(await _call(request, call), headers={"Cache-Control": "no-store"})
    except Refused as exc:
        raise _problem(exc) from None


ROUTES = [
    Route(API + "/objects/{id}/versions/{n}/place", place_endpoint, methods=["POST"]),
    Route(API + "/documents/check", check_endpoint, methods=["POST"]),
]
