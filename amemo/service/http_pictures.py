"""Картинки по адресу в тексте записи (amemo/pictures.py; спецификация веб-интерфейса, «Текст записи»).

POST /pictures {urls, ref?, typed?, load?, broken?} — что стоит на месте каждого адреса: here — картинка здесь, её
  адрес у службы в src; ask — ждёт «Показать»; failed — не открылась. С сайта без load берётся только набранное рукой
  человека: адрес, который его рука впервые внесла в запись ref, или адрес из typed — его набранного текста, который
  ещё не стал версией; пришедшее со вставленным куском не набрано. load — нажатие «Показать» или «Повторить»: берётся
  всё названное, чего здесь нет, и broken — то, чья копия у страницы не открылась. Без ref (запись не здесь) своей
  руки нет. obj:<id> — картинка своих документов. Только человек; на сервере команды — и читатель.
GET /pictures/{id} — байты картинки; id — sha256 её адреса, v — отметка копии: по ней браузер отличает новую."""
from __future__ import annotations

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import limits, pictures, records
from . import problems, session
from .app import API
from .http_v1 import FILE_HEADERS, FileCopy, _body, _call, _owner

KEEP = "private, max-age=31536000, immutable"       # взятая заново стоит под другим адресом (v)


def _addresses(body: dict, name: str) -> list[str]:
    value = body.get(name, [])
    if not isinstance(value, list) or len(value) > limits.PICTURES_AT_ONCE \
            or not all(isinstance(x, str) for x in value):
        raise problems.Problem(400, "bad_request", f"{name}: a list of at most {limits.PICTURES_AT_ONCE} addresses")
    return list(dict.fromkeys(value))


async def post_pictures(request: Request) -> JSONResponse:
    if not request.app.state.team:                  # на сервере команды человека сверяет таблица ролей (access.HTTP)
        session.person_only(request, "fetching pictures")
    body = await _body(request)
    urls, typed, ref = _addresses(body, "urls"), set(_addresses(body, "typed")), body.get("ref")
    broken = set(_addresses(body, "broken"))
    if ref is not None and not isinstance(ref, str):
        raise problems.Problem(400, "bad_request", "ref: a string is required")
    load, agent = body.get("load") is True, _owner(request)

    def read(conn) -> tuple[dict, list[str]]:
        own = {url: pictures.own(conn, url) for url in urls if url.startswith("obj:")}
        away = [url for url in urls if url not in own and not pictures.kept(url)]
        if load:
            return own, [url for url in urls if url in away or url in broken and url not in own]
        if ref is None or not away:
            return own, []
        hand = pictures.by_hand(conn, records.resolve(conn, ref)[1], away, agent=agent)
        return own, [url for url in away if hand.get(url, url in typed)]

    own, asked = await _call(request, read)
    if asked:                                       # соединение с базой уже отдано: сайт может отвечать долго
        await run_in_threadpool(pictures.load, asked, again=broken)

    def answer(url: str) -> dict:
        if url in own:
            src = own[url]
        else:
            copy = pictures.kept(url)
            src = f"{API}/pictures/{pictures.name_of(url)}?v={copy}" if copy else None
        if src is not None:
            return {"url": url, "state": "here", "src": src}
        lost = url in own or url in asked or not pictures.reachable(url)
        return {"url": url, "state": "failed" if lost else "ask", "src": None}

    return JSONResponse({"items": [answer(url) for url in urls]}, headers={"Cache-Control": "no-store"})


def get_picture(request: Request) -> Response:
    found = pictures.file_of(request.path_params["id"])
    if found is None:
        raise problems.Problem(404, "not_found", "no such picture here")
    path, media = found
    return FileCopy(path, media_type=media, headers={**FILE_HEADERS, "Cache-Control": KEEP})


ROUTES = [
    Route(API + "/pictures", post_pictures, methods=["POST"]),
    Route(API + "/pictures/{id}", get_picture, methods=["GET"]),
]
