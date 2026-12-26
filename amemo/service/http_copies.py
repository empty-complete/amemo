"""Копии по нажатию (литература, lit-10a; спецификация, раздел 6.7).

POST /objects/{id}/versions/{n}/copy — «Хранить копию»: {"state": "copy"}; байтов здесь нет — 404 file_not_here;
  файл изменился, пока копировался, — 409 other_file.
DELETE /objects/{id}/versions/{n}/copy — «Убрать копию»: {"state": …}; отпечатка больше нигде нет — 409
  copy_nowhere («Больше нигде нет.»); копии нет — 409 no_copy.
POST /documents/copies/remove — «Убрать копии» работой со счётом и «Стоп»: {"objects": [id…]} или {"all": true};
  ответ — работа (DocJob).
Всё — только человек своей службы; на сервере команды нет."""
from __future__ import annotations

import uuid

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import copies, doc_jobs, objects, team
from ..catalyst.dispatch import Refused
from ..ocfl_store import StoreError
from . import problems, session
from .app import API
from .http_v1 import _body, _call


def _version(request) -> tuple[uuid.UUID, int]:
    try:
        return objects.object_uuid(request.path_params["id"]), int(request.path_params["n"])
    except ValueError:
        raise problems.Problem(404, "not_found", "no such version") from None


def _problem(exc: Exception) -> problems.Problem:
    if isinstance(exc, copies.CopyError):
        if exc.code == "copy_nowhere":
            return problems.Problem(409, "copy_nowhere", "the file is not found anywhere else")
        if exc.code == "no_copy":
            return problems.Problem(409, "no_copy", "there is no copy of this file")
        if exc.code == "other_file":
            return problems.Problem(409, "other_file", "the file changed while it was copied")
        return problems.Problem(exc.status, exc.code, str(exc))
    if isinstance(exc, Refused):
        return problems.Problem(exc.status, exc.code, exc.code)
    if isinstance(exc, doc_jobs.JobError):
        return problems.Problem(exc.status, exc.code, str(exc))
    if isinstance(exc, objects.ObjectError):
        return problems.Problem(404 if exc.code == "not_found" else 422, exc.code or "invalid_request", str(exc))
    return problems.Problem(503, "store_unavailable", str(exc))


def _own(conn) -> None:
    if team.initialised(conn):
        raise Refused("unavailable", 403)


async def _run(request, call):
    try:
        return JSONResponse(await _call(request, call), headers={"Cache-Control": "no-store"})
    except (copies.CopyError, doc_jobs.JobError, objects.ObjectError, StoreError, Refused) as exc:
        raise _problem(exc) from None


async def keep_endpoint(request):
    session.person_only(request, "Keeping a copy")
    oid, n = _version(request)
    agent = request.state.agent

    def call(conn):
        _own(conn)
        return copies.keep(conn, request.app.state.store, oid, n, by=agent)

    return await _run(request, call)


async def forget_endpoint(request):
    session.person_only(request, "Removing a copy")
    oid, n = _version(request)
    agent = request.state.agent

    def call(conn):
        _own(conn)
        return copies.forget(conn, request.app.state.store, oid, n, by=agent)

    return await _run(request, call)


async def remove_endpoint(request):
    session.person_only(request, "Removing copies")
    body = await _body(request)
    if body == {"all": True}:
        which = None
    elif set(body) == {"objects"} and isinstance(body["objects"], list) and 0 < len(body["objects"]) <= 10_000:
        try:
            which = [objects.object_uuid(x) for x in body["objects"]]
        except (ValueError, TypeError):
            raise problems.Problem(422, "invalid_request", "objects are ids") from None
    else:
        raise problems.Problem(422, "invalid_request", "send {objects: [id…]} or {all: true}")
    agent = request.state.agent

    def call(conn):
        _own(conn)
        return copies.forget_many(conn, request.app.state.store, which, by=agent)

    return await _run(request, call)


ROUTES = [
    Route(API + "/objects/{id}/versions/{n}/copy", keep_endpoint, methods=["POST"]),
    Route(API + "/objects/{id}/versions/{n}/copy", forget_endpoint, methods=["DELETE"]),
    Route(API + "/documents/copies/remove", remove_endpoint, methods=["POST"]),
]
