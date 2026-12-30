"""«Добавить» документ и галочка «Для агентов» (литература, lit-6; спецификация 2026-12-24-amemo-literature-design,
раздел 6.2).

POST /documents/add — {"ticket": id} от приложения (окно выбора, amemo/service/tickets.py) или {"paths": [...]} от
браузера без приложения; {"identifier": "10.…"} — карточка «Без файла» по DOI, ISBN, номеру arXiv или адресу, без
сети (lit-15). У каждого добавленного файла есть карточка (cards_fill.from_file). Путь заставляет amemo прочитать файл, поэтому:
- только человек со своей cookie (session.person_only): модель, ключ прогона, токен общей службы, сервер команды
  и облачный запрос получают 403 person_required (облачный — ещё в session.Guard: адрес не из облачных);
- служба, которую запустило приложение (AMEMO_DESKTOP_PIPE=1), на paths отвечает 403 ticket_required: у приложения
  поля пути нет, оно шлёт только билет;
- каждый путь проходит places.allowed (абсолютный, документный тип по первым байтам, без частей на точку, не в
  папках amemo). Файл не копируется: amemo записывает место, отпечаток и текст (objects.add_file).
Ответ не называет путей: добавленные — id и имя файла, отказанные — имя и код. Папка (вид «folder» у билета или
один вставленный путь папки) — одна работа со счётом (amemo/doc_jobs.py, lit-7): ответ — её id.

PUT /objects/{id}/agents — {"allowed": bool}: галочка «Для агентов» (object_agents), только человек."""
from __future__ import annotations

import asyncio
import os
from pathlib import Path, PurePath

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import cards_fill, doc_jobs, held, objects, places, team
from ..catalyst.dispatch import Refused
from . import problems, session, tickets
from .app import API
from .http_v1 import _body, _call

MAX_PATHS = 200            # путей в одном запросе; папку целиком добавляет работа со счётом (lit-7)


def _forbidden(settings) -> tuple:
    """Папки amemo, в которых «Добавить» не читает: данные, состояние, настройки."""
    roots = [settings.data, settings.state]
    if getattr(settings, "config_file", None) is not None:
        roots.append(Path(settings.config_file).parent)
    return tuple(r for r in roots if r is not None)


def add(conn, settings, store, agent: str, kind: str, paths: list[str], *, chosen: bool = False) -> dict:
    """chosen — paths of a ticket of the system dialog: a text or a picture is taken too (places.CHOSEN_TYPES)."""
    if team.initialised(conn):
        raise Refused("unavailable", 403)
    folders = []
    if kind == "folder" or len(paths) == 1:
        # a folder (the dialog «Папка», or one pasted path that is a folder): one job with a count (lit-7)
        try:
            root = places.allowed(paths[0], forbidden=_forbidden(settings), folder=True)
        except places.PathRefused as e:
            if kind == "folder":
                raise Refused(e.code, 422) from None
        else:
            if root.is_dir():
                folders.append(root)
    if folders:
        try:
            files = doc_jobs.folder_files(folders[0], forbidden=_forbidden(settings))
            if not files:
                raise Refused("path_not_document", 422)
            params = {"files": files, "agent": agent, "folder": folders[0].name}
            job = doc_jobs.start(conn, "folder", params=params, total=len(files), by=agent)
        except doc_jobs.JobError as e:
            raise Refused(e.code, e.status) from None
        return {"added": [], "refused": [], "job": job["id"]}
    added, refused = [], []
    for path in paths:
        name = PurePath(path.replace("\\", "/")).name or path
        try:
            file = places.allowed(path, forbidden=_forbidden(settings), chosen=chosen)
            got = objects.add_file(conn, store, file, agent=agent)
            held.settle(conn, file, got.version.digest, name)
        except places.PathRefused as e:
            refused.append({"name": name, "code": e.code})
            continue
        except objects.ObjectError as e:
            refused.append({"name": name, "code": e.code or "not_readable"})
            continue
        # every added file has a card (lit-15, П5.1); a file that a record already holds gets no second one
        try:
            card = cards_fill.from_file(conn, store, got.version.object_id, got.version.n, agent=agent, file=file)
        except Refused:
            card = None                     # the file stays added; «Создать» makes its card later
        added.append({"id": str(got.version.object_id), "version": got.version.n, "name": file.name,
                      "created": got.version.created, "changing": got.changing, "pages": got.pages,
                      "card": str(card) if card else None})
    if not added and refused:
        code = refused[0]["code"]
        raise Refused(code, 403 if code == "unavailable" else 422)
    return {"added": added, "refused": refused}


async def add_endpoint(request):
    session.person_only(request, "Adding a document")
    agent = request.state.agent
    settings = request.app.state.settings
    if request.headers.get("content-type", "").partition(";")[0].strip().lower() == "application/octet-stream":
        from .http_held import add_bytes
        return await add_bytes(request, agent)          # bytes without a path: dropped or picked (lit-8)
    body = await _body(request)
    chosen = set(body) == {"ticket"}
    if chosen:
        try:
            kind, paths = tickets.take(settings.state, body["ticket"])
        except tickets.TicketRefused:
            raise problems.Problem(409, "ticket_unavailable", "the ticket is used, older than a minute or unknown") \
                from None
    elif set(body) in ({"identifier"}, {"identifier", "preview"}, {"identifier", "details"}):
        from ..cite import lookup

        if not isinstance(body["identifier"], str) or not isinstance(body.get("details", {}), dict) \
                or body.get("preview", True) is not True:
            raise problems.Problem(422, "identifier_invalid", "a DOI, an ISBN, an arXiv id or an address")

        def by_identifier(conn):
            if team.initialised(conn):
                raise Refused("unavailable", 403)
            if body.get("preview"):
                field, value, known = cards_fill.identifier(conn, body["identifier"])
                if known:
                    row = conn.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (known,)).fetchone()
                    label = (row[0].get("label") or {}) if row else {}
                    return {"known": str(known), "line": label.get("ru") or label.get("en") or value}
                return {"bib": {field: value}}
            card = cards_fill.from_identifier(conn, request.app.state.store, body["identifier"],
                                              agent=agent, details=body.get("details"))
            return {"added": [], "refused": [], "cards": [str(card)]}
        try:
            result = await _call(request, by_identifier)
            if body.get("preview"):
                # К реестру — без соединения с базой. Произвольный адрес не открываем.
                if "bib" in result:
                    bib = result["bib"]
                    if "URL" in bib:
                        result = {"line": bib["URL"], "bib": bib}
                    else:
                        answer = await asyncio.to_thread(lookup.look, bib, first_page=None, pages=None)
                        if answer["state"] in ("offline", "busy"):
                            raise Refused("lookup_" + answer["state"], 503)
                        result = {}
                        if answer["candidates"]:
                            one = answer["candidates"][0]
                            fields = {**one["csl"], **bib}
                            if "retracted" in one:
                                fields["status"] = "retracted"
                            result = {"line": one["line"], "bib": fields}
                result = {"added": [], "refused": [], "preview": result}
        except Refused as exc:
            raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
        return JSONResponse(result, headers={"Cache-Control": "no-store"})
    elif set(body) == {"paths"}:
        if os.environ.get("AMEMO_DESKTOP_PIPE") == "1":
            raise problems.Problem(403, "ticket_required", "the service of the desktop app takes a ticket of its "
                                   "dialog, never a path")
        paths = body["paths"]
        if not isinstance(paths, list) or not paths or len(paths) > MAX_PATHS \
                or not all(isinstance(p, str) and p.strip() for p in paths):
            raise problems.Problem(422, "path_invalid", f"paths: 1 to {MAX_PATHS} absolute paths")
        kind = "files"
    else:
        raise problems.Problem(422, "invalid_request", "send {ticket}, {paths} or {identifier}")
    try:
        result = await _call(request, lambda conn: add(conn, settings, request.app.state.store, agent, kind, paths,
                                                          chosen=chosen))
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


async def agents_endpoint(request):
    session.person_only(request, "The box «For agents»")
    body = await _body(request)
    if set(body) != {"allowed"} or type(body["allowed"]) is not bool:
        raise problems.Problem(422, "invalid_request", "send {allowed: true | false}")

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        try:
            return {"allowed": objects.set_agents(conn, request.path_params["id"], body["allowed"],
                                                  by=request.state.agent)}
        except objects.ObjectError as e:
            raise Refused("not_found", 404) from e
        except ValueError as e:
            raise Refused("not_found", 404) from e

    try:
        result = await _call(request, call)
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


ROUTES = [
    Route(API + "/documents/add", add_endpoint, methods=["POST"]),
    Route(API + "/objects/{id}/agents", agents_endpoint, methods=["PUT"]),
]
