"""«Каталист» на карточках (литература, lit-20; спецификация, раздел 5.6).

POST /documents/fill — {"cards": [...]} без «ask»: сколько карточек с файлом получат строку «Первые страницы уйдут
модели.», без модели; {"cards": [...], "ask": true} — нажатие «Спросить»: одна карточка — модель сразу и итог
({"written", "proposal"}), набор — работа fill со счётом и «Стоп» ({"job"}). Модели уходит текст только первых двух
страниц и последней (cards_fill.ask). Только человек своей службы; на сервере команды адреса нет (403)."""
from __future__ import annotations

import uuid

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import cards_fill, doc_jobs, team, visibility
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_v1 import _body, _call


def _plan(conn, ids: list[str]) -> dict:
    """Карточки набора, у которых есть собственный файл: им и уходят страницы."""
    n = conn.execute(
        "SELECT count(DISTINCT r.atom_id) FROM atom_current r JOIN source s ON s.atom_revision_id = r.id "
        "WHERE r.atom_id = ANY(%s::uuid[]) AND s.quote IS NULL AND s.object_id IS NOT NULL", (ids,)).fetchone()[0]
    return {"files": n}


async def endpoint(request):
    session.person_only(request, "Catalyst")
    agent = request.state.agent
    body = await _body(request)
    store = request.app.state.store

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        ids = body.get("cards")
        if set(body) - {"cards", "ask"} or body.get("ask", False) not in (True, False) or not isinstance(ids, list) \
                or not ids or len(ids) > cards_fill.ASK_CARDS or not all(isinstance(i, str) for i in ids):
            raise Refused("invalid_request", 422)
        try:
            ids = list(dict.fromkeys(str(uuid.UUID(i)) for i in ids))
        except ValueError:
            raise Refused("invalid_request", 422) from None
        every = [row[0] for row in conn.execute("SELECT id FROM crystal")]
        with visibility.using(every):
            if not body.get("ask"):
                return _plan(conn, ids)
            generate = cards_fill.model(conn)
            if len(ids) == 1:
                return cards_fill.ask(conn, store, ids[0], agent=agent, generate=generate)
            return {"job": doc_jobs.start(conn, cards_fill.FILL, params={"cards": ids, "by": agent}, total=len(ids),
                                          by=agent)}

    try:
        result = await _call(request, call)
    except doc_jobs.JobError as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


ROUTES = [Route(API + "/documents/fill", endpoint, methods=["POST"])]
