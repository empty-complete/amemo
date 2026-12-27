"""HTTP сервера команды (спецификация 2026-12-13-amemo-team-crystal-service-design, «API и CLI»): приглашение,
участники, приглашения, устройства, журнал. Тонкий слой над amemo/team.py; кто вправе — решают таблица
access.HTTP (session.Guard, до обработчика) и access.may_* (там, где нужно тело запроса).

POST /api/v1/join — без входа, с ограничением частоты (Guard). Неверный, неизвестный, истёкший и использованный код —
один ответ 403 invitation_invalid с одним текстом; время ответа-отказа выравнивается до JOIN_FLOOR от начала
запроса. Код и токен в журнал службы не пишутся. GET /join — страница приглашения веб-интерфейса (/ui/join; код
остаётся во фрагменте адреса — на сервер он не уходит).

Вне режима команды все пути /api/v1/team/* и /api/v1/join отвечают 404: команды на этой службе нет.
"""
from __future__ import annotations

import time

import anyio
from starlette.requests import Request
from starlette.responses import JSONResponse, RedirectResponse, Response
from starlette.routing import Route

from .. import team
from . import access, problems
from .app import API, connection
from .http_v1 import _body, _call

REFUSED = ("invitation_invalid", "identity_taken", "identity_mismatch", "key_refused", "proof_invalid")
JOIN_FLOOR = 0.5          # с: отказ в приглашении не отвечает раньше — неверный и использованный код неотличимы


def _team_only(request: Request) -> team.Principal | None:
    if not request.app.state.team:
        raise problems.Problem(404, "not_found", "this service is not a team server (amemo team init)")
    return getattr(request.state, "team", None)


def _principal(request: Request) -> team.Principal:
    principal = _team_only(request)
    if principal is None:                     # Guard пускает сюда только вошедших; страховка
        raise problems.Problem(401, "auth_required", "sign-in is required")
    return principal


def _address(request: Request) -> str | None:
    return getattr(request.state, "address", None)


def _problem(e: team.TeamError) -> problems.Problem:
    wait = e.extra.get("retry_after") if e.code == "too_many" else None
    headers = {"Retry-After": str(wait)} if isinstance(wait, int) else None
    return problems.Problem(e.status, e.code, str(e), headers=headers, **e.extra)


async def _team_call(request: Request, operation):
    try:
        return await _call(request, operation)
    except team.TeamError as e:
        raise _problem(e) from None


def join_page(request: Request) -> Response:
    """Ссылка приглашения https://<адрес>/join#<код> ведёт на страницу интерфейса; фрагмент браузер сохраняет."""
    return RedirectResponse("/ui/join", status_code=307)


async def _refused(request: Request, e: team.TeamError, started: float) -> Response:
    """Отказ в приглашении (join и его предпросмотр — один счётчик): как у входа по токену, сначала код, потом порог.
    Верный код порог не останавливает никогда (общий NAT или адрес шлюза Docker у всех клиентов); отказ считается по
    адресу, identity_taken тоже — перебор uid с одним верным кодом упирается в тот же порог. Адрес сверх порога
    получает 429 на любой отказ — одинаково для неверного, неизвестного, истёкшего и использованного кода."""
    if e.code not in REFUSED:
        raise _problem(e) from None
    address = _address(request) or "unknown"
    limited = access.limit_key(address)
    limits = request.app.state.limits.join
    wait = limits.blocked(limited)
    if wait is None:
        limits.hit(limited)
        if e.code in ("invitation_invalid", "key_refused"):
            detail = request.app.state.refusals.admit(address, "join_refused")
            if detail is not None:
                if e.code == "key_refused":       # отказы входа по ключу считаются вместе с отказами в приглашении
                    detail = {**detail, "what": "key"}
                await _call(request, lambda conn: team.log_refusal(conn, "join_refused", address=address,
                                                                   detail=detail))
    if e.code in ("invitation_invalid", "key_refused"):
        await anyio.sleep(max(0.0, JOIN_FLOOR - (time.monotonic() - started)))
    if wait is not None:
        return problems.response(429, "too_many_requests", f"too many refused attempts to accept an invitation "
                                 f"from this address: try again in {wait} s", headers={"Retry-After": str(wait)})
    raise _problem(e) from None


async def join(request: Request) -> Response:
    started = time.monotonic()
    _team_only(request)
    body = await _body(request)
    if body.get("code") in (None, "") and "proof" in body:
        return await _join_key(request, body, started)
    reserved = frozenset({request.app.state.settings.agent})
    try:
        made = await _call(request, lambda conn: team.join(
            conn, body.get("code"), name=body.get("name"), uid=body.get("uid"), device=body.get("device"),
            address=_address(request), reserved=reserved, log_refused=False, proof=body.get("proof"),
            server=request.app.state.settings.public_url))
    except team.TeamError as e:
        return await _refused(request, e, started)
    return JSONResponse(made, status_code=201, headers={"Cache-Control": "no-store"})


async def _join_key(request: Request, body: dict, started: float) -> Response:
    """Вход по ключу без кода (net-10, amemo/key_join.py); доказательство подписано для public_url этого сервера."""
    from .. import key_join
    server = request.app.state.settings.public_url
    try:
        made = await _call(request, lambda conn: key_join.join(conn, body.get("proof"), device=body.get("device"),
                                                               server=server, address=_address(request)))
    except team.TeamError as e:
        return await _refused(request, e, started)
    return JSONResponse(made, status_code=201, headers={"Cache-Control": "no-store"})


async def join_preview(request: Request) -> Response:
    """Что даст приглашение, не тратя код (team.preview): «Подключить кристалл» показывает кристалл и роль до входа.
    Отказы — тот же счётчик и тот же ответ, что у POST /join: предпросмотр не помогает перебирать коды."""
    started = time.monotonic()
    _team_only(request)
    body = await _body(request)
    if body.get("key") is True and body.get("code") in (None, ""):
        # что умеет сервер для входа по ключу — без кода и без доказательства (net-10). Ни имени, ни id кристалла:
        # их даёт только ссылка или код (read-7 keys-people-4)
        from .. import keys, sync_docs
        return JSONResponse({"features": list(sync_docs.FEATURES), "key_sets": [keys.SET]},
                            headers={"Cache-Control": "no-store"})
    try:
        seen = await _call(request, lambda conn: team.preview(conn, body.get("code"), uid=body.get("uid"),
                                                              device=body.get("device")))
    except team.TeamError as e:
        return await _refused(request, e, started)
    return JSONResponse(seen, headers={"Cache-Control": "no-store"})


def _mine(principal: team.Principal):
    """Участнику, не администратору, — только свои строки (None — все)."""
    return None if principal.role == "admin" else principal.person


async def list_members(request: Request) -> JSONResponse:
    principal = _principal(request)
    return JSONResponse(await _team_call(request, lambda conn: team.members(conn, viewer=_mine(principal))))


async def change_member(request: Request) -> JSONResponse:
    principal = _principal(request)
    body = await _body(request)
    if set(body) != {"role"}:
        raise problems.Problem(400, "bad_request", "body: only the field role is required")
    return JSONResponse(await _team_call(request, lambda conn: team.set_role(
        conn, request.path_params["uid"], body["role"], actor=principal.person, address=_address(request),
        token=principal.token_id)))


async def remove_member(request: Request) -> JSONResponse:
    """DELETE /api/v1/team/members/{uid}[?chain=1]: chain — вместе с вошедшими через него за 7 дней."""
    principal = _principal(request)
    chain = request.query_params.get("chain") in ("1", "true")
    return JSONResponse(await _team_call(request, lambda conn: team.remove(
        conn, request.path_params["uid"], actor=principal.person, address=_address(request), with_chain=chain,
        token=principal.token_id)))


async def list_invitations(request: Request) -> JSONResponse:
    principal = _principal(request)
    return JSONResponse(await _team_call(request, lambda conn: team.invitations(conn, creator=_mine(principal))))


async def create_invitation(request: Request) -> JSONResponse:
    principal = _principal(request)
    body = await _body(request)
    role, member, author = body.get("role"), body.get("member"), body.get("author")
    try:
        access.may_invite(principal, role=role, member=member)
    except team.TeamError as e:
        raise _problem(e) from None
    made = await _team_call(request, lambda conn: team.invite(
        conn, role=role, member=member, author=author, days=body.get("days"), hours=body.get("hours"),
        actor=principal.person, address=_address(request), token=principal.token_id, close=body.get("close")))
    public = request.app.state.settings.public_url
    made["link"] = f"{public}/join#{made['code']}" if public else None
    return JSONResponse(made, status_code=201, headers={"Cache-Control": "no-store"})


async def delete_invitation(request: Request) -> Response:
    principal = _principal(request)
    await _team_call(request, lambda conn: team.delete_invitation(
        conn, request.path_params["id"], actor=principal.person, address=_address(request),
        creator=_mine(principal)))
    return Response(status_code=204)


async def list_tokens(request: Request) -> JSONResponse:
    principal = _principal(request)
    everyone = request.query_params.get("all") in ("true", "1")
    if everyone:
        try:
            access.may_see_all(principal)
        except team.TeamError as e:
            raise _problem(e) from None
    return JSONResponse(await _team_call(request, lambda conn: team.tokens(
        conn, person=None if everyone else principal.person, current=principal.token_id)))


async def revoke_token(request: Request) -> JSONResponse:
    principal = _principal(request)

    def run(conn):
        access.may_revoke(principal, team.token_owner(conn, request.path_params["id"]))
        return team.revoke_token(conn, request.path_params["id"], actor=principal.person, address=_address(request),
                                 actor_token=principal.token_id)
    return JSONResponse(await _team_call(request, run))


async def create_token(request: Request) -> JSONResponse:
    """POST /api/v1/team/tokens {agent: true, name}: «Токен для AI» — только человек (не модель, не токен агента)."""
    principal = _principal(request)
    body = await _body(request)
    if set(body) != {"agent", "name"} or body["agent"] is not True:
        raise problems.Problem(400, "bad_request", "body: agent: true and name are required")
    made = await _team_call(request, lambda conn: team.agent_token(
        conn, principal.person, body["name"], token=principal.token_id, address=_address(request)))
    return JSONResponse(made, status_code=201, headers={"Cache-Control": "no-store"})


async def revoke_tokens(request: Request) -> JSONResponse:
    """POST /api/v1/team/tokens/revoke {tokens}: отозвать названные токены одним запросом."""
    principal = _principal(request)
    body = await _body(request)
    if set(body) != {"tokens"}:
        raise problems.Problem(400, "bad_request", "body: only the field tokens is required")

    def run(conn):
        ids = body["tokens"] if isinstance(body["tokens"], list) else None
        for tid in ids or []:
            access.may_revoke(principal, team.token_owner(conn, tid))
        return team.revoke_tokens(conn, ids, actor=principal.person, actor_token=principal.token_id,
                                  address=_address(request))
    return JSONResponse(await _team_call(request, run))


async def get_settings(request: Request) -> JSONResponse:
    principal = _principal(request)
    admin = principal.role == "admin"
    return JSONResponse(await _team_call(request, lambda conn: team.team_settings(conn, admin=admin)))


async def admit(request: Request) -> JSONResponse:
    """POST /api/v1/team/admit: «Впустить» после восстановления из копии (net-10)."""
    from .. import key_join
    principal = _principal(request)
    return JSONResponse(await _team_call(request, lambda conn: key_join.admit(
        conn, actor=principal.person, address=_address(request), token=principal.token_id)))


async def put_settings(request: Request) -> JSONResponse:
    """PUT /api/v1/team/settings {pass_on}: «Приглашают: администраторы / все»."""
    principal = _principal(request)
    body = await _body(request)
    if set(body) != {"pass_on"}:
        raise problems.Problem(400, "bad_request", "body: only the field pass_on is required")
    return JSONResponse(await _team_call(request, lambda conn: team.set_pass_on(
        conn, body["pass_on"], actor=principal.person, address=_address(request), token=principal.token_id)))


async def list_authors(request: Request) -> JSONResponse:
    """Авторы без участия («Кто» в окне приглашения)."""
    _principal(request)
    return JSONResponse(await _team_call(request, team.authors))


async def change_me(request: Request) -> JSONResponse:
    """PUT /api/v1/team/me {name}: своё имя на этом сервере (names.plain, не чаще 5 раз в сутки)."""
    principal = _principal(request)
    body = await _body(request)
    if set(body) != {"name"}:
        raise problems.Problem(400, "bad_request", "body: only the field name is required")
    return JSONResponse(await _team_call(request, lambda conn: team.set_name(
        conn, principal.person, body["name"], address=_address(request))))


def get_log(request: Request) -> JSONResponse:
    _principal(request)
    with connection(request) as conn:
        try:
            return JSONResponse(team.access_log(conn, limit=request.query_params.get("limit"),
                                                before=request.query_params.get("before")))
        except team.TeamError as e:
            raise _problem(e) from None


def _keys_problem(e) -> problems.Problem:
    return problems.Problem(e.status, e.code, str(e))


async def list_ids(request: Request) -> JSONResponse:
    """GET /api/v1/team/ids: «Новые id» — администратор (net-6)."""
    _principal(request)
    from .. import person_keys, sync_docs
    return JSONResponse(await _team_call(request, lambda conn: person_keys.waiting(conn, sync_docs.team_crystal(conn))),
                        headers={"Cache-Control": "no-store"})


async def decide_id(request: Request) -> JSONResponse:
    """POST /api/v1/team/ids/{uid} {id, accept}: «Принять» или «Отклонить»."""
    principal = _principal(request)
    body = await _body(request)
    if set(body) != {"id", "accept"}:
        raise problems.Problem(400, "bad_request", "body: id and accept are required")
    from .. import person_keys, sync_docs
    uid = team._uid(request.path_params["uid"])

    def run(conn):
        try:
            return person_keys.decide(conn, sync_docs.team_crystal(conn), uid, body["id"], body["accept"],
                                      actor=principal.person)
        except person_keys.KeysRefused as e:
            raise _keys_problem(e) from None
    return JSONResponse(await _team_call(request, run), headers={"Cache-Control": "no-store"})


ROUTES = [
    Route("/join", join_page, methods=["GET"]),
    Route(f"{API}/join", join, methods=["POST"]),
    Route(f"{API}/join/preview", join_preview, methods=["POST"]),
    Route(f"{API}/team/members", list_members, methods=["GET"]),
    Route(f"{API}/team/members/{{uid}}", change_member, methods=["PATCH"]),
    Route(f"{API}/team/members/{{uid}}", remove_member, methods=["DELETE"]),
    Route(f"{API}/team/invitations", list_invitations, methods=["GET"]),
    Route(f"{API}/team/invitations", create_invitation, methods=["POST"]),
    Route(f"{API}/team/invitations/{{id}}", delete_invitation, methods=["DELETE"]),
    Route(f"{API}/team/tokens", list_tokens, methods=["GET"]),
    Route(f"{API}/team/tokens", create_token, methods=["POST"]),
    Route(f"{API}/team/tokens/revoke", revoke_tokens, methods=["POST"]),
    Route(f"{API}/team/tokens/{{id}}", revoke_token, methods=["DELETE"]),
    Route(f"{API}/team/settings", get_settings, methods=["GET"]),
    Route(f"{API}/team/settings", put_settings, methods=["PUT"]),
    Route(f"{API}/team/admit", admit, methods=["POST"]),
    Route(f"{API}/team/log", get_log, methods=["GET"]),
    Route(f"{API}/team/authors", list_authors, methods=["GET"]),
    Route(f"{API}/team/me", change_me, methods=["PUT"]),
    Route(f"{API}/team/ids", list_ids, methods=["GET"]),
    Route(f"{API}/team/ids/{{uid}}", decide_id, methods=["POST"]),
]
