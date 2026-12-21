"""Local signed-in owner's Catalyst queue."""
from starlette.responses import JSONResponse
from starlette.routing import Route

from ..catalyst import jobs, recovery, resources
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
                policy = resources.settings(conn, owner)
            else:
                policy = resources.configure(conn, owner, registry, body)
            return {**policy, "choices": resources.choices(registry, conn), "usage": resources.usage(conn, owner)}
        if job is None:
            if body is None:
                # Interrupted submissions can have no model-switch proposal. They
                # still need an owner decision, and may never be retried implicitly.
                rows = conn.execute("SELECT id FROM catalyst_job WHERE owner=%s AND state='waiting_user' "
                                    "ORDER BY created_at, id", (owner,))
                visible = []
                for (id_,) in rows:
                    try:
                        item = jobs.inspect(conn, registry, owner, id_)
                    except jobs.Refused as exc:
                        if exc.status not in (403, 404, 409):
                            raise
                        continue
                    if item["state"] == "waiting_user":
                        visible.append(item)
                        if len(visible) == 32:
                            break
                # the crystal «думает» while any of this owner's jobs is queued or running, even with no chat open;
                # without a live desktop session nothing claims them, so nothing is in progress
                active = conn.execute("SELECT count(*) FROM catalyst_job WHERE owner=%s AND state IN ('queued','running')",
                                      (owner,)).fetchone()[0] if recovery.live() else 0
                # how the newest finished job ended: the crystal flashes «готово» only after a completed one
                ended = conn.execute("SELECT id, state FROM catalyst_job WHERE owner=%s AND state NOT IN ('queued','running') "
                                     "ORDER BY created_at DESC, id DESC LIMIT 1", (owner,)).fetchone()
                return {"jobs": visible, "active": active,
                        "ended": {"id": str(ended[0]), "state": ended[1]} if ended else None}
            return jobs.create(conn, registry, owner, body)
        if body is None:
            return jobs.inspect(conn, registry, owner, job)
        return jobs.action(conn, registry, owner, job, body)

    try:
        result = await _call(request, operate)
    except jobs.Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, status_code=202 if job is None and request.method == "POST" else 200)


ROUTES = [Route(API + "/catalyst/jobs", endpoint, methods=["GET", "POST"]),
          Route(API + "/catalyst/jobs/{id:uuid}", endpoint, methods=["GET"]),
          Route(API + "/catalyst/jobs/{id:uuid}/actions", endpoint, methods=["POST"]),
          Route(API + "/catalyst/settings", endpoint, methods=["GET", "PUT"])]
