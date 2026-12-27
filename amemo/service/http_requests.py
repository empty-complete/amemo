"""Запросы файлов от программ (литература, lit-16; спецификация 2026-12-24-amemo-literature-design, раздел 6.12).

GET /documents/requests — открытые запросы для верхней строки «Документов»: имя файла, полный путь, имя программы;
POST /documents/requests/{id}/accept — «Добавить»: файл добавляется, как «Добавить» человека, и документ получает
галочку «Для агентов»; POST /documents/requests/{id}/decline — «Нет». Только человек своей службы; на сервере команды
адресов нет (403 unavailable)."""
from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import file_requests, team
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_v1 import _call


async def endpoint(request):
    session.person_only(request, "Documents")
    agent = request.state.agent
    path = request.url.path
    settings = request.app.state.settings
    store = request.app.state.store

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        if request.method == "GET":
            return file_requests.open_(conn, settings.state)
        rid = str(request.path_params["id"])
        if path.endswith("/accept"):
            return file_requests.accept(conn, settings, store, rid, agent=agent)
        return file_requests.decline(conn, rid)

    try:
        result = await _call(request, call)
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


ROUTES = [
    Route(API + "/documents/requests", endpoint, methods=["GET"]),
    Route(API + "/documents/requests/{id:uuid}/accept", endpoint, methods=["POST"]),
    Route(API + "/documents/requests/{id:uuid}/decline", endpoint, methods=["POST"]),
]
