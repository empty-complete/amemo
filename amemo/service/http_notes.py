"""The marks at a record (amemo/catalyst/marks.py): «Перепроверить» and the questions of Catalyst.

POST /records/{ref}/marks {kind: "again"} → {id}, and the record is compared with its document when it has one
(maintenance_http.compare_too); DELETE /records/{ref}/marks/{id} — «Не нужно»;
POST /marks/{id}/answer {answer, to?, name?} — one answer for every record that asks the same;
POST /records/{ref}/person {person, to?, name?} — Catalyst named the wrong one: another person, a new one, or nobody.
Both answers give {changeset, records}: the ordinary undo of a package takes them back. The person of the own service
only; what stands at a record comes with the record itself."""
from __future__ import annotations

import uuid

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import records
from ..catalyst import marks
from . import problems, session
from .app import API
from .http_v1 import _body, _call
from .maintenance_http import compare_too

WHAT = "the answer to Catalyst"


async def _given(request: Request, needed: str, *more: str) -> dict:
    session.person_only(request, WHAT)
    body = await _body(request)
    if needed not in body or set(body) - {needed, *more} or any(not isinstance(v, str) for v in body.values()):
        raise problems.Problem(400, "bad_request", f"{needed}{''.join(f', {m}?' for m in more)}: texts are expected")
    return body


def _record(conn, ref: str) -> uuid.UUID:
    return records.resolve(conn, ref)[1]


async def again(request: Request) -> JSONResponse:
    if (await _given(request, "kind"))["kind"] != "again":
        raise problems.Problem(400, "bad_request", "kind: again is expected")
    ref = request.path_params["ref"]
    made = await _call(request, lambda conn: marks.again(conn, _record(conn, ref)))
    await compare_too(request.app, ref, request.state.agent)
    return JSONResponse({"id": str(made)}, status_code=201)


async def drop(request: Request) -> Response:
    session.person_only(request, WHAT)
    path = request.path_params
    await _call(request, lambda conn: marks.drop(conn, _record(conn, path["ref"]), path["id"]))
    return Response(status_code=204)


async def answer(request: Request) -> JSONResponse:
    body = await _given(request, "answer", "to", "name")
    return JSONResponse(await _call(request, lambda conn: marks.answer(
        conn, request.path_params["id"], body["answer"], agent=request.state.agent,
        to=_record(conn, body["to"]) if "to" in body else None, name=body.get("name", ""))))


async def person(request: Request) -> JSONResponse:
    body = await _given(request, "person", "to", "name")
    return JSONResponse(await _call(request, lambda conn: marks.correct(
        conn, _record(conn, request.path_params["ref"]), _record(conn, body["person"]), agent=request.state.agent,
        to=_record(conn, body["to"]) if "to" in body else None, name=body.get("name", ""))))


ROUTES = [
    Route(f"{API}/records/{{ref}}/marks", again, methods=["POST"]),
    Route(f"{API}/records/{{ref}}/marks/{{id:uuid}}", drop, methods=["DELETE"]),
    Route(f"{API}/records/{{ref}}/person", person, methods=["POST"]),
    Route(f"{API}/marks/{{id:uuid}}/answer", answer, methods=["POST"]),
]
