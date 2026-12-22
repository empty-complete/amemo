"""Owner-only, ID-based document actions. No request accepts a local path."""

import hashlib
import os
import shutil
import time
from pathlib import Path

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api, documents, objects, team
from ..catalyst import scope
from ..catalyst.dispatch import Refused
from ..ids import uuid7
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
    path = api._copy(store, oid, version)
    ext = path.suffix.lower()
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


def reveal_ticket(conn, state, docs, oid, version, item):
    """«Show in folder»: the service itself finds the file of this edition in the documents folder — same size and
    SHA-256 as the edition — and leaves its path for the desktop app under a single-use ticket. The page never sends
    a path, and the object store is never shown: without such a file the answer is edition_not_in_documents."""
    if item["kind"] != "file" or type(version) is not int or version < 1:
        raise Refused("invalid_version")
    if version != item["version"]:
        api._check_object_version(conn, oid, version)
    if version > item["version"]:
        raise Refused("version_conflict", 409)
    file = _edition_file(conn, docs, oid, version)
    if file is None:
        raise Refused("edition_not_in_documents", 409)
    root = _ticket_root(state, "document-reveal")
    token = str(uuid7())
    (root / (token + ".part")).write_text(str(file), encoding="utf-8")
    os.replace(root / (token + ".part"), root / (token + ".ready"))
    return {"ticket": token}


def _edition_file(conn, docs, oid, version):
    """The documents-folder file with the content of edition `version` (size, then SHA-256), or None."""
    if docs is None:
        return None
    digest, size = conn.execute("SELECT digest, size FROM object_version WHERE object_id=%s AND n=%s",
                                (oid, version)).fetchone()
    rows = conn.execute("SELECT path FROM object_path WHERE object_id=%s ORDER BY added_at DESC", (oid,)).fetchall()
    for (rel,) in rows:
        file = objects._locate(Path(docs).resolve(), rel)
        try:
            if file is None or file.stat().st_size != size:
                continue
            sha = hashlib.sha256()
            with file.open("rb") as f:
                while chunk := f.read(1 << 20):
                    sha.update(chunk)
        except OSError:
            continue
        if "sha256:" + sha.hexdigest() == digest:
            return file
    return None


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

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        with conn.transaction(), scope.operation(conn, principal):
            conn.execute("SELECT epoch FROM catalyst_policy_epoch WHERE owner=%s FOR SHARE", (principal,))
            scope.recheck(conn)
            if path.endswith("/attachments"):
                return documents.attach(conn, principal, oid, bytes(raw))
            if path.endswith("/versions"):
                if set(body) != {"expected_version", "attachment"}:
                    raise Refused("invalid_replacement")
                return documents.replace(
                    conn,
                    state.store,
                    principal,
                    oid,
                    body["expected_version"],
                    body["attachment"],
                    on_change=state.catalyst_registry.document_changed,
                )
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
                )
            if "revision" in request.path_params:
                return documents.candidates(conn, state.store, principal, oid, request.path_params["revision"])
            if path.endswith("/graph"):
                return documents.atoms(conn, principal, oid, graph=True)
            if oid and not path.endswith("/atoms"):
                return documents.document(conn, principal, oid)
            try:
                offset = int(request.query_params.get("offset", "0"))
                if not 0 <= offset < 2**31:
                    raise ValueError
            except ValueError:
                raise Refused("invalid_offset") from None
            if oid:
                return documents.atoms(conn, principal, oid, offset)
            return documents.catalog(conn, principal, offset=offset)

    try:
        result = await _call(request, call)
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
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
