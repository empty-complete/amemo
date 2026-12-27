"""Owner-only document actions by id. No request here accepts a local path: a path makes amemo read a file, so only
«Добавить» takes one (amemo/service/http_add.py, spec 2026-12-24-amemo-literature-design, section 6.2): from the
desktop app as a single-use ticket of its dialog, from a browser without the app only from the signed-in person.
«Show in folder» finds the file itself, at its recorded place or in the documents folder, and hands its path to the
desktop app under a ticket."""

import os
import shutil
import time
from pathlib import PurePosixPath

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api, document_list, documents, moved, objects, team, visibility
from ..catalyst.dispatch import Refused
from ..ids import uuid7
from ..ocfl_store import StoreError
from . import problems, session
from .app import API
from .http_chat import _owner
from .http_v1 import _body, _call


def open_copy(conn, state, store, oid, version, item):
    if item["kind"] != "file" or type(version) is not int or version < 1:
        raise Refused("invalid_version")
    if version != item["version"]:
        api._check_object_version(conn, oid, version)
    if version > item["version"]:
        raise Refused("version_conflict", 409)
    path = api._copy(conn, store, oid, version, online=True)        # a press: a cloud drive may download the file
    # a held file lies without an extension (held/sha256-…): the extension of the name of the object then
    ext = path.suffix.lower() or PurePosixPath(item.get("name") or "").suffix.lower()
    with path.open("rb") as file:
        header = file.read(16)
    signatures = {".pdf": b"%PDF-", ".png": b"\x89PNG\r\n\x1a\n", ".jpg": b"\xff\xd8\xff", ".jpeg": b"\xff\xd8\xff"}
    if ext not in (".txt", ".md") and (ext not in signatures or not header.startswith(signatures[ext])):
        raise Refused("use_save_copy", 422)
    root = _ticket_root(state, "document-open")
    token = str(uuid7())
    with (root / (token + ".part")).open("xb") as dest, path.open("rb") as src:
        shutil.copyfileobj(src, dest)
    os.replace(root / (token + ".part"), root / (token + ext + ".ready"))
    return {"ticket": token, "extension": ext}


def _ticket_root(state, name):
    root = state / name
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    for old in root.iterdir():
        try:
            if old.stat().st_mtime < time.time() - 86400:
                old.unlink()
        except OSError:
            pass
    return root


def reveal_ticket(conn, state, docs, oid, version, item, store=None):
    """«Show in folder»: the service itself finds the file of this edition at its recorded place or in the documents
    folder — same size and SHA-256 as the edition — and leaves its path for the desktop app under a single-use ticket. The page never sends
    a path, and the object store is never shown: without such a file the answer is edition_not_in_documents."""
    if item["kind"] != "file" or type(version) is not int or version < 1:
        raise Refused("invalid_version")
    if version != item["version"]:
        api._check_object_version(conn, oid, version)
    if version > item["version"]:
        raise Refused("version_conflict", 409)
    file = objects.edition_file(conn, docs, oid, version, forbidden=(store.root,) if store is not None else ())
    if file is None:
        raise Refused("edition_not_in_documents", 409)
    root = _ticket_root(state, "document-reveal")
    token = str(uuid7())
    (root / (token + ".part")).write_text(str(file), encoding="utf-8")
    os.replace(root / (token + ".part"), root / (token + ".ready"))
    return {"ticket": token}


async def endpoint(request):
    session.person_only(request, "Documents")
    principal = _owner(request)
    state = request.app.state
    oid = request.path_params.get("id")
    path = request.url.path
    raw = None
    body = {}
    if path.endswith("/attachments"):
        if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "application/octet-stream":
            raise problems.Problem(415, "unsupported_media_type", "A document attachment requires application/octet-stream")
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > documents.MAX_UPLOAD:
                raise problems.Problem(413, "document_too_large", "Attachment exceeds the edition limit")
            raw.extend(chunk)
    elif request.method == "POST":
        body = await _body(request)
    cut: list = []                          # the file that moved was not looked for everywhere (moved.relocate)

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        # the person's own screen: every crystal of this base, whatever the rule for Catalyst says (that rule
        # limits Catalyst's runs only)
        every = [row[0] for row in conn.execute("SELECT id FROM crystal")]
        if (path.endswith("/open") or path.endswith("/reveal")) and type(body.get("version")) is int:
            # a file that moved is looked for here, outside the transaction: locate writes its new place only there
            # (6.5), and both actions then find it inside (read-4 moved-select-6)
            try:
                with visibility.using(every):
                    objects.locate(conn, state.store, oid, body["version"], cut=cut)
            except (StoreError, objects.ObjectError, OSError, ValueError):
                pass
        if path.endswith("/versions"):
            if set(body) != {"expected_version", "attachment"}:
                raise Refused("invalid_replacement")
            with conn.transaction(), visibility.using(every):
                made = documents.replace(
                    conn,
                    state.store,
                    principal,
                    oid,
                    body["expected_version"],
                    body["attachment"],
                )
            # outside the transaction: the new text is read, and the records that cite the document are compared with it
            (digest,) = conn.execute("SELECT digest FROM object_version WHERE object_id = %s AND n = %s",
                                     (oid, made["version"])).fetchone()
            moved.arrived(conn, state.store, digest)
            return made
        with conn.transaction(), visibility.using(every):
            if path.endswith("/attachments"):
                return documents.attach(conn, principal, oid, bytes(raw))
            if path.endswith("/preference"):
                return documents.consequences(conn, principal, oid, body)
            if path.endswith("/open"):
                if set(body) != {"version"}:
                    raise Refused("invalid_version")
                return open_copy(
                    conn,
                    state.settings.state,
                    state.store,
                    oid,
                    body["version"],
                    documents.document(conn, principal, oid),
                )
            if path.endswith("/reveal"):
                if set(body) != {"version"}:
                    raise Refused("invalid_version")
                return reveal_ticket(
                    conn,
                    state.settings.state,
                    state.settings.docs,
                    oid,
                    body["version"],
                    documents.document(conn, principal, oid),
                    state.store,
                )
            if "revision" in request.path_params:
                return documents.candidates(conn, state.store, principal, oid, request.path_params["revision"])
            if path.endswith("/graph"):
                return documents.atoms(conn, principal, oid, graph=True)
            if oid and not path.endswith("/atoms"):
                # the id of a card first, then of a file (lit-15): a file without a card stays a row by its name
                card = document_list.card(conn, state.store, oid)
                return card if card is not None else documents.document(conn, principal, oid, store=state.store)
            if not oid and "offset" not in request.query_params:
                # the rows of the page Documents (lit-15); with offset — the earlier list for the side panel
                query = request.query_params
                return document_list.rows(conn, state.store, filter_=query.get("filter", "all"),
                                          q=query.get("q", ""), cursor=query.get("cursor"),
                                          limit=query.get("limit"))
            try:
                offset = int(request.query_params.get("offset", "0"))
                if not 0 <= offset < 2**31:
                    raise ValueError
            except ValueError:
                raise Refused("invalid_offset") from None
            if oid:
                return documents.atoms(conn, principal, oid, offset)
            return documents.catalog(conn, principal, offset=offset, store=state.store)

    try:
        result = await _call(request, call)
    except Refused as exc:
        away = {"cut": True} if cut and exc.code == "edition_not_in_documents" else {}
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " "), **away) from None
    except api.CopyMissing as exc:
        exc.cut = bool(cut)
        raise
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


DOC = API + "/documents/{id:uuid}"
ROUTES = [
    Route(API + "/documents", endpoint),
    Route(DOC, endpoint),
    Route(DOC + "/atoms", endpoint),
    Route(DOC + "/graph", endpoint),
    Route(DOC + "/revisions/{revision:uuid}/candidates", endpoint),
    *[Route(DOC + "/" + end, endpoint, methods=["POST"]) for end in ("attachments", "versions", "preference", "open", "reveal")],
]
