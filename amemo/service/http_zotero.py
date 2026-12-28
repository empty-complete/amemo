"""HTTP of Zotero, optional (literature design 4.8 and 9; plan part lit-34a).

GET /zotero — what the settings section remembers; with check=1 and the switch on also one line about Zotero (9.1);
PUT /zotero — the switch and the choice; GET /zotero/collections — the collections and the groups to pick from; POST
/zotero/pick — the picked collections or the whole library, the ticked groups; POST /zotero/read — «Прочитать»: checks
at once, then reads in the background as the work «zotero» (doc_job), answered 202 with the work; POST
/zotero/read-file — «Открыть» on a card whose file amemo has not read yet: its attachments only, at once.

Zotero is off by default and every request to it comes from a press or from the open section with the switch on:
nothing at start, nothing on a schedule. The calls go from the service only, never from the page (Zotero drops a
request with Origin), and the section holds no connection of the database while it waits for Zotero (_ask). A
person's actions of their own amemo (session.person_only); on a team server these routes are off (access.OWN).
"""
from __future__ import annotations

import threading

from starlette.concurrency import run_in_threadpool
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
    "zotero_busy": (409, "zotero_busy"), "zotero_sending": (409, "zotero_sending"),
    "closed": (409, "zotero_closed"), "silent": (409, "zotero_silent"), "forbidden": (409, "zotero_forbidden"),
    "version": (409, "zotero_version"), "other_zotero": (409, "zotero_other"),
    "zotero_other": (409, "zotero_other"), "zotero_wait": (429, "zotero_wait"), "zotero_update": (409, "zotero_update"),
    "zotero_forbidden": (409, "zotero_forbidden"),
}
BASE = None          # the address of Zotero: the constant of the client; a test puts the fake's address here


def _base() -> dict:
    return {} if BASE is None else {"base": BASE}


def _guard(operation):
    """Refusals of the Zotero modules as problems of the service."""
    def run(conn):
        from ..zotero.client import ZoteroError
        from ..zotero.files import FileRefused
        from ..zotero.read import ReadError
        try:
            return operation(conn)
        except FileRefused as e:
            # a network path, another machine or a strange address: the person has no path to correct here
            code = "file_not_here" if e.code in ("path_remote", "path_invalid") else e.code
            raise problems.Problem(409, code, str(e)) from None
        except ReadError as e:
            if e.code == "bad_request":
                raise problems.Problem(400, "bad_request", str(e)) from None
            status, code = REFUSALS[e.code]
            raise problems.Problem(status, code, str(e)) from None
        except ZoteroError as e:
            status, code = REFUSALS.get(e.kind, (409, "zotero_silent"))
            raise problems.Problem(status, code, str(e)) from None
    return run


async def _ask(operation):
    """operation(base=…) asks Zotero in the thread pool without a connection of the database: Zotero may be silent for
    seconds, and the pool is small — a few such waits would stop every page of amemo, the switch itself too."""
    return await run_in_threadpool(_guard(lambda _conn: operation(**_base())), None)


async def get_zotero(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from ..zotero import read

    out = await _call(request, read.settings)
    # the line of 9.1 only when the page asks (the section is open) and the switch is on: switched off, amemo sends
    # Zotero nothing
    asked = out["enabled"] and request.query_params.get("check") == "1"
    out["zotero"] = await _ask(read.connect) if asked else None
    return JSONResponse(out)


async def put_zotero(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from ..zotero import read
    body = await _body(request)
    return JSONResponse(await _call(request, _guard(lambda conn: read.set_settings(conn, body))))


async def pick(request: Request) -> JSONResponse:
    """{picked: [keys]} or {whole: true}: one replaces the other; {groups: [group:<id>]}: all the ticked groups. What
    is not sent stays as it was."""
    session.person_only(request, PERSON)
    from ..zotero import read
    body = await _body(request)
    choice = {k: body[k] for k in ("whole", "picked", "groups") if body.get(k) is not None}
    if choice.get("whole") is True:
        choice["picked"] = []
    elif "picked" in choice:
        choice["whole"] = False
    return JSONResponse(await _call(request, _guard(lambda conn: read.set_settings(conn, choice))))


async def get_collections(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from ..zotero import read
    await _call(request, _guard(read.require_on))
    return JSONResponse(await _ask(lambda **at: {"collections": read.collections(**at), "groups": read.groups(**at)}))


async def read_now(request: Request) -> JSONResponse:
    session.person_only(request, PERSON)
    from ..zotero import read
    state = request.app.state
    agent, store, docs, pool = request.state.agent, state.store, state.settings.docs, state.pool
    base = _base()
    include_files = request.query_params.get("files") == "1"
    await _call(request, _guard(read.ready))
    await _ask(read.reach)
    job = await _call(request, _guard(lambda conn: read.start(conn, agent=agent)))

    def work():
        try:
            with pool.connection() as conn:
                read.read(conn, store, docs, agent=agent, job=job, include_files=include_files, **base)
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


async def read_file(request: Request) -> JSONResponse:
    """«Открыть» on a card from Zotero whose file amemo has not read yet (9.3): {card} — its attachments now, by the
    step of «Прочитать файлы»; the answer is the first file read: {object, version}."""
    session.person_only(request, PERSON)
    import uuid

    from ..zotero import files
    from .http_add import _forbidden
    body, state, agent = await _body(request), request.app.state, request.state.agent
    try:
        card = uuid.UUID(str(body.get("card")))
    except ValueError:
        raise problems.Problem(400, "bad_request", "card: the id of a document card") from None

    def call(conn):
        version = files.read_card(conn, state.store, card, agent=agent, base=BASE, forbidden=_forbidden(state.settings))
        if version is None:
            raise problems.Problem(404, "not_found", "this card has no unread file in Zotero")
        return {"object": str(version.object_id), "version": version.n}
    return JSONResponse(await _call(request, _guard(call)))


def _send_body(body) -> dict:
    from ..zotero.read import ReadError
    if not isinstance(body, dict):
        raise ReadError("bad_request", "a JSON object is required", 400)
    records = body.get("records")
    if records is not None and not (isinstance(records, list) and all(isinstance(r, str) for r in records)):
        raise ReadError("bad_request", "records: a list of record ids", 400)
    if body.get("library", "user") != "user":
        raise ReadError("bad_request", "library: user; sending to a group is not in this release", 400)
    out: dict = {"library": "user"}
    if records is not None:
        import uuid as _uuid
        try:
            out["records"] = [_uuid.UUID(r.removeprefix("atm:")) for r in records]
        except ValueError:
            raise ReadError("bad_request", "records: a list of record ids", 400) from None
    return out


async def send_preview(request: Request) -> JSONResponse:
    """«Отправить» (lit-37): «Отправить 28» and «Уже есть: 12» before anything is written."""
    session.person_only(request, PERSON)
    from ..zotero import send
    body, store = await _body(request), request.app.state.store
    return JSONResponse(await _call(request, _guard(lambda conn: send.preview(conn, store, **_send_body(body),
                                                                              base=BASE))))


async def send_now(request: Request) -> JSONResponse:
    """«Отправить 28»: only by this press; Zotero shows its own window of permission; the key lives in memory only."""
    session.person_only(request, PERSON)
    from ..zotero import send
    body, store = await _body(request), request.app.state.store
    mode = body.get("files", "stored") if isinstance(body, dict) else "stored"
    return JSONResponse(await _call(request, _guard(lambda conn: send.send(conn, store, **_send_body(body),
                                                                           files=mode, base=BASE))))


async def send_files(request: Request) -> JSONResponse:
    """«Передать файлы», «Ссылками», «Без файлов» for the files that did not go."""
    session.person_only(request, PERSON)
    from ..zotero import send
    body, store = await _body(request), request.app.state.store
    mode = body.get("files", "stored") if isinstance(body, dict) else "stored"
    parsed = _send_body(body) if isinstance(body, dict) else {"library": "user"}
    library, records = parsed["library"], parsed.get("records")     # records: the cards of the window only
    return JSONResponse(await _call(request, _guard(lambda conn: send.files(conn, store, mode=mode, library=library,
                                                                            base=BASE, records=records))))


ROUTES = [
    Route(f"{API}/zotero", get_zotero, methods=["GET"]),
    Route(f"{API}/zotero", put_zotero, methods=["PUT"]),
    Route(f"{API}/zotero/collections", get_collections, methods=["GET"]),
    Route(f"{API}/zotero/pick", pick, methods=["POST"]),
    Route(f"{API}/zotero/read", read_now, methods=["POST"]),
    Route(f"{API}/zotero/read-files", read_files, methods=["POST"]),
    Route(f"{API}/zotero/read-file", read_file, methods=["POST"]),
    Route(f"{API}/zotero/send/preview", send_preview, methods=["POST"]),
    Route(f"{API}/zotero/send", send_now, methods=["POST"]),
    Route(f"{API}/zotero/send/files", send_files, methods=["POST"]),
]
