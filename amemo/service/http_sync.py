"""HTTP синхронизации командного кристалла (план 2026-12-14-amemo-crystal-sync, разделы (a) и (e)).

Сервер команды: GET /sync/state, GET /sync/changes (читатель), GET /sync/objects/{digest} (читатель — файл источника
ревизии командного кристалла), PUT /sync/objects/{digest} и POST /sync/push (участник). Кто вправе — таблица
access.HTTP (session.Guard, до обработчика); человек пакета push — владелец токена, модель — по X-Amemo-Agent, как у
POST /submit. Вне режима команды эти пути отвечают 404 not_team.

Свой amemo: POST /crystals/{id}/sync и POST /crystals/{id}/publish (задачи 11–12) — на сервере команды выключены.
"""
from __future__ import annotations

import json
import re

from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse
from starlette.routing import Route

from .. import api, sync_docs
from . import problems
from .app import API, connection
from .http_v1 import _call, _stream

PUSH_LIMIT = 16 << 20          # байт тела push
PUSH_TOTAL = 600.0             # с на всё тело push
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")


def _problem(e: sync_docs.SyncError) -> problems.Problem:
    return problems.Problem(e.status, e.code, str(e))


def _team(request: Request):
    if not request.app.state.team:
        raise problems.Problem(404, "not_team", "this service is not a team server: synchronisation is served only "
                                                "by a team server (amemo team init)")
    principal = getattr(request.state, "team", None)
    if principal is None:
        raise problems.Problem(401, "auth_required", "sign-in is required")
    return principal


async def _sync_call(request: Request, operation):
    try:
        return await _call(request, operation)
    except sync_docs.SyncError as e:
        raise _problem(e) from None


def _int(request: Request, name: str, default: int) -> int:
    raw = request.query_params.get(name)
    if raw is None:
        return default
    if not raw.isascii() or not raw.isdigit() or len(raw) > 18:
        raise problems.Problem(400, "bad_request", f"{name}: a whole number from 0 is required")
    return int(raw)


async def sync_state(request: Request) -> JSONResponse:
    principal = _team(request)
    return JSONResponse(await _sync_call(request, lambda conn: sync_docs.state(conn, principal.role)))


async def sync_changes(request: Request) -> JSONResponse:
    _team(request)
    after = _int(request, "after", 0)
    limit = _int(request, "limit", sync_docs.LIMIT_DEFAULT)
    mark = request.query_params.get("mark")
    return JSONResponse(await _sync_call(request, lambda conn: sync_docs.changes(conn, after=after, mark=mark,
                                                                                  limit=limit)))


def _file_of(conn, store, digest: str):
    """Версия файла с этим содержимым, на которую ссылается источник ревизии командного кристалла."""
    row = conn.execute(
        "SELECT v.object_id, v.n FROM object_version v JOIN source s ON s.object_id = v.object_id "
        "AND s.object_version = v.n JOIN atom_revision r ON r.id = s.atom_revision_id JOIN atom a ON a.id = r.atom_id "
        "WHERE v.digest = %s AND a.crystal = %s ORDER BY v.object_id, v.n LIMIT 1",
        (digest, sync_docs.team_crystal(conn))).fetchone()
    if row is None:
        raise sync_docs.SyncError("no file of the team crystal has this content", code="not_found", status=404)
    return store.content(row[0], row[1])


async def sync_object(request: Request) -> FileResponse:
    _team(request)
    digest = request.path_params["digest"]
    if not DIGEST.fullmatch(digest):
        raise problems.Problem(400, "bad_request", "digest: sha256:<64 hex> is required")
    store = request.app.state.store
    path = await _sync_call(request, lambda conn: _file_of(conn, store, digest))
    return FileResponse(path, media_type="application/octet-stream")


async def sync_upload(request: Request) -> JSONResponse:
    """Файл участника для push: потоком во временный файл (в памяти — только текущий кусок), с пределом размера;
    затем сверка sha256. Присланное и не взятое push удаляется через сутки (sync_docs.sweep_uploads)."""
    principal = _team(request)
    digest = request.path_params["digest"]
    if not DIGEST.fullmatch(digest):
        raise problems.Problem(400, "bad_request", "digest: sha256:<64 hex> is required")
    state_dir = request.app.state.settings.state
    from starlette.concurrency import run_in_threadpool
    out, tmp = await run_in_threadpool(sync_docs.stage_open, state_dir, digest, principal.person)
    size = 0
    try:
        with out:
            async for chunk in _stream(request, total=PUSH_TOTAL):
                size += len(chunk)
                if size > sync_docs.UPLOAD_MAX:
                    raise problems.Problem(413, "too_large", f"the file is larger than {sync_docs.UPLOAD_MAX} bytes")
                out.write(chunk)
    except BaseException:
        import os
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    try:
        await run_in_threadpool(sync_docs.stage_finish, state_dir, digest, tmp, principal.person)
    except sync_docs.SyncError as e:
        raise _problem(e) from None
    return JSONResponse({"digest": digest, "stored": True})


async def sync_push(request: Request) -> JSONResponse:
    principal = _team(request)
    chunks, size = [], 0
    async for chunk in _stream(request, total=PUSH_TOTAL):
        size += len(chunk)
        if size > PUSH_LIMIT:
            raise problems.Problem(413, "too_large", f"a push body is up to {PUSH_LIMIT} bytes: send fewer units")
        chunks.append(chunk)
    try:
        body = json.loads(b"".join(chunks) or b"null")
    except ValueError:
        raise problems.Problem(400, "bad_request", "the body is not JSON") from None
    state = request.app.state
    from .app import provider
    agent = request.state.agent
    return JSONResponse(await _sync_call(request, lambda conn: sync_docs.push(
        conn, state.store, state.settings.docs, state.settings.state, body, agent=agent, person=principal.person,
        provider=provider(request))))


async def crystal_sync(request: Request) -> JSONResponse:
    from .http_v1 import _body
    body = await _body(request)
    store = request.app.state.store
    return JSONResponse(await _call(request, lambda conn: api.crystal_sync(
        conn, request.path_params["id"], agent=request.state.agent, action=body.get("action"),
        confirm=body.get("confirm", False), move_to=body.get("move_to"), store=store)))


async def crystal_publish(request: Request) -> JSONResponse:
    from .http_v1 import _body
    body = await _body(request)
    return JSONResponse(await _call(request, lambda conn: api.crystal_publish(
        conn, request.path_params["id"], agent=request.state.agent, refs=body.get("refs"),
        with_links=body.get("with_links", False))))


ROUTES = [
    Route(f"{API}/sync/state", sync_state, methods=["GET"]),
    Route(f"{API}/sync/changes", sync_changes, methods=["GET"]),
    Route(f"{API}/sync/objects/{{digest}}", sync_object, methods=["GET"]),
    Route(f"{API}/sync/objects/{{digest}}", sync_upload, methods=["PUT"]),
    Route(f"{API}/sync/push", sync_push, methods=["POST"]),
    Route(f"{API}/crystals/{{id}}/sync", crystal_sync, methods=["POST"]),
    Route(f"{API}/crystals/{{id}}/publish", crystal_publish, methods=["POST"]),
]

__all__ = ["ROUTES", "connection"]
