"""Owner-only team settings. GET /catalyst/team never opens Git or contacts GitHub; /github only runs
`gh api user` and reads its HTTP status."""

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import team
from ..catalyst.team import changes, history, packages
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_chat import _owner
from .http_v1 import _body, _call


async def endpoint(request):
    session.person_only(request, "Catalyst team settings")
    _owner(request)
    state = request.app.state
    owner = state.catalyst_owner
    runtime = state.catalyst_registry
    repo = history.repository(state.settings.state, owner)
    body = await _body(request) if request.method == "POST" else None
    action = request.url.path.rsplit("/", 1)[1]

    def operate(conn):
        if team.initialised(conn):
            raise Refused("scope_unavailable", 403)
        if action == "github":
            return dict(cli=packages.gh_status())
        if body is None:
            return changes.state(conn, owner, runtime, repo)
        if action == "compare":
            return changes.compare(conn, owner, repo, body)
        fn = changes.preview if action == "preview" else changes.apply
        return fn(conn, owner, runtime, repo, body)

    try:
        result = await _call(request, operate)
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    except (ValueError, KeyError, TypeError) as exc:
        raise problems.Problem(400, "invalid_team_request", "Invalid team settings") from exc
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


ROUTES = [
    Route(API + "/catalyst/team", endpoint),
    Route(API + "/catalyst/team/preview", endpoint, methods=["POST"]),
    Route(API + "/catalyst/team/apply", endpoint, methods=["POST"]),
    Route(API + "/catalyst/team/compare", endpoint, methods=["POST"]),
    Route(API + "/catalyst/team/github", endpoint, methods=["GET"]),
]
