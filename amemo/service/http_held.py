"""Файлы без пути (литература, lit-8; спецификация, раздел 6.3).

POST /documents/add с телом application/octet-stream (?name=…&source=drop|picker|capture) — байты перетащенного или
выбранного в браузере файла: amemo ищет файл на диске или придерживает байты (amemo/held.py).
POST /documents/find — «Указать папку»: билет окна выбора (вид folder) или путь папки человека; придержанные
  файлы, найденные там, получают место. С object (файл, у которого нажали «Найти») — и второй шаг: other, файлы той же
  работы по DOI и по цитатам записей (moved.same_work). Путей в ответе нет: служба помнит предложенные файлы час по их
  id.
POST /documents/find/apply — «Принять», «Это он»: {ids} из other → файлы становятся файлами своих карточек:
  {"added": 1}; quotes — сколько цитат из потерянных файлов этих карточек стоит в новых (same_quotes.compare).
  «Нет»: {no: [ids]} — эти файлы больше не предлагаются: {"declined": 1}.
POST /documents/held/save — «Сохранить»: придержанные байты → «Загрузки» папки документов.
DELETE /documents/held/{digest} — «Удалить»: стереть придержанные байты; файл, который цитируют записи, — 409
  records с числом записей. left — сколько файлов ещё ждёт места.
Всё — только человек своей службы; на сервере команды нет."""
from __future__ import annotations

import os
import re
from pathlib import Path

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import cards_fill, held, moved, objects, places, same_quotes, team, visibility
from ..catalyst.dispatch import Refused
from ..ids import uuid7
from . import problems, session, tickets
from .app import API
from .http_add import _forbidden
from .http_v1 import UPLOAD_LIMIT, _body, _call

SOURCES = ("drop", "picker", "capture")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
OFFERS = moved.OFFERS           # предложений одного нажатия


def _problem(exc):
    if isinstance(exc, moved.MovedError):
        return problems.Problem(404 if exc.code == "not_found" else 409, exc.code, str(exc))
    if isinstance(exc, held.HeldError):
        extra = {"count": exc.count} if exc.count is not None else {}
        return problems.Problem(409, exc.code, str(exc), **extra)
    return problems.Problem(exc.status, exc.code, exc.code.replace("_", " "))


async def add_bytes(request, agent: str):
    name = request.query_params.get("name", "").strip()
    source = request.query_params.get("source", "picker")
    if not name or source not in SOURCES:
        raise problems.Problem(422, "invalid_request", "name and source (drop, picker, capture) are required")
    incoming = request.app.state.settings.state / "held-incoming"
    incoming.mkdir(parents=True, exist_ok=True, mode=0o700)
    part = incoming / f"{uuid7()}.part"
    size = 0
    try:
        with open(part, "xb") as f:
            async for chunk in request.stream():
                size += len(chunk)
                if size > UPLOAD_LIMIT:             # the bytes go to the disk as they come, as at POST /objects
                    raise problems.Problem(413, "document_too_large", "the file is over the upload limit")
                f.write(chunk)
        if not size:
            raise problems.Problem(422, "invalid_request", "an empty file")

        def call(conn):
            if team.initialised(conn):
                raise Refused("unavailable", 403)
            got = held.take(conn, request.app.state.store, part, name, source=source, agent=agent)
            # a file added by bytes gets its card as one added by path (lit-15, П5.1); held bytes are found by locate
            try:
                card = cards_fill.from_file(conn, request.app.state.store, got["id"], got["version"], agent=agent)
            except Refused:
                card = None
            return {**got, "card": str(card) if card else None}

        result = await _call(request, call)
    except (Refused, held.HeldError) as exc:
        raise _problem(exc) from None
    finally:
        part.unlink(missing_ok=True)
    return JSONResponse({"added": [{**result, "changing": False, "pages": None}], "refused": []},
                        headers={"Cache-Control": "no-store"})


async def endpoint(request):
    session.person_only(request, "Files without a place")
    path = request.url.path
    agent = request.state.agent
    settings = request.app.state.settings
    body = {} if request.method == "DELETE" else await _body(request)
    folder = also = None
    if path.endswith("/find"):
        if "object" in body:                    # «Найти» of one document: its file is looked for in any case
            try:
                also = objects.object_uuid(body.pop("object"))
            except (ValueError, TypeError, AttributeError):
                raise problems.Problem(422, "invalid_request", "object: the id of a file") from None
        if set(body) == {"ticket"}:
            try:
                _kind, paths = tickets.take(settings.state, body["ticket"])
            except tickets.TicketRefused:
                raise problems.Problem(409, "ticket_unavailable", "the ticket is used, older than a minute or unknown") \
                    from None
        elif set(body) == {"paths"} and isinstance(body["paths"], list) and len(body["paths"]) == 1:
            if os.environ.get("AMEMO_DESKTOP_PIPE") == "1":
                raise problems.Problem(403, "ticket_required", "the service of the desktop app takes a ticket")
            paths = body["paths"]
        else:
            raise problems.Problem(422, "invalid_request", "send {ticket} or {paths: [folder]}")
        try:
            folder = places.allowed(paths[0], forbidden=_forbidden(settings), folder=True)
        except places.PathRefused as e:
            raise problems.Problem(422, e.code, str(e)) from None
        if not Path(folder).is_dir():
            raise problems.Problem(422, "path_not_document", "a folder is expected")
    digest = request.path_params.get("digest")
    if digest is not None and not DIGEST.fullmatch(digest):
        raise problems.Problem(404, "not_found", "no such held file")

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        store = request.app.state.store
        if folder is not None:
            cut: list = []
            bound = held.bind_folder(conn, store, Path(folder), agent=agent, cut=cut)
            # «Найти» (lit-9): documents that are not found, by their fingerprint: «Найдено 214 из 230»
            left: list = []
            found, total = moved.find_folder(conn, store, Path(folder), agent=agent, also=also, left=left, cut=cut)
            other = []
            if also is not None:                # the second step (6.5): files with the DOI or the quotes of their card
                works = moved.same_work(conn, Path(folder), left, first=also, forbidden=_forbidden(settings), cut=cut)
                if len(works) > OFFERS:
                    cut.append(True)
                other = moved.offer(conn, works[:OFFERS])
                if len(works) > OFFERS:         # the rest is not offered: a narrower folder shows it
                    cut.append(True)
            return {"bound": bound, "found": found, "total": total, "cut": bool(cut),
                    **({"other": other} if other else {})}
        if path.endswith("/save"):
            digests = body.get("digests")
            if set(body) - {"digests"} or (digests is not None and not (
                    isinstance(digests, list) and all(isinstance(d, str) and DIGEST.fullmatch(d) for d in digests))):
                raise Refused("invalid_request", 422)
            return {"saved": held.save(conn, store, digests)}
        return {"deleted": held.drop(conn, [digest]), "left": held.waiting(conn)[0]}

    try:
        result = await _call(request, call)
    except (Refused, held.HeldError) as exc:
        raise _problem(exc) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


async def apply_endpoint(request):
    """«Принять» в окне «Найти»: только предложенные файлы; их путь помнит служба, запрос его не называет."""
    session.person_only(request, "Adding a file to a card")
    agent = request.state.agent
    settings = request.app.state.settings
    body = await _body(request)
    ids, no = body.get("ids", []), body.get("no", [])
    if set(body) - {"ids", "no"} or not isinstance(ids, list) or not isinstance(no, list) \
            or not 1 <= len(ids) + len(no) <= OFFERS or not all(isinstance(i, str) for i in (*ids, *no)):
        raise problems.Problem(422, "invalid_request", f"ids, no: 1 to {OFFERS} ids of offered files")
    asked = list(dict.fromkeys(ids))
    offers = {i: o for i in asked if (o := moved.offered(i)) is not None}
    if len(offers) != len(asked):
        raise problems.Problem(409, "ticket_unavailable", "the offer is older than an hour or unknown: search again")

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        declined = {"declined": moved.drop_offers(no)} if no else {}
        if not offers:
            return {"added": 0, **declined}
        store = request.app.state.store
        added: dict[str, list] = {}             # card → its new files
        taken: list[str] = []                   # the offers that are answered now
        lost: dict[str, list] = {}              # card → its lost files whose place they take
        failed = None
        with visibility.using([row[0] for row in conn.execute("SELECT id FROM crystal")]):
            for key, offer in offers.items():
                try:
                    file = places.allowed(str(offer["file"]), forbidden=_forbidden(settings))
                    got = moved.accept_work(conn, store, file, offer["digest"], offer["card"], agent=agent)
                    taken.append(key)
                    lost.setdefault(offer["card"], []).extend(offer["lost"])
                    if got is not None:
                        added.setdefault(offer["card"], []).append(got)
                except places.PathRefused as e:
                    failed = failed or Refused(e.code, 422)
                except objects.ObjectError as e:
                    failed = failed or Refused(e.code or "not_readable", 422)
                except (Refused, moved.MovedError) as e:
                    failed = failed or e
            if failed is not None and not added:
                raise failed
            quotes = same_quotes.counted(conn, store, added)
            for card, files in lost.items():                # a lost file is not looked for any more
                moved.replaced(conn, store, card, files)
            moved.drop_offers(taken)
            return {"added": sum(map(len, added.values())), **quotes, **declined}

    try:
        result = await _call(request, call)
    except (Refused, moved.MovedError) as exc:
        raise _problem(exc) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


async def waiting_endpoint(request):
    session.person_only(request, "Files without a place")

    def call(conn):
        count, size = held.waiting(conn)
        return {"count": count, "size": size}

    return JSONResponse(await _call(request, call), headers={"Cache-Control": "no-store"})


ROUTES = [
    Route(API + "/documents/find", endpoint, methods=["POST"]),
    Route(API + "/documents/find/apply", apply_endpoint, methods=["POST"]),
    Route(API + "/documents/held", waiting_endpoint, methods=["GET"]),
    Route(API + "/documents/held/save", endpoint, methods=["POST"]),
    Route(API + "/documents/held/{digest}", endpoint, methods=["DELETE"]),
]
