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
    await _about_call(request, lambda conn: about.link_close(conn, request.path_params["lid"], actor=principal.person,
                                                            address=_address(request)))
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
    principal = _principal(request)
    body = await _body(request)
    return JSONResponse(await _about_call(request, lambda conn: about.set_owner(
        conn, body.get("uid"), actor=principal.person, address=_address(request))))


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
        out = await _about_call(request, lambda conn: api.crystal_about_forward(
            conn, request.path_params["id"], agent=agent, method=method, path=path, body=body))
        if out is None:
            return Response(status_code=204)
        return JSONResponse(out, status_code=201 if method == "POST" else 200, headers={"Cache-Control": "no-store"})
    handler.__name__ = f"about_{method.lower()}_{tail.split('/')[0]}"
    return handler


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
    Route(f"{C}/neighbours", _forward("POST", "neighbours"), methods=["POST"]),
    Route(f"{C}/neighbours/{{nid}}", _forward("DELETE", "neighbours/{nid}"), methods=["DELETE"]),
    Route(f"{C}/neighbours/{{nid}}/look", look_neighbour, methods=["POST"]),
]
