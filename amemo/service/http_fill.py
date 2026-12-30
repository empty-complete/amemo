"""«Каталист» на карточках (литература, lit-20; спецификация, раздел 5.6).

POST /documents/fill — {"cards": [...]} без «ask»: сколько карточек с файлом, без модели. С preview: true — ещё
и маркер плана для проверки при «Спросить». С ask: true — одна карточка — модель сразу и итог
({"written", "proposal"}), набор — работа fill со счётом и «Стоп» ({"job"}). Модели уходит текст только первых двух
страниц и последней (cards_fill.ask). Только человек своей службы; на сервере команды адреса нет (403)."""
from __future__ import annotations

import hashlib
import json
import uuid

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import cards_fill, doc_jobs, team
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_v1 import _body, _call


def _plan(agent: str, ids: list[str], inputs: list[dict]) -> str:
    """A comparison only. The client never supplies the files or the authority to read them."""
    return hashlib.sha256(json.dumps([agent, ids, inputs], sort_keys=True).encode()).hexdigest()


async def endpoint(request):
    session.person_only(request, "Catalyst")
    agent = request.app.state.settings.agent
    if request.state.agent != agent:
        raise problems.Problem(403, "person_required", "Only the owner can fill cards")
    body = await _body(request)
    store = request.app.state.store

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        ids = body.get("cards")
        ask = body.get("ask", False)
        allowed = {"cards", "ask", "plan" if ask else "preview"}
        if set(body) - allowed or not isinstance(ask, bool) \
                or not isinstance(body.get("preview", False), bool) or not isinstance(body.get("plan", ""), str) \
                or not isinstance(ids, list) or not ids or len(ids) > cards_fill.ASK_CARDS \
                or not all(isinstance(i, str) for i in ids):
            raise Refused("invalid_request", 422)
        try:
            ids = list(dict.fromkeys(str(uuid.UUID(i)) for i in ids))
        except ValueError:
            raise Refused("invalid_request", 422) from None
        inputs = cards_fill.fill_inputs(conn, store, ids, agent=agent)
        if not ask:
            return {"files": len(inputs), **({"plan": _plan(agent, ids, inputs)} if body.get("preview") else {})}
        # A19 presses have no marker. Freeze their inputs here too, before any work can be deferred.
        if "plan" in body and body["plan"] != _plan(agent, ids, inputs):
            raise Refused("fill_changed", 409)
        if not inputs:
            raise Refused("fill_changed", 409)
        if len(ids) == 1:
            return cards_fill.ask(conn, store, ids[0], agent=agent, confirmed=inputs[0])
        cards_fill.model(conn)  # Check availability before queuing. Each step resolves its own confirmed connection.
        return {"job": doc_jobs.start(conn, cards_fill.FILL, params={"inputs": inputs, "by": agent},
                                      total=len(inputs), by=agent)}

    try:
        result = await _call(request, call)
    except doc_jobs.JobError as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


ROUTES = [Route(API + "/documents/fill", endpoint, methods=["POST"])]
