"""Local signed-in owner's Catalyst queue."""
from starlette.responses import JSONResponse
from starlette.routing import Route

from ..catalyst import jobs, resources
from . import problems, session
from .app import API
from .http_chat import _owner
from .http_v1 import _body, _call


async def endpoint(request):
    session.person_only(request, "Catalyst jobs")
    _owner(request)
    owner = request.app.state.catalyst_owner
    registry = request.app.state.catalyst_registry
    body = await _body(request) if request.method != "GET" else None
    job = request.path_params.get("id")

    def operate(conn):
        if request.url.path.endswith("/settings"):
            if body is None:
                return resources.settings(conn, owner)
            return resources.configure(conn, owner, registry, body)
        if job is None:
            return jobs.create(conn, registry, owner, body)
        if body is None:
            return jobs.inspect(conn, registry, owner, job)
        return jobs.action(conn, registry, owner, job, body)

    try:
        result = await _call(request, operate)
    except jobs.Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, status_code=202 if job is None and request.method == "POST" else 200)


ROUTES = [Route(API + "/catalyst/jobs", endpoint, methods=["POST"]),
          Route(API + "/catalyst/jobs/{id:uuid}", endpoint, methods=["GET"]),
          Route(API + "/catalyst/jobs/{id:uuid}/actions", endpoint, methods=["POST"]),
          Route(API + "/catalyst/settings", endpoint, methods=["GET", "PUT"])]
