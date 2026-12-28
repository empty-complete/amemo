"""«Новое» (design of 27 December, part 6; amemo/needs.py, amemo/catalyst/done.py).

GET /needs — the questions only this person can answer, their number, the cloud crystals with something unread and what
Catalyst did since it was last looked at. POST /needs/{key} {answer} — the answer → {undo}; POST /needs/{key}/later and
DELETE — «Позже» and «Отменить»; POST /needs/{key}/seen — opened; POST /needs/answers/{id}/undo — «Вернуть», with
{key} — one row of a group. POST /changesets/{id}/revert/undo — «Отменить» after a batch was reverted
(amemo/way_back.py): the same kept way back.
A person only, also on a team server: there a member gets what is addressed to them.

GET /catalyst/done — the last 30 days of Catalyst, ?day=&group= — one group of a day; POST /catalyst/done/seen;
POST /catalyst/done/undo {key} or {day, group, keys or expected} → with undo, for the «Отменить» after it.
The own amemo only."""
from __future__ import annotations

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import api, identity, needs, person_keys, way_back
from ..catalyst import done
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_v1 import _body, _call

WHAT, BACK = "the list of what needs an answer", "putting a reverted batch back"
NEEDS, DONE = API + "/needs", API + "/catalyst/done"


async def _run(request: Request, operation, *, status: int = 200, what: str = WHAT) -> Response:
    """operation(call) for the person of the request; on a server access.py has let in only a person."""
    state = request.app.state
    principal = getattr(request.state, "team", None)
    if principal is None:
        session.person_only(request, what)

    def run(conn):
        if principal is not None:
            return operation(needs.Call(conn, principal.person, principal.agent, role=principal.role,
                                        address=getattr(request.state, "address", None)))
        agent = request.state.agent
        return operation(needs.Call(conn, api._reader(conn, agent) or identity.ensure(conn, agent), agent,
                                    state=state.settings.state, settings=state.settings, store=state.store,
                                    owner=state.catalyst_owner,
                                    backup=state.autobackup and state.autobackup.state.read))
    try:
        out = await _call(request, run)
    except needs.NeedError as e:
        raise problems.Problem(e.status, e.code, str(e), **e.extra) from None
    except (person_keys.KeysRefused, Refused) as e:
        raise problems.Problem(e.status, e.code, str(e).replace("_", " ")) from None
    if status == 204:
        return Response(status_code=204)
    return JSONResponse(out, headers={"Cache-Control": "no-store"})


async def page(request: Request) -> Response:
    return await _run(request, needs.page)


async def answer(request: Request) -> Response:
    body = await _body(request)
    if set(body) != {"answer"}:
        raise problems.Problem(400, "bad_request", "answer: the chosen answer is expected")
    return await _run(request, lambda call: needs.answer(call, request.path_params["key"], body["answer"]))


async def later(request: Request) -> Response:
    key = request.path_params["key"]
    if request.method == "DELETE":
        return await _run(request, lambda call: needs.not_later(call, key), status=204)
    return await _run(request, lambda call: needs.later(call, key))


async def seen(request: Request) -> Response:
    return await _run(request, lambda call: needs.seen(call, request.path_params["key"]), status=204)


async def undo(request: Request) -> Response:
    body = await _body(request) if await request.body() else {}
    if body and (set(body) != {"key"} or not isinstance(body["key"], str)):
        raise problems.Problem(400, "bad_request", "key: a row of the answer, or no body at all")
    return await _run(request, lambda call: needs.undo(call, request.path_params["id"], body.get("key")))


async def revert_undo(request: Request) -> Response:
    if not request.state.agent.startswith(identity.PERSON_PREFIX):       # the rule lets in Catalyst of a member too
        raise problems.Problem(403, "forbidden", f"{BACK} is done only by the person who reverted it")
    return await _run(request, lambda call: way_back.undo(call, request.path_params["id"]), what=BACK)


async def done_view(request: Request) -> Response:
    q = request.query_params
    return await _run(request, lambda call: done.view(call.conn, q.get("day"), q.get("group")))


async def done_seen(request: Request) -> Response:
    return await _run(request, lambda call: done.seen(call.conn, call.person), status=204)


async def done_undo(request: Request) -> Response:
    body = await _body(request)
    fields = set(body)
    if fields == {"day", "group", "keys"}:
        keys = body["keys"]
        if not isinstance(keys, list) or not keys or not all(isinstance(k, str) for k in keys):
            raise problems.Problem(400, "bad_request", "a list of keys is expected")
    elif fields == {"day", "group", "expected"}:
        if type(body["expected"]) is not int or body["expected"] < 1:
            raise problems.Problem(400, "bad_request", "a positive count is expected")
    elif fields != {"key"}:
        raise problems.Problem(400, "bad_request", "key, or day and group with keys or expected, is required")
    return await _run(request, lambda call: done.take_back(call, **body))


ROUTES = [
    Route(NEEDS, page, methods=["GET"]),
    Route(f"{NEEDS}/answers/{{id:uuid}}/undo", undo, methods=["POST"]),
    Route(f"{NEEDS}/{{key}}", answer, methods=["POST"]),
    Route(f"{NEEDS}/{{key}}/later", later, methods=["POST", "DELETE"]),
    Route(f"{NEEDS}/{{key}}/seen", seen, methods=["POST"]),
    Route(f"{API}/changesets/{{id:uuid}}/revert/undo", revert_undo, methods=["POST"]),
    Route(DONE, done_view, methods=["GET"]),
    Route(f"{DONE}/seen", done_seen, methods=["POST"]),
    Route(f"{DONE}/undo", done_undo, methods=["POST"]),
]
