"""HTTP таблицы «Стили» (литература 8.7, lit-25). Таблицу отдаёт GET /references/styles (http_references).

GET /references/styles/find?q= — «Ещё стили»: поиск по указателю пакета, без сети; here — стиль уже в таблице.
POST /references/styles — «Из файла»: {body, replace}; POST /references/styles/fetch — «Скачать»: {id}, один запрос
на файл в хранилище CSL на GitHub (и второй — за родителем зависимого стиля, если его нет). DELETE
/references/styles/{id} — «Убрать»; POST /references/styles/{id}/undo — «Вернуть»; POST /references/styles/restore —
«Вернуть исходные». Менять таблицу и ходить в сеть может только человек своего amemo; на сервере команды ничего этого
нет (access.LOC).

Отказы: style_broken (файл не прошёл проверку), style_known, style_replace, style_parent (parent, name), style_last,
style_unknown, style_not_found, style_offline.
"""
from __future__ import annotations

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from ..cite import style_fetch, style_file, styles
from . import problems, session
from .app import API
from .http_v1 import _body, _call

STATUS = {"style_broken": 422, "style_known": 409, "style_replace": 409, "style_parent": 409, "style_last": 409,
          "style_unknown": 404, "style_not_found": 404, "style_offline": 503}


def _refusing(fn):
    def operation(conn):
        try:
            return fn(conn)
        except styles.StyleRefused as e:
            raise problems.Problem(STATUS[e.code], e.code, str(e), **e.details) from None
        except styles.StyleUnknown as e:
            raise problems.Problem(404, "style_unknown", str(e), styles=e.names) from None
        except styles.StyleBroken as e:
            raise problems.Problem(422, "style_broken", str(e)) from None
        except style_fetch.FetchError as e:
            code = "style_offline" if e.code == "offline" else "style_not_found"
            raise problems.Problem(STATUS[code], code, str(e)) from None
    return operation


def _table(conn) -> dict:
    return {"styles": styles.choices(conn), "last": styles.last(conn)}


async def find(request: Request) -> JSONResponse:
    q = request.query_params.get("q", "")[:200]

    def run(conn):
        here = {c["id"] for c in styles.choices(conn)}
        return {"items": [{**row, "here": row["id"] in here} for row in style_fetch.find(q)]}
    return JSONResponse(await _call(request, run))


async def add(request: Request) -> JSONResponse:
    session.person_only(request, "Adding a style")
    body = await _body(request)
    text, replace = body.get("body"), body.get("replace", False)
    if not isinstance(text, str) or not text or not isinstance(replace, bool):
        raise problems.Problem(400, "bad_request", "body: the text of a .csl file is required")
    data = text.encode("utf-8")
    if len(data) > style_file.MAX:
        raise problems.Problem(422, "style_broken", "the file is larger than 1 MB")

    def run(conn):
        added = styles.add(conn, data, replace=replace)
        return {"added": [added], **_table(conn)}
    return JSONResponse(await _call(request, _refusing(run)))


async def fetch(request: Request) -> JSONResponse:
    session.person_only(request, "Downloading a style")
    body = await _body(request)
    style_id = body.get("id")
    if not isinstance(style_id, str) or not 0 < len(style_id) <= 200:
        raise problems.Problem(400, "bad_request", "id: the name of a style is required")

    def run(conn):
        added = []
        found = style_fetch.entry(style_id)
        if found and found["parent"] and not styles.has_parent(conn, found["parent"]):
            added.append(styles.add(conn, style_fetch.fetch(found["parent"]), replace=True))
        added.append(styles.add(conn, style_fetch.fetch(style_id), replace=True))
        return {"added": added, **_table(conn)}
    return JSONResponse(await _call(request, _refusing(run)))


async def remove(request: Request) -> JSONResponse:
    session.person_only(request, "Removing a style")
    style_id = request.path_params["id"]

    def run(conn):
        return {"removed": styles.remove(conn, style_id), **_table(conn)}
    return JSONResponse(await _call(request, _refusing(run)))


async def undo(request: Request) -> JSONResponse:
    session.person_only(request, "Undoing a removal")
    style_id = request.path_params["id"]

    def run(conn):
        styles.undo(conn, style_id)
        return _table(conn)
    return JSONResponse(await _call(request, _refusing(run)))


async def use(request: Request) -> JSONResponse:
    session.person_only(request, "Choosing the reference style")

    def run(conn):
        styles.use(conn, request.path_params["id"])
        return _table(conn)
    return JSONResponse(await _call(request, _refusing(run)))


async def restore(request: Request) -> JSONResponse:
    session.person_only(request, "Restoring the styles")

    def run(conn):
        styles.restore(conn)
        return _table(conn)
    return JSONResponse(await _call(request, _refusing(run)))


STYLES = f"{API}/references/styles"
ROUTES = [
    Route(f"{STYLES}/find", find, methods=["GET"]),
    Route(f"{STYLES}/fetch", fetch, methods=["POST"]),
    Route(f"{STYLES}/restore", restore, methods=["POST"]),
    Route(STYLES, add, methods=["POST"]),
    Route(f"{STYLES}/{{id}}", remove, methods=["DELETE"]),
    Route(f"{STYLES}/{{id}}/undo", undo, methods=["POST"]),
    Route(f"{STYLES}/{{id}}/use", use, methods=["POST"]),
]
