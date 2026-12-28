"""One spoken change of the open draft. Aborting the POST stops the model, including a request to an own address."""
from threading import Event

import anyio
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import team
from ..agents import chat, spoken
from . import problems, session
from .app import API
from .http_chat import _owner
from .http_v1 import _body, _call


async def _until_closed(request, work):
    """The body has been consumed. Listen for the page going away until the worker has finished."""
    cancel = Event()

    async def watch():
        try:
            while (await request.receive())["type"] != "http.disconnect":
                pass
        finally:
            cancel.set()                                # also when the service cancels the request

    async with anyio.create_task_group() as tasks:
        tasks.start_soon(watch)
        try:
            return await _call(request, lambda conn: work(conn, cancel))
        except Exception as exc:
            error = exc                                 # keep the original problem outside the task group
        finally:
            tasks.cancel_scope.cancel()
    raise error


async def endpoint(request: Request) -> JSONResponse:
    session.person_only(request, "a spoken change")
    owner, body = _owner(request), await _body(request)

    def prepare(conn, cancel):
        if team.initialised(conn):
            raise problems.Problem(403, "off_in_team", "a spoken change belongs to the local app")
        return spoken.turn(conn, request.path_params["ref"], body, owner=owner, cancel=cancel)

    try:
        result = await _until_closed(request, prepare)
    except chat.ChatError as exc:
        raise problems.Problem(exc.status, exc.code, str(exc)) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


ROUTES = [Route(f"{API}/records/{{ref}}/spoken", endpoint, methods=["POST"])]
