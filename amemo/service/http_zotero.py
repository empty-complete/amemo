"""HTTP of Zotero, optional (literature design 4.8 and 9; plan part lit-34a).

GET /zotero — what the settings section remembers; with check=1 and the switch on also one line about Zotero (9.1);
PUT /zotero — the switch and the choice; GET /zotero/collections — the collections to pick from; POST /zotero/pick —
the picked collections or the whole library; POST /zotero/read — «Прочитать»: checks at once, then reads in the
background as the work «zotero» (doc_job), answered 202 with the work.

Zotero is off by default and every request to it comes from a press or from the open section with the switch on:
nothing at start, nothing on a schedule. The calls go from the service only, never from the page (Zotero drops a
request with Origin). A person's actions of their own amemo (session.person_only); on a team server these routes are
off (access.OWN).
"""
from __future__ import annotations

import threading

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from . import problems, session
from .app import API
from .http_v1 import _body, _call

PERSON = "Zotero"

# refusals: a code of read.ReadError or a kind of client.ZoteroError → (status, code of the answer)
REFUSALS = {
    "zotero_off": (409, "zotero_off"), "zotero_nothing_picked": (409, "zotero_nothing_picked"),
    "zotero_busy": (409, "zotero_busy"),
    "closed": (409, "zotero_closed"), "silent": (409, "zotero_silent"), "forbidden": (409, "zotero_forbidden"),
    "version": (409, "zotero_version"), "other_zotero": (409, "zotero_other"),
}
BASE = None          # the address of Zotero: the constant of the client; a test puts the fake's address here


def _base() -> dict:
    return {} if BASE is None else {"base": BASE}


def _guard(operation):
    """Refusals of the Zotero modules as problems of the service."""
    def run(conn):
        from ..zotero.client import ZoteroError
        from ..zotero.read import ReadError
        try:
            return operation(conn)
        except ReadError as e:
            if e.code == "bad_request":
                raise problems.Problem(400, "bad_request", str(e)) from None
            status, code = REFUSALS[e.code]
            raise problems.Problem(status, code, str(e)) from None
        except ZoteroError as e:
            status, code = REFUSALS.get(e.kind, (409, "zotero_silent"))
            raise problems.Problem(status, code, str(e)) from None
    return run


async def get_zotero(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from ..zotero import read

    check = request.query_params.get("check") == "1"

    def operation(conn):
        out = read.settings(conn)
        # the line of 9.1 only when the page asks (the section is open) and the switch is on: switched off, amemo
        # sends Zotero nothing
        out["zotero"] = read.connect(**_base()) if out["enabled"] and check else None
        return out
    return JSONResponse(await _call(request, _guard(operation)))


async def put_zotero(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from ..zotero import read
    body = await _body(request)
    return JSONResponse(await _call(request, _guard(lambda conn: read.set_settings(conn, body))))


async def pick(request: Request) -> JSONResponse:
    """{picked: [keys]} or {whole: true}: one replaces the other."""
    session.person_only(request, PERSON)
    from ..zotero import read
    body = await _body(request)
    whole = body.get("whole") is True
    picked = body.get("picked", [])
    return JSONResponse(await _call(request, _guard(lambda conn: read.set_settings(
        conn, {"whole": whole, "picked": [] if whole else picked}))))


async def get_collections(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from ..zotero import read
    return JSONResponse({"collections": await _call(request, _guard(lambda conn: read.collections(conn, **_base())))})


async def read_now(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from ..zotero import read
    state = request.app.state
    agent, store, docs, pool = request.state.agent, state.store, state.settings.docs, state.pool
    base = _base()
    job = await _call(request, _guard(lambda conn: read.start(conn, agent=agent, **base)))

    def work():
        try:
            with pool.connection() as conn:
                read.read(conn, store, docs, agent=agent, job=job, **base)
        except Exception:       # the work row says failed and why; nobody waits for this thread
            pass
    threading.Thread(target=work, name="amemo-zotero-read", daemon=True).start()
    return JSONResponse(await _call(request, lambda conn: read.settings(conn)), status_code=202)


async def read_files(request: Request) -> JSONResponse:
    """«Прочитать файлы» (lit-35): the work zotero_files, one attachment a step, with «Стоп» and «Продолжить» on the
    page «Документы» (/documents/jobs); the text of a file stays in Zotero."""
    session.person_only(request, PERSON)
    from .. import doc_jobs
    from ..zotero import files
    agent = request.state.agent

    def call(conn):
        try:
            return files.start(conn, agent=agent, base=BASE)
        except doc_jobs.JobError as e:
            raise problems.Problem(e.status, e.code, str(e)) from None
    return JSONResponse(await _call(request, _guard(call)), status_code=202)


ROUTES = [
    Route(f"{API}/zotero", get_zotero, methods=["GET"]),
    Route(f"{API}/zotero", put_zotero, methods=["PUT"]),
    Route(f"{API}/zotero/collections", get_collections, methods=["GET"]),
    Route(f"{API}/zotero/pick", pick, methods=["POST"]),
    Route(f"{API}/zotero/read", read_now, methods=["POST"]),
    Route(f"{API}/zotero/read-files", read_files, methods=["POST"]),
]
