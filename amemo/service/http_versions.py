"""HTTP of the versions of one record (spec 2026-12-23-amemo-record-versions-design, plan part 3).

Reading the versions and comparing two dots: any reader (amemo/versions/view.py applies the visibility rules; a
version the caller may not read is answered as if it did not exist). Every action — take, merge, keep, own, send,
different, undo and the bulk actions of a crystal — is a person's click in the app of their own amemo
(session.person_only: a model, a token, a cloud chat and a team server get 403 person_required); on a team server
these routes are off (access.LOC). Answering a proposal on a team server is a member's, a person's (access.HTTP); on a
member's own amemo it goes to the server of the connected crystal.
"""
from __future__ import annotations

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from . import problems, session
from .app import API
from .http_v1 import _body, _call

PERSON = "an action about versions of a record"


def _uuid_param(request: Request, name: str) -> str:
    import uuid
    raw = request.query_params.get(name)
    if raw is None or raw == "":
        raise problems.Problem(400, "bad_request", f"{name}: a revision id is required")
    try:
        return str(uuid.UUID(raw))
    except ValueError:
        raise problems.Problem(400, "bad_request", f"{name}: a revision id (uuid) is required") from None


def _dot_param(request: Request, name: str) -> str | None:
    """A version named in an address: an id, its last signs or a number (view._wanted); an empty name is none."""
    raw = request.query_params.get(name)
    if raw and (len(raw) > 64 or not raw.isascii()):
        raise problems.Problem(400, "bad_request", f"{name}: a revision id or number is required")
    return raw or None


def _limit(request: Request) -> int:
    raw = request.query_params.get("limit") or "50"
    if not raw.isascii() or not raw.isdigit() or not 1 <= int(raw) <= 200:
        raise problems.Problem(400, "bad_request", "limit: a whole number from 1 to 200 is required")
    return int(raw)


def _ctx(request: Request) -> dict:
    """What the joined view needs to apply the visibility rules of this request."""
    return {"agent": request.state.agent, "team": bool(request.app.state.team),
            "principal": getattr(request.state, "team", None)}


async def get_versions(request: Request) -> JSONResponse:
    from ..versions import view
    ref, at, cursor, limit = (request.path_params["ref"], _dot_param(request, "at"),
                              request.query_params.get("cursor"), _limit(request))
    revision = _dot_param(request, "revision")
    ctx = _ctx(request)
    return JSONResponse(await _call(request, lambda conn: _people(request, conn, view.graph(
        conn, ref, at=at, cursor=cursor, limit=limit, revision=revision, **ctx))))


def _people(request: Request, conn, graph: dict) -> dict:
    """Имена «Версий» с номером у тёзок и «Имя у меня» (people-repairs-0): каждый who графа."""
    from .http_v1 import _people_names
    found: list = []

    def walk(item) -> None:
        if isinstance(item, dict):
            if isinstance(item.get("who"), dict):
                found.append(item["who"])
            for value in item.values():
                walk(value)
        elif isinstance(item, list):
            for value in item:
                walk(value)
    walk(graph)
    _people_names(request, conn, found)
    return graph


async def compare(request: Request) -> JSONResponse:
    from ..versions import view
    ref, a, b = request.path_params["ref"], _uuid_param(request, "from"), _uuid_param(request, "to")
    ctx = _ctx(request)
    return JSONResponse(await _call(request, lambda conn: view.compare(conn, ref, a, b, **ctx)))


def _action(name: str):
    """A person's action on one record: actions.<name>(conn, ref, body, agent=…, objects=…)."""
    async def handler(request: Request) -> JSONResponse:
        session.person_only(request, PERSON)
        from ..versions import actions
        body = await _body(request)
        ref, agent, store = request.path_params["ref"], request.state.agent, request.app.state.store
        operation = getattr(actions, name)
        return JSONResponse(await _call(request, lambda conn: operation(conn, ref, body, agent=agent, objects=store)))
    handler.__name__ = name
    return handler


async def proposal_preview(request: Request) -> JSONResponse:
    if not request.app.state.team:
        session.person_only(request, PERSON)
    from ..versions import actions
    # the body is optional: {choices, digest} as the draft preview takes them; an older client sends none
    sent = request.headers.get("content-length", "").strip() not in ("", "0") or "transfer-encoding" in request.headers
    body = await _body(request) if sent else {}
    ref, item, agent = request.path_params["ref"], request.path_params["id"], request.state.agent
    principal = getattr(request.state, "team", None)
    store = request.app.state.store
    return JSONResponse(await _call(request, lambda conn: actions.proposal_preview(
        conn, ref, item, body, agent=agent, principal=principal, objects=store)))


async def proposal_answer(request: Request) -> JSONResponse:
    if not request.app.state.team:
        session.person_only(request, PERSON)
    from ..versions import actions
    body = await _body(request)
    ref, item, agent = request.path_params["ref"], request.path_params["id"], request.state.agent
    principal = getattr(request.state, "team", None)
    store = request.app.state.store
    return JSONResponse(await _call(request, lambda conn: actions.proposal_answer(
        conn, ref, item, body, agent=agent, principal=principal, objects=store)))


async def draft_preview(request: Request) -> JSONResponse:
    """The merge of an unsaved draft: locally the person, on a team server a member who may edit (access.HTTP)."""
    if not request.app.state.team:
        session.person_only(request, PERSON)
    from ..versions import actions
    body = await _body(request)
    ref, agent = request.path_params["ref"], request.state.agent
    return JSONResponse(await _call(request, lambda conn: actions.draft_preview(conn, ref, body, agent=agent)))


async def undo(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from ..versions import actions
    body = await _body(request)
    agent = request.state.agent
    return JSONResponse(await _call(request, lambda conn: actions.undo(conn, body, agent=agent)))


async def crystal_summary(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from ..versions import store
    crystal = request.path_params["id"]
    agent = request.state.agent
    return JSONResponse(await _call(request, lambda conn: store.summary(conn, crystal, agent=agent)))


async def crystal_apply(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from ..versions import actions
    body = await _body(request)
    crystal, agent, pool = request.path_params["id"], request.state.agent, request.app.state.pool
    store = request.app.state.store
    run = await _call(request, lambda conn: actions.crystal_apply(conn, crystal, body, agent=agent, pool=pool,
                                                                  objects=store))
    return JSONResponse(run, status_code=202 if run.get("state") == "running" else 200)


R = f"{API}/records/{{ref}}/versions"
ROUTES = [
    Route(R, get_versions, methods=["GET"]),
    Route(f"{R}/compare", compare, methods=["GET"]),
    Route(f"{R}/merge/preview", _action("merge_preview"), methods=["POST"]),
    Route(f"{R}/draft/preview", draft_preview, methods=["POST"]),
    Route(f"{R}/merge", _action("merge"), methods=["POST"]),
    Route(f"{R}/take", _action("take"), methods=["POST"]),
    Route(f"{R}/keep", _action("keep"), methods=["POST"]),
    Route(f"{R}/own", _action("own"), methods=["POST"]),
    Route(f"{R}/send/preview", _action("send_preview"), methods=["POST"]),
    Route(f"{R}/send", _action("send"), methods=["POST"]),
    Route(f"{R}/different", _action("different"), methods=["POST"]),
    Route(f"{R}/one", _action("one"), methods=["POST"]),
    Route(f"{R}/proposals/{{id}}/preview", proposal_preview, methods=["POST"]),
    Route(f"{R}/proposals/{{id}}", proposal_answer, methods=["POST"]),
    Route(f"{API}/versions/undo", undo, methods=["POST"]),
    Route(f"{API}/crystals/{{id}}/versions", crystal_summary, methods=["GET"]),
    Route(f"{API}/crystals/{{id}}/versions", crystal_apply, methods=["POST"]),
]
