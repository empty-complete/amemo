"""Документы и их карточки (литература, lit-15; спецификация 2026-12-24-amemo-literature-design, разделы 4.7, 4.8,
5.6, 5.10, 6.11).

GET /documents (http_documents) без offset — строки страницы «Документы» (document_list.rows): карточка или файл без
карточки по имени; один запрос на страницу, курсор. С offset — прежний список файлов для боковой панели до lit-17b.
GET /documents/types — семнадцать типов карточки; GET /documents/{id}/proposals — открытые предложения карточки;
POST /documents/proposals/accept и /decline; POST /documents/status — «Верно»; POST /documents/cards — «Создать»
для файлов без карточки (старым файлам сама служба их не делает); POST /documents/remove — «Убрать из списка»: kept —
сколько файлов, копий и придержанных байт осталось; POST /documents/restore — «Вернуть»: {ids} из фильтра removed.
Всё — только человек своей службы; на сервере команды адресов нет (403 unavailable)."""
from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import card_proposals, cards_fill, document_list, team, visibility
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_v1 import _body, _call

MAX_IDS = 500


def _ids(body: dict, name: str) -> list[str]:
    ids = body.get(name)
    if set(body) != {name} or not isinstance(ids, list) or not ids or len(ids) > MAX_IDS \
            or not all(isinstance(i, str) for i in ids):
        raise Refused("invalid_request", 422)
    return ids


async def endpoint(request):
    session.person_only(request, "Documents")
    agent = request.state.agent
    path = request.url.path
    body = await _body(request) if request.method == "POST" else {}
    store = request.app.state.store

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        every = [row[0] for row in conn.execute("SELECT id FROM crystal")]
        with visibility.using(every):
            if path.endswith("/documents/types"):
                return document_list.types()
            if path.endswith("/proposals") and request.method == "GET":
                return card_proposals.open_(conn, request.path_params["id"])
            if path.endswith("/proposals/accept"):
                items = body.get("items")
                if set(body) != {"items"} or not isinstance(items, list) or not items or len(items) > MAX_IDS:
                    raise Refused("invalid_request", 422)
                return card_proposals.accept(conn, store, items, agent=agent)
            if path.endswith("/proposals/decline"):
                return card_proposals.decline(conn, _ids(body, "ids"), agent=agent)
            if path.endswith("/documents/status"):
                return cards_fill.mark_checked(conn, store, _ids(body, "cards"), agent=agent)
            if path.endswith("/documents/cards"):
                limit = body.get("limit", cards_fill.CREATE_STEP)
                if set(body) - {"limit"} or type(limit) is not int or not 1 <= limit <= 1000:
                    raise Refused("invalid_request", 422)
                return cards_fill.create_all(conn, store, agent=agent, limit=limit)
            if path.endswith("/documents/remove"):
                return document_list.remove(conn, _ids(body, "ids"), agent=agent)
            if path.endswith("/documents/restore"):
                return document_list.restore(conn, _ids(body, "ids"), agent=agent)
            raise Refused("not_found", 404)

    try:
        result = await _call(request, call)
    except document_list.Cited as exc:
        raise problems.Problem(409, "document_cited", "records cite these documents", records=exc.records) from None
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


ROUTES = [
    Route(API + "/documents/types", endpoint, methods=["GET"]),
    Route(API + "/documents/{id:uuid}/proposals", endpoint, methods=["GET"]),
    *[Route(API + "/documents/" + end, endpoint, methods=["POST"])
      for end in ("proposals/accept", "proposals/decline", "status", "cards", "remove", "restore")],
]
