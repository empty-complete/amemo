"""Работы со счётом на экране (литература, lit-7): GET /documents/jobs — последние работы; POST
/documents/jobs/{id}/stop и /continue — «Стоп» и «Продолжить». Только человек своей службы; на сервере команды
работ нет."""
from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import doc_jobs, team
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_v1 import _call


async def endpoint(request):
    session.person_only(request, "Jobs of documents")
    job = request.path_params.get("id")
    path = request.url.path

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        try:
            if path.endswith("/stop"):
                return doc_jobs.stop(conn, job)
            if path.endswith("/undo"):
                return doc_jobs.undo(conn, request.app.state.store, job, agent=request.state.agent)
            if path.endswith("/continue"):
                return doc_jobs.resume(conn, job, agent=request.app.state.settings.agent)
            return {"items": doc_jobs.view(conn)}
        except doc_jobs.JobError as e:
            raise Refused(e.code, e.status) from None

    try:
        result = await _call(request, call)
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


JOB = API + "/documents/jobs/{id:uuid}"
ROUTES = [
    Route(API + "/documents/jobs", endpoint, methods=["GET"]),
    Route(JOB + "/stop", endpoint, methods=["POST"]),
    Route(JOB + "/continue", endpoint, methods=["POST"]),
    Route(JOB + "/undo", endpoint, methods=["POST"]),
]
