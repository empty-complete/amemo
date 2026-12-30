"""«Люди» своего amemo (net-4; спецификация 2026-12-24-amemo-people-directory-design, «Адреса», «Своя служба»).

Все адреса — только человек своего приложения (session.person_only); на сервере команды выключены (access.HTTP, LOC).
Агент, модель, токен и `amemo mcp` получают 403 на каждом: «Имя у меня», номера и список людей им не отдаются.
"""
from __future__ import annotations

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import card_step, identity, keyfile, people
from . import http_identity, problems, session
from .app import API, connection
from .http_v1 import _body


async def _run(request: Request, what: str, operation):
    """operation(conn, me) в пуле потоков: me — uid человека своего приложения строкой."""
    session.person_only(request, what)
    agent = request.app.state.settings.agent

    def run():
        with connection(request) as conn:
            me = str(identity.ensure(conn, agent))
            try:
                return operation(conn, me)
            except people.PeopleError as e:
                raise problems.Problem(e.status, e.code, str(e)) from None
            except people.CardError as e:
                raise problems.Problem(429 if e.code == "later" else 400, e.code, str(e)) from None
    return await run_in_threadpool(run)


async def listing(request: Request) -> JSONResponse:
    from .http_sync import _int

    q, group = request.query_params.get("q"), request.query_params.get("group")
    limit = _int(request, "limit", people.PAGE)
    return JSONResponse(await _run(request, "reading people",
                                   lambda c, me: people.listing(c, me, q=q, group=group, limit=limit)))


async def one_person(request: Request) -> JSONResponse:
    who = request.path_params["who"]
    return JSONResponse(await _run(request, "reading a person", lambda c, me: people.person(c, who, me)))


async def label(request: Request) -> JSONResponse:
    who = request.path_params["who"]
    body = await _body(request)
    if "label" not in body:
        raise problems.Problem(400, "bad_request", "label is required (null clears it)")

    def run(c, me):
        people.set_label(c, who, body["label"])
        return people.person(c, who, me)
    return JSONResponse(await _run(request, "naming a person", run))


async def remove(request: Request) -> Response:
    who = request.path_params["who"]
    await _run(request, "removing a person", lambda c, me: people.remove(c, who))
    return Response(status_code=204)


async def back(request: Request) -> Response:
    who = request.path_params["who"]
    await _run(request, "returning a person", lambda c, me: people.remove(c, who, back=True))
    return Response(status_code=204)


async def same(request: Request) -> Response:
    who = request.path_params["who"]
    body = await _body(request)
    await _run(request, "joining two people", lambda c, me: people.one(c, who, body.get("with")))
    return Response(status_code=204)


async def separate(request: Request) -> Response:
    who = request.path_params["who"]
    await _run(request, "separating a person", lambda c, me: people.separate(c, who))
    return Response(status_code=204)


async def apart(request: Request) -> Response:
    who = request.path_params["who"]
    body = await _body(request)
    await _run(request, "telling two people apart", lambda c, me: people.apart(c, who, body.get("from")))
    return Response(status_code=204)


async def me(request: Request) -> JSONResponse:
    agent = request.app.state.settings.agent
    return JSONResponse(await _run(request, "reading the own card", lambda c, uid: people.mine(
        c, uid, (identity.find(c, agent) or {}).get("name"))), headers=NO_STORE)


async def draft(request: Request) -> JSONResponse:
    body = await _body(request)
    return JSONResponse(await _run(request, "keeping the card draft", lambda c, uid: people.save_draft(c, uid, body)))


def _sent(conn, uid: str, name: str | None, answer: dict) -> dict:
    """У кристалла «кратко» нет обмена: визитка, её новая версия и «Убрать» уходят туда этим же нажатием."""
    from .. import people_net
    return people.mine(conn, uid, name) if people_net.send_in_brief(conn) else answer


def _refused(e: keyfile.KeyfileError, opener: dict | None) -> problems.Problem:
    """Секрет закрыт, и ничего не введено — 409 key_needed: окно спросит пароль, слова или файл."""
    if opener is None and e.code in ("bad_request", "no_key"):
        return problems.Problem(409, "key_needed", "the private key is needed to sign the card")
    return problems.Problem(e.status, e.code, str(e), **e.extra)


async def sign(request: Request) -> JSONResponse:
    """«Готово» без «Показать» (people.sign): {window, opener?}. Дверь и одноразовое значение («card») — как у
    остальных адресов с секретом; подпись тратит окно. Наружу не уходит ничего, и в кристалл «кратко» тоже."""
    what = "signing the own card"
    http_identity._person(request, what)
    body = await _body(request)
    http_identity._window(request, body, "card")
    opener = body.get("opener") if isinstance(body.get("opener"), dict) else None
    agent = request.app.state.settings.agent
    state = request.app.state.settings.state

    def run(c, uid):
        try:
            people.key_after_restore(c, state, uid)
            return people.sign(c, state, uid, (identity.find(c, agent) or {}).get("name"), opener)
        except keyfile.KeyfileError as e:
            raise _refused(e, opener) from None
    answer = await _run(request, what, run)
    http_identity._windows(request).spend(body["window"])
    return JSONResponse(answer, headers=NO_STORE)


async def step(request: Request) -> JSONResponse:
    """Первый шаг пройден без ключа: сделать его здесь не вышло (card_step). Секрета нет — двери не нужно."""
    agent = request.app.state.settings.agent
    state = request.app.state.settings.state

    def run(c, uid):
        key = http_identity.step_key(request, http_identity.fields(c, agent, state)["key"]["state"])
        try:
            card_step.skip(state, key)
        except OSError as e:
            raise problems.Problem(503, "no_work", f"the state folder cannot be written: {type(e).__name__}") from None
        return {"card_step": card_step.now(state, key)}
    return JSONResponse(await _run(request, "going on without a card", run), headers=NO_STORE)


async def show(request: Request) -> JSONResponse:
    """«Показать» и «Готово» показанной: тело — пароль, слова или файл ({opener}), если секрет не `open`. Секрета нет и
    ничего не введено — 409 key_needed, текст остаётся черновиком. Ответ no-store, секрет не попадает в журнал и
    ошибку."""
    # the body is optional: with nothing to open, «Показать» without a body answers like one with {}
    empty = request.headers.get("content-length", "0").strip() == "0" and "transfer-encoding" not in request.headers
    body = {} if empty else await _body(request)
    opener = body.get("opener") if isinstance(body.get("opener"), dict) else None
    agent = request.app.state.settings.agent
    state = request.app.state.settings.state

    def run(c, uid):
        name = (identity.find(c, agent) or {}).get("name")
        try:
            return _sent(c, uid, name, people.show(c, state, uid, name, opener))
        except keyfile.KeyfileError as e:
            raise _refused(e, opener) from None
    return JSONResponse(await _run(request, "showing the own card", run), headers=NO_STORE)


async def deny(request: Request) -> JSONResponse:
    """«Это не я»: своя визитка заново с not; тело — пароль, слова или файл, как у «Показать»."""
    body = await _body(request)
    opener = body.get("opener") if isinstance(body.get("opener"), dict) else None
    agent = request.app.state.settings.agent
    state = request.app.state.settings.state

    def run(c, uid):
        name = (identity.find(c, agent) or {}).get("name")
        try:
            return _sent(c, uid, name, people.deny(c, state, uid, name, opener))
        except keyfile.KeyfileError as e:
            raise _refused(e, opener) from None
    return JSONResponse(await _run(request, "answering a claim", run), headers=NO_STORE)


async def remove_former(request: Request) -> JSONResponse:
    """«Убрать» у «старая Pass Card»: {remote}. Уход, который у кристалла «кратко» уже ждёт, уходит ещё раз (_sent)."""
    body = await _body(request)
    agent = request.app.state.settings.agent

    def run(c, uid):
        name = (identity.find(c, agent) or {}).get("name")
        return _sent(c, uid, name, people.remove_former(c, uid, name, body.get("remote")))
    return JSONResponse(await _run(request, "removing an old card", run), headers=NO_STORE)


async def not_before(request: Request) -> Response:
    """«Нет» у «Раньше вы были»: {id}."""
    body = await _body(request)
    await _run(request, "keeping an old id apart", lambda c, uid: people.not_before(c, uid, body.get("id")))
    return Response(status_code=204)


async def clear(request: Request) -> JSONResponse:
    """«Очистить»: все «Не встречались» без пометок."""
    from .. import people_net
    return JSONResponse(await _run(request, "clearing people not met", lambda c, me: people_net.clear(c)))


async def put_settings(request: Request) -> JSONResponse:
    """«Передавать» и «Получать» {pass, get}."""
    from .. import people_net
    body = await _body(request)

    def run(c, me):
        try:
            return people_net.set_settings(c, body)
        except people_net.CardsRefused as e:
            raise problems.Problem(e.status, e.code, str(e)) from None
    return JSONResponse(await _run(request, "changing people settings", run))


async def remove_own(request: Request) -> JSONResponse:
    """«Убрать»: без тела — как было; {opener} — отзыв подписан введённым ключом (repairs-net-4: сервер оставил
    визитку, `held`)."""
    empty = request.headers.get("content-length", "0").strip() == "0" and "transfer-encoding" not in request.headers
    body = {} if empty else await _body(request)
    opener = body.get("opener") if isinstance(body.get("opener"), dict) else None
    agent = request.app.state.settings.agent
    state = request.app.state.settings.state

    def run(c, uid):
        name = (identity.find(c, agent) or {}).get("name")
        try:
            return _sent(c, uid, name, people.remove_own(c, state, uid, name, opener=opener))
        except keyfile.KeyfileError as e:
            raise problems.Problem(e.status, e.code, str(e), **e.extra) from None
    return JSONResponse(await _run(request, "removing the own card", run), headers=NO_STORE)


NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}


# --- сервер команды: визитки (net-12; «Адреса», «Сервер»). В своей службе — 404, как остальные адреса команды ---

async def _server(request: Request, operation):
    """operation(conn, principal, crystal) на сервере команды; отказы people_net — problem+json."""
    from .. import people_net, sync_docs
    from .http_sync import _team
    from .http_v1 import _call
    principal = _team(request)

    def run(conn):
        try:
            return operation(conn, principal, sync_docs.team_crystal(conn))
        except people_net.CardsRefused as e:
            raise problems.Problem(e.status, e.code, str(e)) from None
    return await _call(request, run)


async def cards(request: Request) -> JSONResponse:
    """GET /api/v1/people/cards?after=&limit=: до 100 визиток по seq."""
    from .. import people_net
    from .http_sync import _int
    after, limit = _int(request, "after", 0), _int(request, "limit", people_net.PAGE)
    return JSONResponse(await _server(request, lambda c, p, crystal: people_net.listing(c, after=after, limit=limit)))


async def cards_put(request: Request) -> JSONResponse:
    """PUT /api/v1/people/cards {cards, mine}: по слову на визитку; 10 запросов в минуту."""
    from .. import people_net
    from .http_sync import _team
    principal = _team(request)
    body = await _body(request)
    if not people_net.allow_put(principal.person):
        raise problems.Problem(429, "too_many", "cards: up to 10 requests a minute", headers={"Retry-After": "60"})
    return JSONResponse(await _server(request, lambda c, p, crystal: people_net.take(c, p, body, crystal=crystal)),
                        headers=NO_STORE)


async def cards_delete_mine(request: Request) -> JSONResponse:
    """DELETE /api/v1/people/cards/me: визитки своих id убираются токеном, остаётся порог."""
    from .. import people_net
    return JSONResponse(await _server(request, lambda c, p, crystal: people_net.delete_mine(
        c, p.person, crystal=crystal, token_id=getattr(p, "token_id", None))))


async def team_people(request: Request) -> JSONResponse:
    """GET /api/v1/team/people {brought, count}; PUT {brought} — переключатель чужих визиток. Администратор."""
    from .. import people_net
    if request.method == "GET":
        return JSONResponse(await _server(request, lambda c, p, crystal: people_net.team_people(c)))
    body = await _body(request)
    return JSONResponse(await _server(request, lambda c, p, crystal: people_net.set_team_people(
        c, body, actor=p.person)))


async def team_close(request: Request) -> JSONResponse:
    """DELETE /api/v1/team/people/{id}: «Убрать с сервера»; PUT — открыть id снова. Только администратор."""
    from .. import people_net
    kid = request.path_params["id"]
    close = request.method == "DELETE"
    return JSONResponse(await _server(request, lambda c, p, crystal: people_net.close_id(c, kid, actor=p.person,
                                                                                         close=close)))

ROUTES = [
    # адреса сервера — раньше {who}: «cards» не id человека
    Route(f"{API}/people/cards", cards, methods=["GET"]),
    Route(f"{API}/people/cards", cards_put, methods=["PUT"]),
    Route(f"{API}/people/cards/me", cards_delete_mine, methods=["DELETE"]),
    Route(f"{API}/team/people", team_people, methods=["GET", "PUT"]),
    Route(f"{API}/team/people/{{id}}", team_close, methods=["DELETE", "PUT"]),
    # me — раньше {who}: иначе «me» читался бы как id человека
    Route(f"{API}/people/me", me, methods=["GET"]),
    Route(f"{API}/people/me", draft, methods=["PUT"]),
    Route(f"{API}/people/me/sign", sign, methods=["POST"]),
    Route(f"{API}/people/me/step", step, methods=["POST"]),
    Route(f"{API}/people/me/show", show, methods=["POST"]),
    Route(f"{API}/people/me/remove", remove_own, methods=["POST"]),
    Route(f"{API}/people/me/deny", deny, methods=["POST"]),
    Route(f"{API}/people/me/former", remove_former, methods=["DELETE"]),
    Route(f"{API}/people/me/before", not_before, methods=["DELETE"]),
    Route(f"{API}/people/clear", clear, methods=["POST"]),
    Route(f"{API}/people/settings", put_settings, methods=["PUT"]),
    Route(f"{API}/people", listing, methods=["GET"]),
    Route(f"{API}/people/{{who}}", one_person, methods=["GET"]),
    Route(f"{API}/people/{{who}}", label, methods=["PATCH"]),
    Route(f"{API}/people/{{who}}", remove, methods=["DELETE"]),
    Route(f"{API}/people/{{who}}/return", back, methods=["POST"]),
    Route(f"{API}/people/{{who}}/one", same, methods=["POST"]),
    Route(f"{API}/people/{{who}}/one", separate, methods=["DELETE"]),
    Route(f"{API}/people/{{who}}/apart", apart, methods=["POST"]),
]
