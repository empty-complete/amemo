"""HTTP of the crystal page (spec «Кристаллы», «Адреса»; net-8).

On a team server: GET /about (R), PUT /about, links, owner, neighbours (an administrator, a person), POST /about/look
and GET /about (the page of the interface behind a link: PUBLIC). In the own amemo: GET /crystals/{id}/about (the kept
page; fresh=1 asks the server), the administrator's changes through the server of the connected crystal, and the page
behind a pasted link through remote.outside() — every one a person's click.
"""
from __future__ import annotations

from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse, Response
from starlette.routing import Route

from .. import about
from . import problems, session
from .app import API
from .http_team import _address, _principal
from .http_v1 import _body, _call


async def _about_call(request: Request, operation):
    try:
        return await _call(request, operation)
    except about.AboutError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None


# --- the team server ---

async def get_about(request: Request) -> JSONResponse:
    principal = _principal(request)
    return JSONResponse(await _about_call(request, lambda conn: about.page(conn, agent=principal.agent_token)))


async def put_about(request: Request) -> JSONResponse:
    principal = _principal(request)
    body = await _body(request)
    return JSONResponse(await _about_call(request, lambda conn: about.put(
        conn, body.get("about"), body.get("topics") or [], actor=principal.person, address=_address(request))))


async def list_links(request: Request) -> JSONResponse:
    _principal(request)
    return JSONResponse(await _about_call(request, about.links), headers={"Cache-Control": "no-store"})


async def create_link(request: Request) -> JSONResponse:
    principal = _principal(request)
    body = await _body(request)
    out = await _about_call(request, lambda conn: about.link_create(conn, body.get("label"), actor=principal.person,
                                                                   address=_address(request)))
    return JSONResponse(out, status_code=201, headers={"Cache-Control": "no-store"})


async def close_link(request: Request) -> Response:
    principal = _principal(request)
    keep = request.query_params.get("keep") == "1"        # «Оставить»: the waiting requests by it stay (net-14)
    await _about_call(request, lambda conn: about.link_close(conn, request.path_params["lid"], actor=principal.person,
                                                            address=_address(request), keep=keep))
    return Response(status_code=204)


async def look(request: Request) -> JSONResponse:
    """The page behind a link, or 404: the same answer for no link, a wrong one and a closed one. In the own amemo the
    same path reads the page behind a pasted link https://<address>/about#<code> through remote.outside()."""
    if not request.app.state.team:
        return await look_outside(request)
    body = await _body(request)
    out = await _about_call(request, lambda conn: about.look(conn, body.get("link")))
    if out is None:
        raise problems.Problem(404, "not_found", "no such page")
    return JSONResponse(out, headers={"Cache-Control": "no-store"})


def about_page(request: Request) -> Response:
    """https://<address>/about#<code> leads to the page of the interface; the browser keeps the fragment."""
    return RedirectResponse("/ui/about", status_code=307)


async def list_neighbours(request: Request) -> JSONResponse:
    principal = _principal(request)
    if principal.agent_token:
        raise problems.Problem(403, "person_required", "an agent token reads the page only")
    return JSONResponse(await _about_call(request, about.neighbours))


async def add_neighbour(request: Request) -> JSONResponse:
    principal = _principal(request)
    body = await _body(request)
    out = await _about_call(request, lambda conn: about.neighbour_add(conn, body, actor=principal.person,
                                                                     address=_address(request)))
    return JSONResponse(out, status_code=201)


async def remove_neighbour(request: Request) -> Response:
    principal = _principal(request)
    await _about_call(request, lambda conn: about.neighbour_remove(conn, request.path_params["nid"],
                                                                   actor=principal.person, address=_address(request)))
    return Response(status_code=204)


async def put_owner(request: Request) -> JSONResponse:
    """PUT /about/owner {uid, handover?}: the signature of the former owner goes with the change (a20)."""
    principal = _principal(request)
    body = await _body(request)
    return JSONResponse(await _about_call(request, lambda conn: about.set_owner(
        conn, body.get("uid"), actor=principal.person, address=_address(request), handover=body.get("handover"))))


async def put_moved(request: Request) -> JSONResponse:
    """PUT /about/moved: the owner's statement of a new address (net-17); an administrator in person brings it."""
    principal = _principal(request)
    if principal.agent_token:
        raise problems.Problem(403, "person_required", "a statement of a new address comes from a person")
    body = await _body(request)
    return JSONResponse(await _about_call(request, lambda conn: about.moved_put(
        conn, body, actor=principal.person, address=_address(request))))


async def get_moved(request: Request) -> JSONResponse:
    """GET /about/moved (PUBLIC): the statement, or 404 until the owner made one."""
    out = await _about_call(request, about.moved_open)
    if out is None:
        raise problems.Problem(404, "not_found", "no statement of a new address")
    return JSONResponse(out, headers={"Cache-Control": "no-store"})


# --- the own amemo ---

PERSON = "the page of a crystal"


async def crystal_about(request: Request) -> JSONResponse:
    """The kept page; ?fresh=1 asks the server of the connected crystal (a click) and keeps the answer."""
    from .. import api
    cid = request.path_params["id"]
    fresh = request.query_params.get("fresh") == "1"
    session.person_only(request, PERSON)           # a kept page is not read by an agent either
    agent = request.state.agent

    def run(conn):
        if fresh:
            return api.crystal_about_fresh(conn, cid, agent=agent)
        return about.kept(conn, cid)
    return JSONResponse(await _about_call(request, run), headers={"Cache-Control": "no-store"})


def _forward(method: str, tail: str):
    """An administrator's change of the page of a connected crystal: the same path of its server."""
    async def handler(request: Request) -> Response:
        from .. import api
        session.person_only(request, PERSON)
        body = await _body(request) if method in ("POST", "PUT") else None
        path = tail.format(**request.path_params)
        agent = request.state.agent
        keep = method == "DELETE" and request.query_params.get("keep") == "1"
        out = await _about_call(request, lambda conn: api.crystal_about_forward(
            conn, request.path_params["id"], agent=agent, method=method, path=path, body=body, keep=keep))
        if out is None:
            return Response(status_code=204)
        return JSONResponse(out, status_code=201 if method == "POST" else 200, headers={"Cache-Control": "no-store"})
    handler.__name__ = f"about_{method.lower()}_{tail.split('/')[0]}"
    return handler


async def crystal_moved(request: Request) -> JSONResponse:
    """POST /crystals/{id}/moved {url} or {statement}: the statement at a pasted address, or the pasted statement
    itself, checked by the remembered owner id."""
    session.person_only(request, PERSON)
    body = await _body(request)
    cid = request.path_params["id"]
    from .. import remote

    def run(conn):
        try:
            return {"moved": about.moved_look(conn, cid, body.get("url"), body.get("statement"))}
        except remote.RemoteError as e:
            raise about.AboutError(str(e), code=e.code or "unreachable", status=e.status or 502) from None
    return JSONResponse(await _about_call(request, run), headers={"Cache-Control": "no-store"})


async def _signed(request: Request, purpose: str, operation) -> JSONResponse:
    """operation(conn, body, secret, agent) with the private key of this amemo, opened as for /identity/… (a window
    of one action, which is spent when the operation is done)."""
    from .. import keyfile
    from . import http_identity
    http_identity._person(request, PERSON)
    body = await _body(request)
    windows = http_identity._windows(request)
    http_identity._window(request, body, purpose)
    agent = request.state.agent
    state = request.app.state.settings.state

    def run(conn):
        try:
            secret = http_identity._secret(state, body.get("opener"), required=True)
        except keyfile.KeyfileError as e:
            raise http_identity._problem(e) from None
        return operation(conn, body, secret, agent)
    out = await _about_call(request, run)
    windows.spend(body["window"])
    return JSONResponse(out, headers={"Cache-Control": "no-store"})


async def crystal_moved_sign(request: Request) -> JSONResponse:
    """POST /crystals/{id}/about/moved {url, window, opener?}: «Подписать». The statement goes to the server when it
    answers and is shown for «Скопировать»."""
    from .. import api
    cid = request.path_params["id"]

    def sign(conn, body, secret, agent):
        env = about.moved_sign(conn, cid, body.get("url"), secret)
        put = True
        try:
            api.crystal_about_forward(conn, cid, agent=agent, method="PUT", path="about/moved", body=env)
        except Exception:                          # noqa: BLE001 — the server does not answer: the statement is copied
            put = False
        return {"statement": about.statement_text(conn, cid, env), "put": put}
    return await _signed(request, "moved", sign)


async def crystal_owner_to(request: Request) -> JSONResponse:
    """GET /crystals/{id}/about/owner?uid=…: the id «Назначить владельцем» signs for, or null — the change goes
    without a signature: the key of this computer is not the owner's or does not open, or this page may not use it (a
    plain browser without the code: http_identity.signs), where the POST would only be refused."""
    from .. import api, keyfile
    from . import http_identity
    session.person_only(request, PERSON)
    cid, uid = request.path_params["id"], request.query_params.get("uid")
    agent, state = request.state.agent, request.app.state.settings.state

    def run(conn):
        if keyfile.peek(state)["state"] not in ("open", "locked") or not http_identity.signs(request, PERSON):
            return {"to": None}
        return api.crystal_owner_to(conn, cid, uid, agent=agent)
    return JSONResponse(await _about_call(request, run), headers={"Cache-Control": "no-store"})


async def crystal_owner_sign(request: Request) -> JSONResponse:
    """POST /crystals/{id}/about/owner {uid, to, window, opener?}: the change of the owner with its signature. to —
    the id the window showed."""
    from .. import api
    cid = request.path_params["id"]
    return await _signed(request, "owner", lambda conn, body, secret, agent: api.crystal_owner_sign(
        conn, cid, body.get("uid"), agent=agent, to=body.get("to"), secret=secret))


async def look_outside(request: Request) -> JSONResponse:
    """The page behind a pasted crystal link: https://<address>/about#<code>, through remote.outside()."""
    from .. import api
    session.person_only(request, PERSON)
    body = await _body(request)
    return JSONResponse(await _about_call(request, lambda conn: api.about_look(body.get("link"))))


async def look_neighbour(request: Request) -> JSONResponse:
    """The page of a neighbour as a person with its link sees it; nothing is kept."""
    from .. import api
    session.person_only(request, PERSON)
    cid, nid = request.path_params["id"], request.path_params["nid"]
    agent = request.state.agent
    return JSONResponse(await _about_call(request, lambda conn: api.about_neighbour_look(conn, cid, nid, agent=agent)))


C = f"{API}/crystals/{{id}}"
ROUTES = [
    Route(f"{API}/about", get_about, methods=["GET"]),
    Route(f"{API}/about", put_about, methods=["PUT"]),
    Route(f"{API}/about/links", list_links, methods=["GET"]),
    Route(f"{API}/about/links", create_link, methods=["POST"]),
    Route(f"{API}/about/links/{{lid}}", close_link, methods=["DELETE"]),
    Route(f"{API}/about/look", look, methods=["POST"]),
    Route(f"{API}/about/owner", put_owner, methods=["PUT"]),
    Route(f"{API}/about/moved", put_moved, methods=["PUT"]),
    Route(f"{API}/about/moved", get_moved, methods=["GET"]),
    Route(f"{API}/neighbours", list_neighbours, methods=["GET"]),
    Route(f"{API}/neighbours", add_neighbour, methods=["POST"]),
    Route(f"{API}/neighbours/{{nid}}", remove_neighbour, methods=["DELETE"]),
    Route("/about", about_page, methods=["GET"]),
    Route(f"{C}/about", crystal_about, methods=["GET"]),
    Route(f"{C}/about", _forward("PUT", "about"), methods=["PUT"]),
    Route(f"{C}/about/links", _forward("GET", "about/links"), methods=["GET"]),
    Route(f"{C}/about/links", _forward("POST", "about/links"), methods=["POST"]),
    Route(f"{C}/about/links/{{lid}}", _forward("DELETE", "about/links/{lid}"), methods=["DELETE"]),
    Route(f"{C}/about/owner", _forward("PUT", "about/owner"), methods=["PUT"]),
    Route(f"{C}/about/owner", crystal_owner_to, methods=["GET"]),
    Route(f"{C}/about/owner", crystal_owner_sign, methods=["POST"]),
    Route(f"{C}/about/moved", crystal_moved_sign, methods=["POST"]),
    Route(f"{C}/moved", crystal_moved, methods=["POST"]),
    Route(f"{C}/neighbours", _forward("POST", "neighbours"), methods=["POST"]),
    Route(f"{C}/neighbours/{{nid}}", _forward("DELETE", "neighbours/{nid}"), methods=["DELETE"]),
    Route(f"{C}/neighbours/{{nid}}/look", look_neighbour, methods=["POST"]),
]
