"""Local signed-in owner's Catalyst queue."""
from starlette.responses import JSONResponse
from starlette.routing import Route

from ..catalyst import jobs, recovery, resources, tariffs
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
            return {**policy, "choices": resources.choices(registry, conn), "usage": resources.usage(conn, owner),
                    "tariff": tariffs.status()}
        if job is None:
            if body is None:
                # Interrupted submissions can have no model-switch proposal. They
                # still need an owner decision, and may never be retried implicitly.
                # and jobs that wait for the subscription: they can be stopped or continued on the key
                # a command (a deep revision's «/deep_revision») is no title: the page names the job by its kind
                rows = conn.execute("SELECT id, CASE WHEN context->>'message' LIKE '/%%' THEN NULL "
                                    "ELSE left(context->>'message', 120) END, thread FROM catalyst_job WHERE owner=%s "
                                    "AND (state='waiting_user' OR (state='waiting_budget' AND proposal ? 'switch')) "
                                    "ORDER BY created_at, id", (owner,))
                visible = []
                for id_, message, thread in rows:
                    try:
                        item = jobs.inspect(conn, registry, owner, id_)
                    except jobs.Refused as exc:
                        if exc.status not in (403, 404, 409):
                            raise
                        continue
                    if item["state"] in ("waiting_user", "waiting_budget"):
                        # which job it is: the start of the question, next to its kind and time
                        # the thread lets the chat leave out the jobs its open conversation already shows
                        item = {**item, "thread": thread}
                        visible.append({**item, "message": message} if message else item)
                        if len(visible) == 32:
                            break
                # the crystal «думает» while any of this owner's jobs is queued or running, even with no chat open;
                # without a live desktop session nothing claims them, so nothing is in progress
                running = [str(id_) for (id_,) in conn.execute(
                    "SELECT id FROM catalyst_job WHERE owner=%s AND state IN ('queued','running') ORDER BY created_at, id",
                    (owner,))] if recovery.live() else []
                # the ids let the crystal see which jobs left the list and ask how each ended («готово» only after
                # completed ones), whatever order they finished in
                # without the desktop app's session a queued job waits for it: the page says so, before and after a start
                return {"jobs": visible, "active": len(running), "running": running[:64], "session": recovery.live()}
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
