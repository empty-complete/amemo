"""Файлы карточки (литература, lit-19; спецификация 2026-12-24-amemo-literature-design, разделы 4.8 и 6.10).

POST /documents/{card}/parts — «Ещё документ»: карточка диапазона страниц файла карточки, {pages: "120-131"} и, у
карточки с несколькими файлами, object; ответ {card}. С own: true — «Страницы» одной из карточек всего файла: диапазон
получает она сама, новой карточки нет. POST /documents/{card}/files — «Ещё файл»: карточка цитирует
ещё один файл, который amemo уже знает, {object, version?}; ответ {added} и quotes — сколько цитат из потерянных файлов
карточки стоит в новом (same_quotes.compare). Своего пути адрес не принимает (граница части): файл приходит окном
«Добавить» и только потом становится файлом карточки. Только человек своей службы; на сервере команды адресов нет (403
unavailable)."""
from __future__ import annotations

from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import cards_fill, objects, same_quotes, team, visibility
from ..catalyst.dispatch import Refused
from . import problems, session
from .app import API
from .http_v1 import _body, _call


def _str(body: dict, name: str, *, required: bool = True) -> str | None:
    value = body.get(name)
    if value is None and not required:
        return None
    if not isinstance(value, str) or not value or len(value) > 200:
        raise Refused("invalid_request", 422)
    return value


async def endpoint(request):
    session.person_only(request, "Documents")
    agent = request.state.agent
    card = str(request.path_params["id"])
    body = await _body(request)
    store = request.app.state.store
    parts = request.url.path.endswith("/parts")

    def call(conn):
        if team.initialised(conn):
            raise Refused("unavailable", 403)
        every = [row[0] for row in conn.execute("SELECT id FROM crystal")]
        with visibility.using(every):
            if parts:
                own = body.get("own", False)
                if set(body) - {"pages", "object", "own"} or not isinstance(own, bool):
                    raise Refused("invalid_request", 422)
                make = cards_fill.own_part if own else cards_fill.part
                made = make(conn, store, card, _str(body, "pages"), agent=agent,
                            object_id=_str(body, "object", required=False))
                return {"card": str(made)}
            version = body.get("version")
            if set(body) - {"object", "version"} or (version is not None and (type(version) is not int
                                                                                or version < 1)):
                raise Refused("invalid_request", 422)
            file = _str(body, "object")
            if not cards_fill.second_file(conn, store, card, file, version, agent=agent):
                return {"added": False}
            return {"added": True, **same_quotes.counted(conn, store, {card: [(objects.object_uuid(file), version)]})}

    try:
        result = await _call(request, call)
    except Refused as exc:
        raise problems.Problem(exc.status, exc.code, exc.code.replace("_", " ")) from None
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


ROUTES = [Route(API + "/documents/{id:uuid}/" + end, endpoint, methods=["POST"]) for end in ("parts", "files")]
