"""What Catalyst has to say to the person of this computer: his offers and the message about the new defaults."""
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import team
from ..catalyst import notices
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_chat import _owner
from .http_v1 import _body, _call


async def endpoint(request):
    session.person_only(request, "Catalyst's notices")
    _owner(request)
    word = None
    if request.method == "POST":
        body = await _body(request)
        word = body.get("answer")
        if body.keys() != {"answer"} or word not in notices.WORDS:
            raise problems.Problem(400, "bad_request", f"answer: one of {', '.join(notices.WORDS)}")

    def operate(conn):
        if team.initialised(conn):
            raise Refused("scope_unavailable", 403)
        if word:
            notices.answer(conn, request.path_params["id"], word)
        return notices.listing(conn)

    try:
        value = await _call(request, operate)
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(value, headers={"Cache-Control": "no-store"})


ROUTES = [Route(API + "/catalyst/notices", endpoint, methods=["GET"]),
          Route(API + "/catalyst/notices/{id:uuid}", endpoint, methods=["POST"])]
