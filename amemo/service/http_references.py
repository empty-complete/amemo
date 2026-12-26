"""HTTP списка литературы (литература 8.4, lit-23b).

POST /references/list — список из выбранных записей (refs), папки (folder), тега (tag) или меток (keys): style,
order (cited, alpha), language (en, ru). Ответ — строки с текстом, HTML, LaTeX и пометками, и весь список текстом
и HTML. GET /references/styles — стили для меню окна и стиль, с которым оно открывается. На сервере команды
литература выключена (access.LOC): список — вещь своего amemo.
"""
from __future__ import annotations

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from . import problems
from .app import API
from .http_v1 import _body, _call


def _refuse(e: Exception):
    from ..cite import styles
    from ..reference_list import ListError
    if isinstance(e, styles.StyleUnknown):
        return problems.Problem(409, "style_unknown", str(e), styles=e.names)
    if isinstance(e, styles.StyleBroken):
        return problems.Problem(422, "style_broken", str(e))
    if isinstance(e, ListError):
        return problems.Problem(404 if e.code == "not_found" else 400, e.code, str(e), **e.details)
    return None


def run(conn, body: dict, *, use: bool = True) -> dict:
    from .. import reference_list
    source = {k: body.get(k) for k in ("refs", "folder", "tag", "keys") if body.get(k) not in (None, [], "")}
    for name in ("refs", "keys"):
        if name in source and (not isinstance(source[name], list) or len(source[name]) > reference_list.MAX_RECORDS):
            raise reference_list.ListError("bad_request", f"{name}: a list of at most "
                                           f"{reference_list.MAX_RECORDS} strings is required")
    style = body.get("style")
    if style is not None and (not isinstance(style, str) or not 0 < len(style) <= 200):
        raise reference_list.ListError("bad_request", "style: the name of a style is required")
    return reference_list.make(conn, style=style, order=body.get("order") or "cited",
                               language=body.get("language") or "en", use=use, **source)


async def make_list(request: Request) -> JSONResponse:
    body = await _body(request)

    def operation(conn):
        try:
            return run(conn, body)
        except Exception as e:
            refusal = _refuse(e)
            if refusal is None:
                raise
            raise refusal from None
    return JSONResponse(await _call(request, operation))


async def list_styles(request: Request) -> JSONResponse:
    from ..cite import styles
    return JSONResponse(await _call(request, lambda conn: {"styles": styles.choices(conn),
                                                           "last": styles.last(conn)}))


ROUTES = [
    Route(f"{API}/references/list", make_list, methods=["POST"]),
    Route(f"{API}/references/styles", list_styles, methods=["GET"]),
]
