"""What Catalyst's work costs: the report of the page and «erase the statistics»."""
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import team
from ..catalyst import spending, spending_report
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_chat import _owner
from .http_v1 import _call


async def endpoint(request):
    session.person_only(request, "Catalyst statistics")
    _owner(request)

    def operate(conn):
        if team.initialised(conn):
            raise Refused("scope_unavailable", 403)
        if request.method == "DELETE":
            spending.erase(conn)
        return spending_report.report(conn)

    try:
        value = await _call(request, operate)
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(value, headers={"Cache-Control": "no-store"})


ROUTES = [Route(API + "/catalyst/usage", endpoint, methods=["GET", "DELETE"])]
