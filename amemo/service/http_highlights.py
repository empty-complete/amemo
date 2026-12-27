"""HTTP of highlights (literature design 9.5 and 7.1; plan part lit-36).

GET /documents/{id}/highlights — the highlights of a card or a file: saved in the PDF itself and, with the box «Заметки
и выделения», those of Zotero; one row for the same highlight. POST /highlights/{id}/record — «В запись»: a record
with the file, the page and the quote; a highlight used once answers its record.

Highlights are the person's choice: no tool of a program reads them (design 11.2). The list asks Zotero nothing; «В
запись» reads a file of Zotero that amemo has not read yet (9.3), with the refusals of http_zotero. A person's
actions of their own amemo (session.person_only); on a team server these routes are off (access.OWN).
"""
from __future__ import annotations

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from . import problems, session
from .app import API
from .http_v1 import _call

PERSON = "Highlights"


def _guard(operation):
    def run(conn):
        from ..highlights import HighlightError
        try:
            return operation(conn)
        except HighlightError as e:
            raise problems.Problem(e.status, e.code, str(e)) from None
    return run


async def list_highlights(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from .. import highlights
    oid, store = request.path_params["id"], request.app.state.store
    return JSONResponse(await _call(request, _guard(lambda conn: highlights.for_document(conn, store, oid))),
                        headers={"Cache-Control": "no-store"})


async def to_record(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from .. import highlights
    from . import http_zotero
    from .http_add import _forbidden
    hid, state, agent = request.path_params["id"], request.app.state, request.state.agent
    return JSONResponse(await _call(request, http_zotero._guard(_guard(lambda conn: highlights.to_record(
        conn, state.store, state.settings.docs, hid, agent=agent, forbidden=_forbidden(state.settings))))))


ROUTES = [
    Route(f"{API}/documents/{{id:uuid}}/highlights", list_highlights, methods=["GET"]),
    Route(f"{API}/highlights/{{id}}/record", to_record, methods=["POST"]),
]
