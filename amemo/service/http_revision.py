"""Local scope preview, durable report library and comparisons."""

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import team
from ..catalyst.dispatch import Refused
from ..catalyst.revision import reports, scope, snapshot
from . import problems, session
from .app import API
from .http_chat import _owner
from .http_v1 import _body, _call


async def endpoint(request):
    session.person_only(request, "Catalyst revision")
    _owner(request)
    state = request.app.state
    body = await _body(request) if request.method == "POST" else None
    rid = request.path_params.get("id")

    def operate(conn):
        if team.initialised(conn):
            raise Refused("scope_unavailable", 403)
        if body is not None and rid is not None:
            with conn.transaction():
                return reports.decline(conn, state.catalyst_owner, rid, body)
        if body is not None:
            return snapshot.preview(conn, state.catalyst_registry, state.catalyst_owner, body)
        with conn.transaction():
            if rid is None:
                return reports.history(conn, state.catalyst_owner)
            if request.method == "DELETE":
                return reports.delete(conn, state.catalyst_owner, rid)
            against = request.query_params.get("against")
            return reports.read(
                conn, state.catalyst_owner, rid, scope.report_id(against) if against else None
            )

    try:
        return JSONResponse(await _call(request, operate), headers={"Cache-Control": "no-store"})
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None


ROUTES = [
    Route(API + "/catalyst/revision/preview", endpoint, methods=["POST"]),
    Route(API + "/catalyst/reports", endpoint, methods=["GET"]),
    Route(API + "/catalyst/reports/{id:uuid}", endpoint, methods=["GET", "DELETE"]),
    Route(API + "/catalyst/reports/{id:uuid}/declined", endpoint, methods=["POST"]),
]
