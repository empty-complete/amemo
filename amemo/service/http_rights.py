"""What each agent may do in each crystal (amemo/rights.py): the choice belongs to the signed-in person alone."""
import uuid

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api, rights
from ..agents import connections, seen
from . import session
from .app import API
from .http_v1 import _body, _call

# the sites (kind cloud) have a grant of their own, not a right of a program
AGENTS = frozenset({rights.CATALYST, rights.OTHERS, *(p.id for p in connections.PROGRAMS if p.kind == "agent")})


def _owner(request) -> str:
    session.person_only(request, "changing the rights of agents")
    owner = request.app.state.settings.agent
    if not api.is_owner(request.state.agent, request.state.can_write, owner):
        raise api.Forbidden("only the local owner may manage the rights of agents")
    return owner


def _who(value) -> str:
    if value not in AGENTS:
        raise api.BadRequest(f"who: one of {', '.join(sorted(AGENTS))} is required")
    return value


async def listing(request):
    owner, who = _owner(request), _who(request.query_params.get("who"))
    value = await _call(request, lambda conn: rights.listing(conn, owner, who))
    return JSONResponse(value, headers={"Cache-Control": "no-store"})


async def choose(request):
    owner, body = _owner(request), await _body(request)
    if set(body) not in ({"version", "who", "sort", "mode"}, {"version", "who", "crystal", "mode"}) \
            or type(body["version"]) is not int or not isinstance(body["who"], str):
        raise api.BadRequest("expected version, who, one of sort and crystal, and mode")
    who, crystal = _who(body["who"]), None
    if "crystal" in body:
        try:
            crystal = uuid.UUID(str(body["crystal"]))
        except ValueError:
            raise api.BadRequest("expected a crystal UUID") from None
    value = await _call(request, lambda conn: rights.choose(conn, owner, who, seen=body["version"],
                                                            sort=body.get("sort"), crystal=crystal, mode=body["mode"]))
    return JSONResponse(value, headers={"Cache-Control": "no-store"})


async def notice(request):
    """Told once after the update that brought the rights: agents now only read cloud crystals. Nobody hears it who
    never let a program in (seen — the log of their calls)."""
    owner = _owner(request)
    if request.method == "GET":
        called = bool(seen.read(request.app.state.settings.state))
        due = await _call(request, lambda conn: called and rights.notice_due(conn, owner))
    else:
        body = await _body(request)
        if set(body) != {"answer"} or body["answer"] not in ("ok", "undo"):
            raise api.BadRequest("answer: ok or undo is required")
        await _call(request, lambda conn: rights.answer_notice(conn, owner, undo=body["answer"] == "undo"))
        due = False
    return JSONResponse({"due": due}, headers={"Cache-Control": "no-store"})


ROUTES = [Route(f"{API}/rights", listing, methods=["GET"]),
          Route(f"{API}/rights", choose, methods=["PUT"]),
          Route(f"{API}/rights/notice", notice, methods=["GET", "POST"])]
