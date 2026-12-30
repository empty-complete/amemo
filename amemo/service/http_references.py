"""HTTP списка литературы (литература 8.4, lit-23b).

POST /references/list — список из выбранных записей (refs), папки (folder), тега (tag), меток (keys) или текста
статьи (text) или всех карточек (all: true, «Список» в «Ещё»): style, order (cited, alpha), language
(en, ru), latin («Латиницей»). Ответ — строки с текстом, HTML, LaTeX и пометками, весь список текстом и HTML и блок
thebibliography (latex). refs и keys — не больше reference_list.MAX_ASKED (413 too_large); папка и тег идут целиком.
Карточек больше reference_list.SYNC_MAX — 202 с работой {job}: её счёт и готовый список отдаёт
GET /references/list/{id}, «Стоп» — POST /documents/jobs/{id}/stop (lit-7). GET /references/styles — стили для меню
окна и стиль, с которым оно открывается. На сервере команды литература выключена (access.LOC): список — вещь своего
amemo.
"""
from __future__ import annotations

from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import reference_list   # и вносит вид работы list до первого шага исполнителя
from . import problems
from .app import API
from .http_v1 import _body, _call


def _refuse(e: Exception):
    from ..cite import styles
    if isinstance(e, styles.StyleUnknown):
        return problems.Problem(409, "style_unknown", str(e), styles=e.names)
    if isinstance(e, styles.StyleBroken):
        return problems.Problem(422, "style_broken", str(e))
    if isinstance(e, reference_list.ListError):
        return problems.Problem({"not_found": 404, "too_large": 413}.get(e.code, 400), e.code, str(e), **e.details)
    return None


def run(conn, body: dict, *, use: bool = True, state=None) -> dict:
    source = {k: body.get(k) for k in ("refs", "folder", "tag", "keys", "text", "all")
              if body.get(k) not in (None, [], "")}
    for name in ("refs", "keys"):
        if name in source and not isinstance(source[name], list):
            raise reference_list.ListError("bad_request", f"{name}: a list of strings is required")
        if len(source.get(name, ())) > reference_list.MAX_ASKED:
            raise reference_list.ListError("too_large", f"{name}: at most {reference_list.MAX_ASKED} strings")
    if "text" in source and (not isinstance(source["text"], str) or len(source["text"]) > TEXT_MAX):
        raise reference_list.ListError("too_long" if isinstance(source["text"], str) else "bad_request",
                                       f"text: at most {TEXT_MAX} characters")
    if source.get("all", True) is not True:
        raise reference_list.ListError("bad_request", "all: true")
    style = body.get("style")
    if style is not None and (not isinstance(style, str) or not 0 < len(style) <= 200):
        raise reference_list.ListError("bad_request", "style: the name of a style is required")
    if not isinstance(body.get("latin", False), bool):
        raise reference_list.ListError("bad_request", "latin: true or false")
    return reference_list.make(conn, style=style, order=body.get("order") or "cited",
                               language=body.get("language") or "en", latin=bool(body.get("latin")), use=use,
                               state=state, **source)


TEXT_MAX = 2_000_000            # знаков вставленной статьи


def _refusing(fn):
    def operation(conn):
        try:
            return fn(conn)
        except Exception as e:
            refusal = _refuse(e)
            if refusal is None:
                raise
            raise refusal from None
    return operation


async def make_list(request: Request) -> JSONResponse:
    body = await _body(request)
    state = request.app.state.settings.state
    remember = body.get("remember", True)
    if not isinstance(remember, bool):
        raise problems.Problem(400, "bad_request", "remember: true or false")
    out = await _call(request, _refusing(lambda conn: run(conn, body, state=state, use=remember)))
    return JSONResponse(out, status_code=202 if "job" in out else 200)


async def list_job(request: Request) -> JSONResponse:
    job, state = request.path_params["id"], request.app.state.settings.state

    def view(conn):
        from .. import doc_jobs
        try:
            return reference_list.job_view(conn, job, state=state)
        except doc_jobs.JobError as e:
            raise reference_list.ListError("not_found", str(e)) from None
    return JSONResponse(await _call(request, _refusing(view)), headers={"Cache-Control": "no-store"})


async def list_styles(request: Request) -> JSONResponse:
    from ..cite import styles
    language = request.query_params.get("examples")

    def table(conn):
        choices = styles.choices(conn)
        if language in ("ru", "en"):
            for choice in choices:
                choice["example"] = styles.example(conn, choice, language)
        return {"styles": choices, "last": styles.last(conn)}
    return JSONResponse(await _call(request, table))


ROUTES = [
    Route(f"{API}/references/list", make_list, methods=["POST"]),
    Route(f"{API}/references/list/{{id:uuid}}", list_job, methods=["GET"]),
    Route(f"{API}/references/styles", list_styles, methods=["GET"]),
]
