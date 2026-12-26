"""«В сети» и «Отозванные» (литература, lit-28; спецификация, разделы 4.8 и 5.6).

POST /documents/lookup — {"cards": [...]} без «search»: по строке на получателя, без сети; {"cards": [...],
"search": true} — нажатие «Искать»: одна карточка — запрос сразу и итог, набор — работа lookup со счётом и «Стоп»;
{"job": id} — итоги работы. POST /documents/lookup/apply — {"job", "picks": [{"card", "candidate"}]}: «Верно» и
«Принять». POST /documents/retractions/check — «Проверить»: список Retraction Watch скачивается по этому нажатию и
сверяется на компьютере. Всё — только человек своей службы; на сервере команды адресов нет (403 unavailable)."""
from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import doc_jobs, team, visibility
from ..catalyst.dispatch import Refused
from ..cite.lookup import work
from . import problems, session
from .app import API
from .http_v1 import _body, _call


def _cards(body: dict) -> list[str]:
    ids = body.get("cards")
    if not isinstance(ids, list) or not ids or len(ids) > work.MAX_CARDS or not all(isinstance(i, str) for i in ids):
        raise Refused("invalid_request", 422)
    return ids


async def endpoint(request):
    session.person_only(request, "Look up")
    agent = request.state.agent
    path = request.url.path
    body = await _body(request)
    store = request.app.state.store
    state = request.app.state.settings.state

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        every = [row[0] for row in conn.execute("SELECT id FROM crystal")]
        with visibility.using(every):
            if path.endswith("/retractions/check"):
                if body and body != {"via": "crossref"}:
                    raise Refused("invalid_request", 422)
                return work.check_retractions(conn, store, state, agent=agent, via=(body or {}).get("via"))
            if path.endswith("/lookup/apply"):
                picks = body.get("picks")
                shown = body.get("shown")                  # how many rows of the set the window had at the press
                if set(body) - {"shown"} != {"job", "picks"} or not isinstance(picks, list) or not picks \
                        or len(picks) > work.MAX_CARDS or not (shown is None or type(shown) is int and shown >= 0):
                    raise Refused("invalid_request", 422)
                return work.apply(conn, store, body["job"], picks, agent=agent, shown=shown)
            if set(body) == {"job"}:
                return work.results(conn, body["job"])
            if set(body) == {"job", "close"} and body["close"] is True:
                return work.close(conn, body["job"])
            if set(body) - {"cards", "search"} or body.get("search", False) not in (True, False):
                raise Refused("invalid_request", 422)
            ids = _cards(body)
            if not body.get("search"):
                return work.plan(conn, ids)
            if len(set(ids)) == 1:
                return work.one(conn, ids[0], by=agent)
            return work.start(conn, ids, by=agent)

    try:
        result = await _call(request, call)
    except work.Refusal as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " "), **exc.extra) from None
    except doc_jobs.JobError as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


ROUTES = [Route(API + "/documents/" + end, endpoint, methods=["POST"])
          for end in ("lookup", "lookup/apply", "retractions/check")]
