"""The autobackup (amemo/autobackup.py): what its rows in the settings ask.

GET /autobackup — the switch, the folder, how often, how many, the last copy and the state; only the state file is read,
  never the folder.
PUT /autobackup — any of on, folder, every, keep. A folder is tried first; a refusal changes nothing: 409 path,
  no_folder, no_right, folder_taken, away, folder_needed.
POST /autobackup/run — «Сделать сейчас», also with the switch off: 202.
All three — only the person of a personal service; a team server has no autobackup."""
from __future__ import annotations

from functools import partial

from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse
from starlette.routing import Route

from ..autobackup import EVERY, KEEP, Refused
from . import problems, session
from .app import API
from .http_v1 import _body

AUTOBACKUP = API + "/autobackup"
FIELDS = {"on": lambda v: type(v) is bool, "folder": lambda v: isinstance(v, str), "every": lambda v: v in EVERY,
          "keep": lambda v: type(v) is int and v in KEEP}


async def endpoint(request):
    session.person_only(request, "The backup")
    backup = request.app.state.autobackup
    call, status = backup.view, 200
    if request.method == "PUT":
        body = await _body(request)
        if not body or not all(name in FIELDS and FIELDS[name](value) for name, value in body.items()):
            raise problems.Problem(422, "invalid_request", "any of on, folder, every, keep with a value of the list")
        call = partial(backup.save, **body)
    elif request.method == "POST":
        call, status = backup.press, 202
    try:
        view = await run_in_threadpool(call)
    except Refused as e:
        raise problems.Problem(409, e.code, str(e)) from None
    except OSError as e:                             # held by an antivirus, or the disk of this computer is full
        raise problems.Problem(503, "state_unavailable", f"the state of the backup: {e.strerror}") from e
    return JSONResponse(view, status_code=status, headers={"Cache-Control": "no-store"})


ROUTES = [
    Route(AUTOBACKUP, endpoint, methods=["GET", "PUT"]),
    Route(AUTOBACKUP + "/run", endpoint, methods=["POST"]),
]
