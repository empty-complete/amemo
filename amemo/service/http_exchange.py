"""HTTP экспорта карточек (литература 8.1, lit-26).

POST /references/export — {source, format, paths} → {text, name, mime, count}: «Сохранить файл» окна «Экспорт».
source — одно из refs, folder, tag, keys, text, all (вся библиотека); format — bibtex, ris, csl; paths — «Указать, где
лежат файлы». Чего в файле нет, называют необязательные missing, left и no_path (exchange.text_of) — у каждой записи
файла.
GET /references/files — запомненные файлы; POST /references/files — {ticket} окна папки приложения или {path} поля
пути (правило раздела 6.2), с source, format, paths: файл пишется в первый раз, имя ставит amemo; DELETE
/references/files/{id} — amemo его больше не пишет, файл на диске остаётся; POST /references/files/{id}/refresh —
«Обновить», {} или {how: replace | beside} после «Файл изменён не amemo.».

Путь — данные человека: экспорт с путями и все адреса запомненных файлов — только человек своего приложения
(session.person_only, П6.3); служба, которую запустило приложение, берёт только билет окна (П6.4). На сервере команды
ничего этого нет (access.LOC). Отказы: export_changed (409), path_* правила пути, ticket_*.

Импорт (8.2, lit-27): POST /references/import/inspect?name=&encoding= — байты файла (application/octet-stream) →
предпросмотр, ничего не пишется; POST /references/import?name=&encoding= — те же байты → «Добавить»;
POST /references/import/{id}/undo — отменить импорт целиком; POST /references/import/{id}/files — «Привязать
файлы»: пути, названные в списке, проходят правило пути (6.2) только по этому нажатию. Отказы: import_too_large (413), import_format (422),
import_slow (422), import_busy (409: другой импорт ещё идёт). Только человек своего приложения.
"""
from __future__ import annotations

import os
import uuid

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import exchange, places
from . import problems, session, tickets
from .app import API
from .http_add import _forbidden
from .http_v1 import _body, _call

STATUS = {"bad_request": 400, "not_found": 404, "export_changed": 409, "path_invalid": 422, "path_not_found": 404,
          "path_in_amemo": 422, "path_not_document": 422, "import_too_large": 413, "import_format": 422,
          "import_slow": 422, "import_busy": 409, "export_full": 409}


def _refusing(fn):
    def operation(conn):
        try:
            return fn(conn)
        except exchange.ExchangeError as e:
            raise problems.Problem(STATUS.get(e.code, 400), e.code, str(e), **e.details) from None
    return operation


def _options(body: dict) -> tuple[dict, str, bool]:
    source, fmt, paths = body.get("source"), body.get("format", "bibtex"), body.get("paths", False)
    if not isinstance(source, dict) or fmt not in exchange.FORMATS or not isinstance(paths, bool):
        raise problems.Problem(400, "bad_request", "source, format (bibtex, ris, csl) and paths (true or false)")
    return source, fmt, paths


async def export(request: Request) -> JSONResponse:
    body = await _body(request)
    source, fmt, paths = _options(body)
    if paths:
        session.person_only(request, "An export with paths")
    return JSONResponse(await _call(request, _refusing(
        lambda conn: exchange.export(conn, source, fmt, with_paths=paths))), headers={"Cache-Control": "no-store"})


async def files(request: Request) -> JSONResponse:
    session.person_only(request, "Remembered export files")
    return JSONResponse({"items": await _call(request, exchange.files)}, headers={"Cache-Control": "no-store"})


def _folder(request: Request, body: dict):
    """Папка запомненного файла по правилу пути (6.2): билет окна приложения или путь из поля браузера."""
    settings = request.app.state.settings
    if set(body) & {"ticket", "path"} == {"ticket"}:
        try:
            kind, paths = tickets.take(settings.state, body["ticket"])
        except tickets.TicketRefused:
            raise problems.Problem(409, "ticket_unavailable", "the ticket is used, older than a minute or unknown") \
                from None
        if kind != "folder" or len(paths) != 1:
            raise problems.Problem(422, "path_invalid", "the ticket of a folder is required")
        path = paths[0]
    elif set(body) & {"ticket", "path"} == {"path"}:
        if os.environ.get("AMEMO_DESKTOP_PIPE") == "1":
            raise problems.Problem(403, "ticket_required", "the service of the desktop app takes a ticket of its "
                                   "dialog, never a path")
        path = body["path"]
    else:
        raise problems.Problem(400, "bad_request", "send {ticket} or {path} with source, format and paths")
    try:
        folder = places.allowed(path, forbidden=_forbidden(settings), folder=True)
    except places.PathRefused as e:
        raise problems.Problem(STATUS.get(e.code, 422), e.code, str(e)) from None
    if not folder.is_dir():
        raise problems.Problem(422, "path_invalid", "a folder is required")
    return folder


async def remember(request: Request) -> JSONResponse:
    session.person_only(request, "A remembered export file")
    body = await _body(request)
    source, fmt, paths = _options(body)
    folder = _folder(request, body)
    return JSONResponse(await _call(request, _refusing(
        lambda conn: exchange.remember(conn, folder, source, fmt, with_paths=paths))),
        headers={"Cache-Control": "no-store"})


async def refresh(request: Request) -> JSONResponse:
    session.person_only(request, "A remembered export file")
    file_id: uuid.UUID = request.path_params["id"]
    how = (await _body(request)).get("how")
    if how not in (None, "replace", "beside"):
        raise problems.Problem(400, "bad_request", "how: replace or beside")
    return JSONResponse(await _call(request, _refusing(lambda conn: exchange.refresh(conn, file_id, how))),
                        headers={"Cache-Control": "no-store"})


async def forget(request: Request) -> Response:
    session.person_only(request, "A remembered export file")
    file_id: uuid.UUID = request.path_params["id"]
    await _call(request, lambda conn: exchange.forget(conn, file_id))
    return Response(status_code=204)


async def _file(request: Request) -> tuple[bytes, str | None, str | None]:
    """Байты файла импорта с пределом размера, его имя и выбранная кодировка из адреса."""
    if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "application/octet-stream":
        raise problems.Problem(415, "unsupported_media_type", "the file goes as application/octet-stream")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > exchange.MAX_BYTES:
            raise problems.Problem(413, "import_too_large", "the file is too large", limit=exchange.MAX_BYTES)
        raw.extend(chunk)
    name = request.query_params.get("name") or None
    chosen = request.query_params.get("encoding") or None
    return bytes(raw), name, chosen


async def import_inspect(request: Request) -> JSONResponse:
    session.person_only(request, "An import")
    data, name, chosen = await _file(request)
    return JSONResponse(await _call(request, _refusing(lambda conn: exchange.inspect(conn, data, name, chosen))),
                        headers={"Cache-Control": "no-store"})


async def import_run(request: Request) -> JSONResponse:
    session.person_only(request, "An import")
    data, name, chosen = await _file(request)
    state = request.app.state
    agent, store, docs = request.state.agent, state.store, state.settings.docs
    return JSONResponse(await _call(request, _refusing(
        lambda conn: exchange.run(conn, store, docs, data, name, chosen, agent=agent,
                                  new_only=request.query_params.get("new_only") == "1"))),
        headers={"Cache-Control": "no-store"})


async def import_undo(request: Request) -> JSONResponse:
    session.person_only(request, "An import")
    import_id: uuid.UUID = request.path_params["id"]
    agent = request.state.agent
    return JSONResponse(await _call(request, _refusing(lambda conn: exchange.undo(conn, import_id, agent=agent))),
                        headers={"Cache-Control": "no-store"})


async def import_files(request: Request) -> JSONResponse:
    session.person_only(request, "An import")
    import_id: uuid.UUID = request.path_params["id"]
    state = request.app.state
    agent, store, forbidden = request.state.agent, state.store, _forbidden(state.settings)
    return JSONResponse(await _call(request, _refusing(
        lambda conn: exchange.link_files(conn, store, import_id, agent=agent, forbidden=forbidden))),
        headers={"Cache-Control": "no-store"})


ROUTES = [
    Route(f"{API}/references/import/{{id:uuid}}/files", import_files, methods=["POST"]),
    Route(f"{API}/references/import/inspect", import_inspect, methods=["POST"]),
    Route(f"{API}/references/import", import_run, methods=["POST"]),
    Route(f"{API}/references/import/{{id:uuid}}/undo", import_undo, methods=["POST"]),
    Route(f"{API}/references/export", export, methods=["POST"]),
    Route(f"{API}/references/files", files, methods=["GET"]),
    Route(f"{API}/references/files", remember, methods=["POST"]),
    Route(f"{API}/references/files/{{id:uuid}}", forget, methods=["DELETE"]),
    Route(f"{API}/references/files/{{id:uuid}}/refresh", refresh, methods=["POST"]),
]
