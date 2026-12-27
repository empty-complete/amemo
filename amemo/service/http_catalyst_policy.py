"""How soon Catalyst looks at a crystal, and what he may do there: read here, chosen in http_rights."""
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api
from ..catalyst import scope
from . import session
from .app import API
from .http_v1 import _body, _call


async def policy(request):
    session.person_only(request, "changing Catalyst access")
    owner = request.app.state.settings.agent
    if not api.is_owner(request.state.agent, request.state.can_write, owner):
        raise api.Forbidden("only the local owner may manage Catalyst access")
    if request.method == "GET":
        value = await _call(request, lambda conn: scope.settings(conn, owner))
    else:
        body = await _body(request)
        value = await _call(request, lambda conn: scope.update(conn, owner, body))
    return JSONResponse(value, headers={"Cache-Control": "no-store"})


ROUTES = [Route(f"{API}/catalyst/policy", policy, methods=["GET", "PUT"])]
