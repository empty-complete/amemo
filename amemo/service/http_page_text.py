"""Текст страниц (литература, lit-11; спецификация, разделы 6.8 и 7.3).

POST /objects/{id}/forget-text — «Забыть текст»: текст всех версий объекта уходит, отметка остаётся.
POST /documents/text/forget-unused — «Забыть лишний».
GET /documents/text — сколько места занимает текст страниц: «Текст: 1,2 ГБ».
GET /objects/{id}/around?version=&page=&quote= — окружение цитаты из хранимого текста страницы. Отдельный адрес, а не
  поле источника: в теле записи, свидетельстве, подборке, экспорте и ответе облачному вызову окружения нет (П7.4).
  Файл цитаты потерян, а она стоит в другом файле той же карточки — other: этот файл и страница
  (same_quotes.beside).
Всё — только человек своей службы; на сервере команды нет."""
from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import objects, page_text, same_quotes, team
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_v1 import _call


def _own(conn) -> None:
    if team.initialised(conn):
        raise Refused("unavailable", 403)


def _object_id(request):
    try:
        return objects.object_uuid(request.path_params["id"])
    except ValueError:
        raise problems.Problem(404, "not_found", "no such object") from None


async def forget_endpoint(request):
    session.person_only(request, "Forgetting the text of pages")
    oid = _object_id(request)

    def call(conn):
        _own(conn)
        return {"forgotten": page_text.forget(conn, oid)}

    try:
        return JSONResponse(await _call(request, call), headers={"Cache-Control": "no-store"})
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code) from None


async def unused_endpoint(request):
    session.person_only(request, "Forgetting the text of pages")

    def call(conn):
        _own(conn)
        return {"forgotten": page_text.forget_unused(conn)}

    try:
        return JSONResponse(await _call(request, call), headers={"Cache-Control": "no-store"})
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code) from None


async def size_endpoint(request):
    session.person_only(request, "The text of pages")
    return JSONResponse(await _call(request, lambda conn: {"size": page_text.size(conn)}),
                        headers={"Cache-Control": "no-store"})


async def around_endpoint(request):
    session.person_only(request, "The text around a quote")
    oid = _object_id(request)
    q = request.query_params
    quote = q.get("quote", "")
    try:
        version = int(q.get("version", ""))
        page = int(q["page"]) if q.get("page") else None
    except ValueError:
        raise problems.Problem(422, "invalid_request", "version and page are numbers") from None
    if not quote.strip() or len(quote) > 4000:
        raise problems.Problem(422, "invalid_request", "a quote is required")

    def call(conn):
        if team.initialised(conn):
            return {"around": None}
        other = same_quotes.beside(conn, request.app.state.store, oid, version, page, quote)
        return {"around": page_text.around(conn, oid, version, page, quote), **({"other": other} if other else {})}

    return JSONResponse(await _call(request, call), headers={"Cache-Control": "no-store, private"})


ROUTES = [
    Route(API + "/objects/{id}/forget-text", forget_endpoint, methods=["POST"]),
    Route(API + "/objects/{id}/around", around_endpoint, methods=["GET"]),
    Route(API + "/documents/text", size_endpoint, methods=["GET"]),
    Route(API + "/documents/text/forget-unused", unused_endpoint, methods=["POST"]),
]
