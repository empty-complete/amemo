"""HTTP of «кратко» in the own amemo (spec «Кристаллы», «Адреса»; net-9).

GET /crystals/{id}/far/records (the list of a topic), GET …/far/records/{wire} (a record, its page kept; kept=1 —
only the kept page), GET …/far/recent, GET …/far/objects/{digest} (a file, not kept), POST …/far/records/{wire}/own
(«Своя версия»), GET /search/far (the crystals a search would ask) and POST /search/far («Искать в чужих кристаллах»).
Every one is a person's click: an agent is refused, and nothing is asked in the background.
"""
from __future__ import annotations

import anyio
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Route

from .. import far
from . import problems, session
from .app import API
from .http_v1 import FILE_HEADERS, _body, _call

PERSON = "reading a crystal kept in brief"
NO_STORE = {"Cache-Control": "no-store"}


async def _far_call(request: Request, operation, after=None):
    """operation(conn), then after(what it gave) without a connection to the base: a large file comes for minutes."""
    session.person_only(request, PERSON)
    try:
        out = await _call(request, operation)
        return await run_in_threadpool(after, *out) if after else out
    except far.FarError as e:
        raise problems.Problem(e.status, e.code, str(e), **e.extra) from None


async def list_records(request: Request) -> JSONResponse:
    q, agent = request.query_params, request.state.agent
    return JSONResponse(await _far_call(request, lambda conn: far.records(
        conn, request.path_params["id"], agent=agent, tag=q.get("tag"), folder=q.get("folder"),
        cursor=q.get("cursor"))), headers=NO_STORE)


async def get_record(request: Request) -> JSONResponse:
    agent = request.state.agent
    kept = request.query_params.get("kept") == "1"
    return JSONResponse(await _far_call(request, lambda conn: far.record(
        conn, request.path_params["id"], request.path_params["wire"], agent=agent, kept_only=kept)), headers=NO_STORE)


async def recent(request: Request) -> JSONResponse:
    return JSONResponse(await _far_call(request, lambda conn: far.recent(conn, request.path_params["id"])),
                        headers=NO_STORE)


async def get_object(request: Request) -> Response:
    path = await _far_call(request, lambda conn: far.object_way(
        conn, request.path_params["id"], request.path_params["digest"]), far.object_file)

    async def body():
        try:
            async with await anyio.open_file(path, "rb") as f:
                while chunk := await f.read(1 << 20):
                    yield chunk
        finally:
            path.unlink(missing_ok=True)
    # always to download: a file of a foreign server never runs as a page of this service
    return StreamingResponse(body(), media_type="application/octet-stream", headers={
        **FILE_HEADERS, **NO_STORE, "Content-Disposition": "attachment", "Content-Length": str(path.stat().st_size)})


async def own(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    body = await _body(request)
    agent, objects = request.state.agent, request.app.state.store
    out = await _far_call(request, lambda conn: far.own(
        conn, request.path_params["id"], request.path_params["wire"], agent=agent, target=body.get("crystal"),
        sure=body.get("sure", False), objects=objects))
    return JSONResponse(out, status_code=201 if out.get("created") else 200)


async def search_names(request: Request) -> JSONResponse:
    return JSONResponse(await _far_call(request, lambda conn: {"crystals": far.names(conn)}), headers=NO_STORE)


async def search(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    body = await _body(request)
    agent = request.state.agent
    return JSONResponse(await _far_call(request, lambda conn: far.search(
        conn, body.get("q"), agent=agent, crystals=body.get("crystals"))), headers=NO_STORE)


C = f"{API}/crystals/{{id}}/far"
ROUTES = [
    Route(f"{C}/records", list_records, methods=["GET"]),
    Route(f"{C}/records/{{wire}}", get_record, methods=["GET"]),
    Route(f"{C}/records/{{wire}}/own", own, methods=["POST"]),
    Route(f"{C}/recent", recent, methods=["GET"]),
    Route(f"{C}/objects/{{digest}}", get_object, methods=["GET"]),
    Route(f"{API}/search/far", search_names, methods=["GET"]),
    Route(f"{API}/search/far", search, methods=["POST"]),
]
