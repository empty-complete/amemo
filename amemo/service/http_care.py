"""Забота о документах (настройки a20, раздел 5; amemo/care.py, amemo/care_jobs.py).

GET /documents/care — строки со счётом выше нуля, числа фильтров, последний взгляд и работы; ответ диска не читает.
GET /documents/care/jobs — только взгляд и работы: их страница спрашивает, пока работа идёт.
POST /documents/care/look, /keep, /cards — работы строк, тело не нужно; /find — {} (все известные папки) или «Указать
  папку»: {ticket} окна выбора, в браузере {paths: [папка]}; /scans — {} или {object}: один файл со своей страницы;
  /extra — {copies, texts}, как показала строка: стало больше — 409 care_changed. Ответ — работа; «Стоп» и
  «Продолжить» — /documents/jobs/{id}/stop и /continue.
Всё — только человек своей службы; на сервере команды нет."""
from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import care, care_jobs, doc_jobs, document_list, team, visibility
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_find import chosen
from .http_v1 import _body, _call

CARE = API + "/documents/care"


async def endpoint(request):
    session.person_only(request, "Care of documents")
    agent = request.state.agent
    settings = request.app.state.settings
    end = request.url.path[len(CARE):].strip("/")
    body = await _body(request) if end in ("find", "extra", "scans") else {}
    folder = chosen(settings, body, folder=True) if end == "find" and body else None
    if folder is not None and not folder.is_dir():
        raise problems.Problem(422, "path_not_document", "a folder is expected")
    if end == "extra" and (set(body) != {"copies", "texts"}
                           or not all(type(n) is int and n >= 0 for n in body.values())):
        raise problems.Problem(422, "invalid_request", "copies, texts: the numbers that were shown")
    only = None
    if end == "scans" and body:
        only = document_list._uuid(body.get("object"))
        if set(body) != {"object"} or only is None:
            raise problems.Problem(422, "invalid_request", "object: the id of one file")

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        with visibility.using([row[0] for row in conn.execute("SELECT id FROM crystal")]):
            if request.method == "GET":
                return care.status(conn) if end else care.view(conn, settings.state)
            if end == "find":
                return care_jobs.find(conn, agent=agent, folder=folder)
            if end == "extra":
                return care_jobs.extra(conn, copies_=body["copies"], texts=body["texts"], agent=agent)
            if end == "scans":
                return care_jobs.read_scans(conn, agent=agent, only=only)
            return {"look": care_jobs.look, "keep": care_jobs.keep, "cards": care_jobs.cards_}[end](conn, agent=agent)

    try:
        result = await _call(request, call)
    except (Refused, doc_jobs.JobError) as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


ROUTES = [
    Route(CARE, endpoint, methods=["GET"]),
    Route(CARE + "/jobs", endpoint, methods=["GET"]),
    *[Route(f"{CARE}/{end}", endpoint, methods=["POST"])
      for end in ("look", "find", "keep", "cards", "scans", "extra")],
]
