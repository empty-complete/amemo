"""HTTP v1 paths for the owner's kind override and the enrichment review/history (amemo/enrichment.py, migration
0019; spec 2026-12-04-amemo-personal-memory-design, «Периодическая таблица», «Расщепление», «Молекула»).

A thin layer like http_derived, whose owner and visibility rules it reuses: writes need the signed-in owner of the
vault with a writable login and never a one-run maintenance credential (the agent comes from the session only, so a
model calling itself person:… gets 403). A private record is 404 to anyone but the owner. Proposals carry the
pinned texts of records, so their list and the withdraw action are the owner's only.

Machine batches are never applied here: agents propose and review through the run-credential MCP tools and the
runner applies verified batches when it seals both runs (enrichment.STORE). The one exception is a proposed title
(op clarify with field label): no reviewer run judges it, the owner accepts one variant or declines it here."""
from __future__ import annotations

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import enrichment
from . import problems
from .app import API
from .http_derived import _describe, _owner, _visible_root, _writer
from .http_v1 import _body, _call


def _problem(e: enrichment.EnrichError) -> problems.Problem:
    return problems.Problem(e.status, e.code, str(e), **e.detail)


async def _arun(request: Request, operation):
    try:
        return await _call(request, operation)
    except enrichment.EnrichError as e:
        raise _problem(e) from None


def _owner_only(request: Request) -> str:
    me = _owner(request)
    if me is None:
        raise problems.Problem(403, "forbidden", "only the owner of this crystal reads and withdraws enrichment "
                                                 "proposals")
    return me


def _card(conn, ref: str, owner: bool, extra: dict | None = None) -> dict:
    state = enrichment.kind_state(conn, ref)
    if not owner:
        state["proposals"] = []
    return {**state, **(extra or {}), "can_change": owner}


async def get_kind(request: Request) -> JSONResponse:
    ref = request.path_params["ref"]
    owner = _owner(request) is not None

    def run(conn):
        _visible_root(conn, ref, owner)
        return _card(conn, ref, owner)
    return JSONResponse(await _arun(request, run))


async def put_kind(request: Request) -> JSONResponse:
    ref = request.path_params["ref"]
    body = await _body(request)
    agent = _writer(request)

    def run(conn):
        _visible_root(conn, ref, True)
        done = enrichment.kind_set(conn, ref, body.get("kind"), agent=agent, revision=body.get("revision"),
                                   reason=body.get("reason"))
        return _card(conn, ref, True, {"changeset_id": done["changeset_id"]})
    return JSONResponse(await _arun(request, run))


def _pin_change(action: str):
    async def handler(request: Request) -> JSONResponse:
        ref = request.path_params["ref"]
        body = await _body(request)
        agent = _writer(request)
        operation = enrichment.kind_pin if action == "pin" else enrichment.kind_unpin

        def run(conn):
            _visible_root(conn, ref, True)
            done = operation(conn, ref, agent=agent, reason=body.get("reason"))
            return _card(conn, ref, True, {"replayed": done["replayed"]})
        return JSONResponse(await _arun(request, run))
    handler.__name__ = f"{action}_kind"
    return handler


def _labelled(conn, items: list[dict]) -> list[dict]:
    refs = [i["atom"] for p in items for i in p["inputs"] if "atom" in i]
    labels = _describe(conn, refs, True)
    return [{**p, "labels": {i["atom"]: labels[i["atom"]] for i in p["inputs"] if "atom" in i}} for p in items]


def _int(value):
    try:
        return int(value) if value is not None else None
    except ValueError:
        raise problems.Problem(400, "bad_limit", f"limit {value!r}: an integer is required") from None


async def list_proposals(request: Request) -> JSONResponse:
    _owner_only(request)
    q = request.query_params

    def run(conn):
        items = enrichment.proposals(conn, atom=q.get("atom"), state=q.get("state"), op=q.get("op"),
                                     limit=_int(q.get("limit")))
        return {"items": _labelled(conn, items)}
    return JSONResponse(await _arun(request, run))


async def withdraw_proposal(request: Request) -> JSONResponse:
    pid = request.path_params["id"]
    body = await _body(request)
    agent = _writer(request)

    def run(conn):
        done = enrichment.withdraw(conn, pid, agent=agent, reason=body.get("reason"))
        return _labelled(conn, [done])[0]
    return JSONResponse(await _arun(request, run))


async def accept_title(request: Request) -> JSONResponse:
    """The owner accepts one variant of a title the keeper proposed (enrichment.title_accept)."""
    pid = request.path_params["id"]
    body = await _body(request)
    agent = _writer(request)

    def run(conn):
        done = enrichment.title_accept(conn, pid, agent=agent, choice=body.get("choice"), reason=body.get("reason"),
                                       title=body.get("title"))
        return _labelled(conn, [done])[0]
    return JSONResponse(await _arun(request, run))


async def reject_title(request: Request) -> JSONResponse:
    """The owner declines a proposed title (enrichment.title_reject)."""
    pid = request.path_params["id"]
    body = await _body(request)
    agent = _writer(request)
    return JSONResponse(await _arun(request, lambda conn: _labelled(
        conn, [enrichment.title_reject(conn, pid, agent=agent, reason=body.get("reason"))])[0]))


async def rollback_definition(request: Request) -> JSONResponse:
    pid = request.path_params["id"]
    body = await _body(request)
    agent = _writer(request)
    return JSONResponse(await _arun(request, lambda conn: _labelled(
        conn, [enrichment.define_rollback(conn, pid, agent=agent, reason=body.get("reason"))])[0]))


ROUTES = [
    Route(f"{API}/records/{{ref}}/kind", get_kind, methods=["GET"]),
    Route(f"{API}/records/{{ref}}/kind", put_kind, methods=["PUT"]),
    Route(f"{API}/records/{{ref}}/kind/pin", _pin_change("pin"), methods=["POST"]),
    Route(f"{API}/records/{{ref}}/kind/unpin", _pin_change("unpin"), methods=["POST"]),
    Route(f"{API}/enrichment/proposals", list_proposals, methods=["GET"]),
    Route(f"{API}/enrichment/proposals/{{id}}/withdraw", withdraw_proposal, methods=["POST"]),
    Route(f"{API}/enrichment/proposals/{{id}}/rollback", rollback_definition, methods=["POST"]),
    Route(f"{API}/enrichment/proposals/{{id}}/accept", accept_title, methods=["POST"]),
    Route(f"{API}/enrichment/proposals/{{id}}/reject", reject_title, methods=["POST"]),
]
