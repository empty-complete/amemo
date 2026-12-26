"""Копии по нажатию (литература, lit-10a; спецификация, раздел 6.7).

POST /objects/{id}/versions/{n}/copy — «Хранить копию»: {"state": "copy"}; байтов здесь нет — 404 file_not_here;
  файл изменился, пока копировался, — 409 other_file.
DELETE /objects/{id}/versions/{n}/copy — «Убрать копию»: {"state": …}; отпечатка больше нигде нет — 409
  copy_nowhere («Больше нигде нет.»); копии нет — 409 no_copy.
POST /documents/copies/remove — «Убрать копии» работой со счётом и «Стоп»: {"objects": [id…]} или {"all": true};
  ответ — работа (DocJob).
GET /documents/copies — «Копии: 214 файлов, 3,1 ГБ»: {"files", "bytes"} (lit-10b).
GET /documents/copies/preview — перед «Убрать копии»: {"will", "nowhere", "drives"}.
POST /backups/snapshot — «Сделать бэкап» с экрана: {"with_files": bool}; ответ — имя, время, «Файлов вне бэкапа».
GET /backups/outside — сколько файлов не попадёт в бэкап без «С файлами»: для уведомления «Бэкап без файлов».
Всё — только человек своей службы; на сервере команды нет."""
from __future__ import annotations

import uuid
from pathlib import Path

from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import backup, copies, doc_jobs, objects, team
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


async def counts_endpoint(request):
    session.person_only(request, "Copies")

    def call(conn):
        _own(conn)
        return copies.counts(conn)

    return await _run(request, call)


async def preview_endpoint(request):
    session.person_only(request, "Copies")

    def call(conn):
        _own(conn)
        return copies.preview(conn, request.app.state.store)

    return await _run(request, call)


async def outside_endpoint(request):
    session.person_only(request, "The backup")

    def call(conn):
        _own(conn)
        return {"outside_files": backup.outside_files(conn, request.app.state.store)}

    return await _run(request, call)


async def snapshot_endpoint(request):
    session.person_only(request, "Making a backup")
    body = await _body(request)
    if set(body) - {"with_files"} or not isinstance(body.get("with_files", False), bool):
        raise problems.Problem(422, "invalid_request", "send {with_files: true|false}")
    settings, store = request.app.state.settings, request.app.state.store

    def own(conn):
        _own(conn)

    await _run(request, own)

    def make():
        return backup.snapshot(settings.dsn, store.root, Path(settings.backups), docs=settings.docs,
                               held=settings.state, with_files=body.get("with_files", False))

    try:
        made = await run_in_threadpool(make)
    except backup.BackupError as e:
        raise problems.Problem(409, "backup_failed", str(e)) from None
    objects_ = made.get("objects") or {}
    return JSONResponse({"name": Path(made["path"]).name, "created_at": made["created_at"],
                         "outside_files": objects_.get("outside_files", 0),
                         "carried": len(objects_.get("carried") or []),
                         "missing": len(objects_.get("missing") or [])},
                        headers={"Cache-Control": "no-store"})


ROUTES = [
    Route(API + "/documents/copies", counts_endpoint, methods=["GET"]),
    Route(API + "/documents/copies/preview", preview_endpoint, methods=["GET"]),
    Route(API + "/backups/outside", outside_endpoint, methods=["GET"]),
    Route(API + "/backups/snapshot", snapshot_endpoint, methods=["POST"]),
    Route(API + "/objects/{id}/versions/{n}/copy", keep_endpoint, methods=["POST"]),
    Route(API + "/objects/{id}/versions/{n}/copy", forget_endpoint, methods=["DELETE"]),
    Route(API + "/documents/copies/remove", remove_endpoint, methods=["POST"]),
]
