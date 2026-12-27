"""GET /find — поиск окна (amemo/find.py): записи, документы и теги, на каждой букве. Ничего не пишет: ни выдачи, ни
строки журнала запросов; набранного нет и в журнале обращений (http_cloud.RedactOAuthQuery). Документы — как их
страница: только человек своего приложения, не на сервере команды; остальным этой группы в ответе нет, и карточку они
находят по её номеру или DOI среди записей."""
from __future__ import annotations

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import find, team
from . import http_chat, problems, session
from .app import API, connection
from .http_v1 import _many, _owner, _q


def _documents(request: Request, conn) -> bool:
    try:
        session.person_only(request, "Documents")
        http_chat._owner(request)
    except problems.Problem:
        return False
    return not team.initialised(conn)


def get_find(request: Request) -> JSONResponse:
    with connection(request) as conn:
        found = find.find(conn, _q(request, "q"), groups=_many(request, "in"), limit=_q(request, "limit"),
                          offset=_q(request, "offset"), crystal=_many(request, "crystal"),
                          kind=_many(request, "kind"), author=_many(request, "author"), tag=_many(request, "tag"),
                          since=_q(request, "since"), owner=_owner(request), documents=_documents(request, conn))
    return JSONResponse(found, headers={"Cache-Control": "no-store"})


ROUTES = [Route(f"{API}/find", get_find, methods=["GET"])]
