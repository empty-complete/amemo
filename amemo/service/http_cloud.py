"""Доступ из облачных чатов по HTTP (план 2026-12-15-amemo-cloud-access): адреса OAuth для облачного клиента и
управление доступом для человека в приложении.

Облачная сторона (только облачный запрос — session.Guard решил это по сокету облачного порта и положил
request.state.cloud_request; иначе 404): описание ресурса и сервера авторизации по известным адресам, регистрация
клиента, вход со страницей ожидания, точка токенов, отзыв, метка службы для проверки адреса.

Сторона приложения (/api/v1/cloud-access…, только с этой машины): состояние по договорённому с экраном
«Приложения» виду (status_body), включение и выключение, адрес и его проверка, ожидающие запросы входа и их
решение, выданный доступ и его отзыв, ключи доступа для приложений без входа (create_key). Права выданного доступа
меняет PUT /api/v1/rights (http_rights). Всё, что меняет доступ, — только человек (session.person_only).

Секреты не попадают ни в журнал, ни в текст ошибки: токены и код ходят только в теле POST и в заголовке Location,
ключ доступа — один раз в ответе create_key и потом в заголовке Authorization приложения.
"""
from __future__ import annotations

import html
import json
import logging
import re
import urllib.parse
import uuid

import anyio
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from starlette.routing import Route

from .. import lang, mcp_bridge, oauth, rights
from . import access, gate, problems, session

log = logging.getLogger("amemo.service")

API = "/api/v1/cloud-access"
PRM = "/.well-known/oauth-protected-resource"
PRM_MCP = f"{PRM}/mcp"
ASM = "/.well-known/oauth-authorization-server"
AUTHORIZE, WAIT, TOKEN, REGISTER, REVOKE, INSTANCE = ("/oauth/authorize", "/oauth/authorize/wait", "/oauth/token",
                                                      "/oauth/register", "/oauth/revoke", "/oauth/instance")
FORM_LIMIT = 16 * 1024
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}
PAGE_HEADERS = {**NO_STORE, "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; "
                "frame-ancestors 'none'; base-uri 'none'; form-action 'self'", "X-Frame-Options": "DENY",
                "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff"}

# облачный запрос достаёт только до этих маршрутов (и /mcp с токеном); корзина — ограничение частоты (session.Guard)
CLOUD_ROUTES: dict[tuple[str, str], str] = {
    ("GET", PRM): "meta", ("GET", PRM_MCP): "meta", ("GET", ASM): "meta", ("GET", INSTANCE): "meta",
    ("POST", REGISTER): "register", ("GET", AUTHORIZE): "authorize", ("GET", WAIT): "wait",
    ("POST", TOKEN): "token", ("POST", REVOKE): "revoke", ("POST", WAIT): "wait",
    ("POST", session.MCP): "mcp", ("GET", session.MCP): "mcp", ("DELETE", session.MCP): "mcp",
}
FORM_ROUTES = frozenset({TOKEN, REVOKE, WAIT})          # тело application/x-www-form-urlencoded (RFC 6749)


# --- облачная сторона ---

def _cloud(request: Request) -> oauth.Cloud:
    """Настройка для облачного запроса; запрос не облачный или доступ выключен — 404, как будто адреса нет."""
    cloud = getattr(request.app.state, "cloud", None)
    if not getattr(request.state, "cloud_request", False) or cloud is None or not cloud.serving:
        raise problems.Problem(404, "not_found", "no such address")
    return cloud


async def _db(request: Request, work):
    def run():
        with request.app.state.pool.connection() as conn:
            return work(conn)
    return await anyio.to_thread.run_sync(run)


def resource_metadata(cloud: oauth.Cloud) -> dict:
    return {"resource": cloud.resource, "authorization_servers": [cloud.issuer], "scopes_supported": list(oauth.SCOPES),
            "bearer_methods_supported": ["header"], "resource_name": "amemo"}


async def protected_resource(request: Request) -> JSONResponse:
    return JSONResponse(resource_metadata(_cloud(request)))


async def authorization_server(request: Request) -> JSONResponse:
    cloud = _cloud(request)
    base = cloud.issuer
    return JSONResponse({
        "issuer": base, "authorization_endpoint": base + AUTHORIZE, "token_endpoint": base + TOKEN,
        "registration_endpoint": base + REGISTER, "revocation_endpoint": base + REVOKE,
        "response_types_supported": ["code"], "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"], "token_endpoint_auth_methods_supported": ["none"],
        "revocation_endpoint_auth_methods_supported": ["none"],
        "scopes_supported": [*oauth.SCOPES, oauth.OFFLINE], "client_id_metadata_document_supported": True,
        "authorization_response_iss_parameter_supported": True})


async def instance(request: Request) -> JSONResponse:
    """Метка этой службы: по ней приложение проверяет, что по публичному адресу отвечает именно она."""
    return JSONResponse({"instance": _cloud(request).instance}, headers=NO_STORE)


def _oauth_error(e: oauth.OAuthError) -> JSONResponse:
    return JSONResponse({"error": e.error, "error_description": e.description}, status_code=e.status,
                        headers=NO_STORE)


async def register(request: Request) -> JSONResponse:
    _cloud(request)
    from .http_v1 import _body
    body = await _body(request)
    uris = body.get("redirect_uris")
    first = uris[0] if isinstance(uris, list) and uris and isinstance(uris[0], str) else ""
    # порог — только по адресу возврата. Общего потолка нет: его выбирал бы чужой поток регистраций, и ответ
    # выдавал бы, ждёт ли кто-то сайт. Число строк держит чистка: клиент без запроса входа и без
    # доступа удаляется через CLIENT_TTL (oauth.prune, раз в CLOUD_SWEEP) (повтор ревью NEW-7)
    refused = limited(request, "register", urllib.parse.urlsplit(first).hostname or "-")
    if refused is not None:
        return refused
    try:
        made = await _db(request, lambda conn: oauth.register(conn, body))
    except oauth.OAuthError as e:
        return _oauth_error(e)
    return JSONResponse(made, status_code=201, headers=NO_STORE)


def _single(pairs: list[tuple[str, str]]) -> dict | None:
    """Параметры запроса OAuth: повтор параметра — ошибка (RFC 6749, 3.1)."""
    out: dict[str, str] = {}
    for key, value in pairs:
        if key in out:
            return None
        out[key] = value
    return out


async def authorize(request: Request) -> Response:
    cloud = _cloud(request)
    language = _lang(request)
    params = _single(request.query_params.multi_items())
    if params is None:
        return _page(language, "error", detail=TEXT[language]["repeated"], status=400)
    client_id = params.get("client_id")
    refused = limited(request, "authorize", client_id)
    if refused is not None:
        return refused
    try:
        # документ клиента (CIMD) читается вне соединения с базой: медленный чужой сервер не держит пул службы
        found = await _db(request, lambda conn: (oauth.room(conn), oauth.known_client(conn, client_id))[1])
        if found is None and isinstance(client_id, str) and oauth.is_cimd(client_id) and len(client_id) <= 512:
            try:
                document = await anyio.to_thread.run_sync(oauth.fetch_client, client_id)
            except oauth.Busy as e:
                return _page(language, "error", detail=str(e), status=503)
            if document is not None:
                found = await _db(request, lambda conn: oauth.store_client(conn, client_id, document))
        started = await _db(request, lambda conn: oauth.authorize(conn, params, cloud, found=found))
    except oauth.NoRedirect:
        # закрытое окно, незнакомый клиент, чужой адрес возврата — одна страница: снаружи не узнать, ждёт ли
        # кто-то сайт (повтор ревью NEW-6)
        return _page(language, "refused", status=400)
    except oauth.RedirectError as e:
        return RedirectResponse(oauth.redirect(e.redirect_uri, {"error": e.error, "error_description": e.description,
                                                                "state": e.state, "iss": cloud.issuer}),
                                status_code=303, headers=NO_STORE)
    return _page(language, "waiting", client=started["client_name"],
                 refresh=f"{WAIT}?request={urllib.parse.quote(started['handle'])}")


async def wait(request: Request) -> Response:
    cloud = _cloud(request)
    language = _lang(request)
    handle = request.query_params.get("request")
    refused = limited(request, "wait", oauth.digest(handle) if isinstance(handle, str) else "-")
    if refused is not None:
        return refused
    found = await _db(request, lambda conn: oauth.wait(conn, handle, cloud))
    if found["state"] == "redirect":
        return RedirectResponse(found["location"], status_code=303, headers=NO_STORE)
    if found["state"] == "waiting":
        return _page(language, "waiting", client=found["client_name"],
                     refresh=f"{WAIT}?request={urllib.parse.quote(handle)}")
    if found["state"] == "code":
        return _page(language, "code", client=found["client_name"], handle=handle)
    return _page(language, found["state"], client=found.get("client_name"),
                 status=200 if found["state"] == "done" else 410)


async def wait_code(request: Request) -> Response:
    """Код из приложения, введённый на странице входа: верный — дальше к клиенту (GET этой страницы выдаёт код
    OAuth), неверный — та же форма с числом оставшихся попыток."""
    _cloud(request)
    language = _lang(request)
    form = await _form(request)
    handle = (form or {}).get("request")
    refused = limited(request, "wait", oauth.digest(handle) if isinstance(handle, str) else "-")
    if refused is not None:
        return refused
    done = await _db(request, lambda conn: oauth.confirm(conn, handle, (form or {}).get("code")))
    if done["state"] in ("granted", "denied"):
        return RedirectResponse(f"{WAIT}?request={urllib.parse.quote(handle)}", status_code=303, headers=NO_STORE)
    if done["state"] == "retry":
        return _page(language, "code", handle=handle, detail=TEXT[language]["code_wrong"].format(left=done["left"]),
                     status=400)
    return _page(language, "unknown", status=410)


async def _form(request: Request) -> dict | None:
    media = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media != "application/x-www-form-urlencoded":
        raise problems.Problem(415, "unsupported_media_type", "application/x-www-form-urlencoded is required")
    raw = b""
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > FORM_LIMIT:
            raise problems.Problem(413, "too_large", "the form is too large")
    try:
        pairs = urllib.parse.parse_qsl(raw.decode("ascii"), keep_blank_values=True, strict_parsing=False)
    except UnicodeDecodeError:
        return None
    return _single(pairs)


async def token(request: Request) -> JSONResponse:
    cloud = _cloud(request)
    form = await _form(request)
    if form is None:
        return _oauth_error(oauth.OAuthError("invalid_request", "a parameter is repeated or not ASCII"))
    # считаются только отказы: client_id документа клиента — открытый адрес, и чужие удачные запросы не должны
    # отнимать у настоящего клиента его обновления (повтор ревью, N6)
    # отказы — по client_id и адресу источника за туннелем, если он известен (client_id документа клиента —
    # открытый адрес); живое обновление или код порог не останавливает никогда (повтор ревью NEW-3)
    client_id = form.get("client_id") if isinstance(form.get("client_id"), str) and form.get("client_id") else "-"
    key = f"{client_id[:400]}|{_source(request)}"
    limiter = request.app.state.cloud_limits["token"]
    wait = limiter.blocked(key)
    if wait is not None and await _db(request, lambda conn: oauth.live_secret(conn, form)):
        wait = None
    if wait is not None:
        return problems.response(429, "too_many_requests", f"too many failed token requests from this client: try "
                                 f"again in {wait} s", headers={"Retry-After": str(wait)})
    try:
        issued = await _db(request, lambda conn: oauth.token(conn, form, cloud))
    except oauth.OAuthError as e:
        limiter.hit(key)
        return _oauth_error(e)
    return JSONResponse(issued, headers=NO_STORE)


async def revoke(request: Request) -> Response:
    _cloud(request)
    form = await _form(request)
    if form is None:
        return _oauth_error(oauth.OAuthError("invalid_request", "a parameter is repeated or not ASCII"))
    await _db(request, lambda conn: oauth.revoke_token(conn, form.get("token")))
    return Response(status_code=200, headers=NO_STORE)


def challenge(cloud: oauth.Cloud | None, *, invalid: bool) -> str:
    """WWW-Authenticate ответа 401 у /mcp: где описание ресурса и какой объём просить (MCP: SHOULD scope). Названы
    оба: клиент просит ровно то, что названо здесь, а сколько дать — решает человек."""
    parts = ['Bearer realm="amemo"']
    if invalid:
        parts.append('error="invalid_token"')
    if cloud is not None and cloud.public_url:
        parts.append(f'resource_metadata="{cloud.public_url}{PRM_MCP}"')
    parts.append(f'scope="{" ".join(oauth.SCOPES)}"')
    return ", ".join(parts)


# --- страницы входа ---

TEXT = {
    "ru": {"title": "Вход в amemo", "client": "Приложение", "app": "приложение",
           "steps": ("Откройте amemo на компьютере: «Настройки → Приложения».",
                     "Нажмите «Посмотреть», затем «Разрешить».",
                     "Введите здесь код, который покажет amemo."),
           "keep": "Не закрывайте эту страницу. Она обновится сама.",
           "code_prompt": "Введите код, который показывает amemo на вашем компьютере.",
           "enter": "Войти", "code_wrong": "Код не подошёл. Осталось попыток: {left}.",
           "refused": "Вход не начат. Начните его в amemo на компьютере: «Настройки → Приложения».",
           "done": "Вход завершён. Эту страницу можно закрыть.",
           "expired": "Время вышло. Вернитесь в {client} и начните вход снова.",
           "unknown": "Запрос входа не найден. Начните вход снова.", "error": "Вход невозможен.",
           "repeated": "Параметр запроса повторяется."},
    "en": {"title": "Sign in to amemo", "client": "App", "app": "the app",
           "steps": ("Open amemo on your computer: “Settings → Apps”.",
                     "Press “Look”, then “Allow”.",
                     "Type here the code that amemo shows."),
           "keep": "Keep this page open. It updates itself.",
           "code_prompt": "Type the code that amemo shows on your computer.",
           "enter": "Sign in", "code_wrong": "The code is wrong. Tries left: {left}.",
           "refused": "The sign-in did not start. Start it in amemo on your computer: “Settings → Apps”.",
           "done": "Sign-in is complete. You can close this page.",
           "expired": "Time is up. Go back to {client} and start the sign-in again.",
           "unknown": "The sign-in request is not found. Start the sign-in again.",
           "error": "Sign-in is not possible.", "repeated": "A request parameter is repeated."},
}


def _lang(request: Request) -> str:
    chosen = lang.from_header(request.headers.get("accept-language"))
    return chosen if chosen in TEXT else "ru"


# цвета, шрифты и углы — те же, что у окон программы (web/src/styles/theme.css); на телефоне карточка — вся страница
STYLE = (
    ":root{color-scheme:light dark;--bg:#faf9f6;--card:#fff;--fg:#302f2b;--muted:#6d6a64;--line:#d7d4cb;"
    "--field:#f3f2ee;--press:oklch(22% .012 265);--ink:oklch(98.5% .003 265);--focus:oklch(56% .19 255);"
    "--bad:#b3392b;--bad-ink:#fff}"
    "@media (prefers-color-scheme:dark){:root{--bg:#1b1b1a;--card:#252523;--fg:#eeede9;--muted:#aaa8a1;--line:#484744;"
    "--field:#343431;--press:oklch(95% .005 265);--ink:oklch(16% .01 265);--focus:oklch(72% .14 255);"
    "--bad:#ef8a7d;--bad-ink:#1b1b1a}}"
    "*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:1rem/1.5 'Segoe UI',system-ui,"
    "-apple-system,Roboto,'Noto Sans','Helvetica Neue',Arial,sans-serif}"
    "main{width:min(27rem,100%);margin:12vh auto;padding:24px;background:var(--card);border:1px solid var(--line);"
    "border-radius:14px}h1{font-size:1.25rem;line-height:1.25;font-weight:600;margin:0 0 20px}"
    ".brand{font:600 1.5rem/1 Georgia,'Times New Roman',serif;letter-spacing:-.05em}"
    "p{margin:0;text-wrap:pretty}.muted{color:var(--muted);font-size:.875rem}"
    "dl{display:flex;justify-content:space-between;gap:16px;margin:0 0 16px;padding:0 0 12px;"
    "border-bottom:1px solid var(--line)}dt{color:var(--muted)}dd{margin:0;font-weight:600;overflow-wrap:anywhere}"
    "ol{margin:0 0 16px;padding-left:1.5rem}li{margin:0 0 8px;text-wrap:pretty}"
    "form{display:flex;flex-direction:column;gap:12px}"
    "input.code{width:100%;height:3rem;padding:0 12px;border:1px solid var(--line);border-radius:.5rem;"
    "background:var(--field);color:inherit;font:600 1.375rem/1 'Cascadia Mono',ui-monospace,'SF Mono','Roboto Mono',"
    "Menlo,Consolas,monospace;letter-spacing:.12em;text-align:center;text-transform:uppercase}"
    "button{height:2.75rem;border:0;border-radius:.5rem;background:var(--press);color:var(--ink);font:inherit;"
    "font-weight:600;cursor:pointer}:is(input,button):focus-visible{outline:2px solid var(--focus);outline-offset:1px}"
    ".bad{display:flex;align-items:center;gap:8px;color:var(--bad)}.bad i{flex:none;width:1.125rem;height:1.125rem;"
    "border-radius:50%;background:var(--bad);color:var(--bad-ink);font-size:.8125rem;line-height:1.125rem;"
    "font-weight:600;font-style:normal;text-align:center}"
    "@media (max-width:480px){body{background:var(--card)}main{margin:0;padding:32px 16px;border:0}}"
)


def _page(language: str, kind: str, *, client: str | None = None, handle: str | None = None,
          refresh: str | None = None, detail: str | None = None, status: int = 200) -> HTMLResponse:
    t = TEXT[language]
    e = html.escape
    body = [f"<h1>{e(t['title']).replace('amemo', '<span class=brand>amemo</span>')}</h1>"]
    if kind == "waiting":
        # что нажать сейчас и куда пойдёт код: человек видит дорогу целиком, прежде чем уйти с этой страницы
        body += [f"<dl><dt>{e(t['client'])}</dt><dd>{e(client or '')}</dd></dl>",
                 f"<ol>{''.join(f'<li>{e(step)}</li>' for step in t['steps']).replace(' →', '&nbsp;→')}</ol>",
                 f"<p class=muted>{e(t['keep'])}</p>"]
    elif kind == "code":
        wrong = f'<p class=bad id=wrong role=alert><i aria-hidden=true>!</i>{e(detail)}</p>' if detail else ""
        body.append(f'<form method="post" action="{WAIT}">'
                    f'<input type="hidden" name="request" value="{e(handle or "")}">'
                    f'<label for=code>{e(t["code_prompt"])}</label>'
                    f'<input id=code name=code class=code autocomplete=off inputmode=text '
                    f'maxlength=9 required autofocus{" aria-describedby=wrong" if wrong else ""}>{wrong}'
                    f'<button type=submit>{e(t["enter"])}</button></form>')
    else:
        body.append(f"<p>{e(t.get(kind, t['error']).format(client=client or t['app']))}</p>")
        if detail:
            body.append(f"<p class=muted>{e(detail)}</p>")
    meta = f'<meta http-equiv="refresh" content="3;url={e(refresh)}">' if refresh else ""
    page = (f'<!doctype html><html lang="{language}"><head><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width, initial-scale=1">{meta}<title>{e(t["title"])}</title>'
            f"<style>{STYLE}</style></head><body><main>{''.join(body)}</main></body></html>")
    return HTMLResponse(page, status_code=status, headers=PAGE_HEADERS)


# --- сторона приложения ---

def _utcnow():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc)


def available(request: Request) -> oauth.Cloud:
    """Доступ из облака есть только у личной службы на этой машине; иначе 404 (мастер прячет шаг). Облачному
    запросу эти адреса не отвечают никогда."""
    cloud = getattr(request.app.state, "cloud", None)
    if cloud is None or getattr(request.state, "cloud_request", False):
        raise problems.Problem(404, "not_found", "cloud access is not available on this service")
    return cloud


def status_body(request: Request, cloud: oauth.Cloud, grants: int) -> dict:
    """Состояние по договорённости с экраном «Приложения»: off | starting | needs_sign_in | needs_approval | on |
    error. starting, needs_sign_in и needs_approval даёт помощник публичного адреса (gate.py), action_url — его
    ссылка для человека, detail — что держит ожидание. Выключено после отказа — detail: причина одной фразой (откат,
    аудит G4)."""
    return state_of(request.app, cloud, grants)


def state_of(app, cloud: oauth.Cloud, grants: int = 0) -> dict:
    """То же состояние без запроса: по нему и строки сайтов в «Приложениях» (http_connections)."""
    listener = getattr(app.state, "cloud_listener", None)
    listening = listener.listening if listener is not None else None
    helper = getattr(app.state, "gate", None)
    address = cloud.public_url
    own = address is not None and (helper is None or address != helper.known_address)
    body = {"enabled": cloud.enabled, "state": "off", "address": address,
            "connector_url": cloud.resource if address else None, "action_url": None, "detail": None,
            "grants": grants,
            # облачный порт этой службы (AMEMO_CLOUD_PORT): туда ведёт туннель, подсказка у адреса называет его
            "cloud_port": app.state.settings.cloud_port,
            "window_until": cloud.window_until.isoformat() if cloud.window_until and cloud.window_until > _utcnow()
            else None,
            "one_button": bool(helper is not None and helper.shipped), "own_address": own}
    if not cloud.enabled:
        body["detail"] = getattr(app.state, "cloud_failure", None)
        return body
    running = helper is not None and helper.status.state in ("starting", "needs_sign_in", "needs_approval")
    if listening is False:
        body.update(state="error", detail=f"the cloud port {app.state.settings.cloud_port} is busy: "
                                          "free it and restart amemo")
    elif running:
        body.update(state=helper.status.state, action_url=helper.status.url, detail=helper.status.detail)
    elif not own and helper is not None:
        # адрес помощника: помощник сказал ready (узел, Funnel, сертификат), и проверка снаружи прошла или её окно
        # кончилось (тогда «on» с заметкой) — новое имя появляется в DNS за минуты (recheck N4). Адрес, уже
        # прошедший проверку раньше, — «on» сразу и после перезапуска (recheck NEW-1); адрес, для которого окно
        # уже кончилось без ответа (с этого компьютера проверка не проходит), — «on» сразу с той же заметкой
        # (recheck C1). Итог хранится с адресом (check_ok: true — прошла, false — окно кончилось) и сбрасывается при
        # новом адресе; проверка идёт дальше в фоне. Отката по проверке нет никогда
        if helper.status.state == "ready" and address is not None and address == helper.status.address:
            if getattr(app.state, "gate_checked_done", False):
                body.update(state="on", detail=getattr(app.state, "gate_note", None))
            elif cloud.check_ok is not None:
                body.update(state="on", detail=None if cloud.check_ok else NOT_FROM_HERE)
            else:
                body.update(state="starting", detail=CHECKING)
        elif getattr(app.state, "gate_problem", None) and not helper.running:
            body.update(state="error", detail=app.state.gate_problem)
        elif address is None and not getattr(app.state, "gate_wanted", False):
            body.update(state="error", detail="no public address yet")
        else:
            # и между шагами помощника (адрес готов, но ещё не записан; отказ ещё не разобран): следующий шаг sync()
            # скажет итог, а «укажите адрес» здесь было бы неправдой
            body.update(state="starting")
    elif address is None:
        body.update(state="error", detail="no public address yet")
    elif address not in getattr(app.state, "own_checked", ()):
        # итог проверки из базы, а в этом запуске адрес ещё не ответил и окно не кончилось (сменилась папка
        # состояния, пропал address.json, сеть после включения ещё не поднялась): «проверяем», пока recheck_own
        # не решит (recheck M3)
        body.update(state="starting", detail=CHECKING)
    elif cloud.check_ok:
        body.update(state="on")
    elif cloud.check_ok is None:
        body.update(state="error", detail="the address is not checked yet")
    else:
        body.update(state="error", detail="the address does not answer as this amemo")
    return body


async def _status(request: Request, work=None) -> JSONResponse:
    """Изменить настройку (work(conn) → Cloud) и ответить состоянием; кэш настройки службы — сразу новый."""
    def run():
        with request.app.state.pool.connection() as conn:
            cloud = work(conn) if work is not None else oauth.state(conn)
            return cloud, sum(g["kind"] == "sign_in" for g in oauth.grants(conn))
    cloud, grants = await anyio.to_thread.run_sync(run)
    request.app.state.cloud = cloud
    return JSONResponse(status_body(request, cloud, grants), headers=NO_STORE)


async def _checked(request: Request) -> JSONResponse:
    """Проверить адрес (запрос наружу — без соединения пула) и записать итог."""
    cloud = request.app.state.cloud
    if cloud.enabled and cloud.public_url:
        ok, _ = await anyio.to_thread.run_sync(lambda: oauth.check_address(cloud))
        # итог — только тому адресу, который проверяли: пока шла проверка, адрес могли сменить (recheck M2)
        _checked_here(request.app, cloud.public_url, passed=ok)
        return await _status(request, lambda conn: oauth.record_check(conn, ok, address=cloud.public_url))
    return await _status(request)


async def get_status(request: Request) -> JSONResponse:
    available(request)
    await sync(request.app)
    return await _status(request)


CHECK_AFTER = object()          # ответ обработчика под замком: «проверить адрес снаружи после замка»


def _serialised(handler):
    """Открыть, закрыть и «Свой адрес» — по одному: Escape во время «Принять» шлёт /stop, пока /start ещё
    запускает помощник; без общего замка служба могла остаться с работающим помощником при выключенном доступе
    (recheck F2)."""
    async def run(request: Request) -> JSONResponse:
        lock = getattr(request.app.state, "access_lock", None)
        if lock is None:                             # на цикле событий: между проверкой и записью ожидания нет
            lock = request.app.state.access_lock = anyio.Lock()
        async with lock:
            answer = await handler(request)
        # проверка адреса снаружи (до 10 с) — уже без замка: закрыть доступ можно сразу (recheck M1); итог пишется
        # только для проверенного адреса, а закрытый за это время доступ не проверяется
        return await _checked(request) if answer is CHECK_AFTER else answer
    run.__name__, run.__doc__ = handler.__name__, handler.__doc__
    return run


@_serialised
async def start(request: Request) -> JSONResponse | object:
    """Открыть адрес в интернете. Свой адрес человека — включить и проверить его. Иначе — запустить помощник
    публичного адреса; не вышло — доступ остаётся выключенным, причина в detail (не включено без адреса, G4)."""
    cloud = available(request)
    session.person_only(request, "opening amemo to apps on the internet")
    app = request.app
    app.state.cloud_failure = None
    settings = app.state.settings
    if settings.cloud_port is None:
        return await _refuse(request, "the cloud port is off (AMEMO_CLOUD_PORT=off)")
    listener = getattr(app.state, "cloud_listener", None)
    if listener is not None:
        await listener.ensure()
        if listener.listening is False:
            return await _refuse(request, _port_busy(app))
    helper = getattr(app.state, "gate", None)
    if cloud.public_url is not None and (helper is None or cloud.public_url != helper.known_address):
        await _status(request, lambda conn: oauth.configure(conn, enabled=True))
        return CHECK_AFTER
    if helper is None or not helper.shipped:
        return await _refuse(request, gate.NOT_SHIPPED)
    if not _port_ours(app):                       # помощник публикует только порт, который держит эта служба
        return await _refuse(request, _port_busy(app))
    # пока нажатие не записано, sync() не трогает помощник: его быстрый отказ иначе прочитан при «выключено» и
    # потерян, а доступ остаётся включённым без помощника (ревью R17)
    app.state.gate_starting = True
    try:
        try:
            await anyio.to_thread.run_sync(lambda: helper.start(settings.cloud_port, settings.port))
        except gate.GateError as e:
            return await _refuse(request, str(e))
        app.state.gate_wanted, app.state.gate_started = True, anyio.current_time()
        app.state.gate_since, app.state.gate_checked_done, app.state.gate_note = None, False, None
        app.state.gate_attempts, app.state.gate_retry_at, app.state.gate_problem = 0, 0.0, None
        app.state.gate_ever_ready = False
        await _status(request, lambda conn: oauth.configure(conn, enabled=True))
    finally:
        app.state.gate_starting = False
    await sync(app)
    return await _status(request)


async def _refuse(request: Request, reason: str) -> JSONResponse:
    """Доступ не включается: выключить (если был включён), запомнить причину для состояния, ответить им."""
    log.warning("cloud access stays off: %s", reason)
    request.app.state.cloud_failure = reason
    request.app.state.gate_wanted = False
    return await _status(request, lambda conn: oauth.configure(conn, enabled=False))


@_serialised
async def stop(request: Request) -> JSONResponse:
    available(request)
    session.person_only(request, "closing amemo to apps on the internet")
    request.app.state.cloud_failure = None
    request.app.state.gate_wanted = False
    request.app.state.gate_problem = None
    helper = getattr(request.app.state, "gate", None)
    if helper is not None:
        await anyio.to_thread.run_sync(helper.stop)
    # облачный порт остаётся занятым этой службой до её остановки и отвечает 404: туннель человека может ещё вести
    # на него, и занять порт чужой программе (второй службе, серверу разработки) нельзя (ревью P3)
    return await _status(request, lambda conn: oauth.configure(conn, enabled=False))


@_serialised
async def set_address(request: Request) -> JSONResponse | object:
    """«Свой адрес»: адрес человека заменяет помощник (тот останавливается). Стёрт при включённом доступе —
    доступ выключается: без адреса включённым он не остаётся (G4)."""
    available(request)
    session.person_only(request, "changing the public address of amemo")
    from .http_v1 import _body
    body = await _body(request)
    value = body.get("address")
    if value is not None and not isinstance(value, str):
        raise problems.Problem(400, "bad_request", "address: a string or null")
    if value:
        try:
            oauth.public_url(value)                  # неверный адрес — 400 до того, как что-то остановлено
        except oauth.CloudError as e:
            raise problems.Problem(400, "bad_address", str(e)) from None
    request.app.state.gate_wanted = False
    request.app.state.gate_problem = None
    helper = getattr(request.app.state, "gate", None)
    if helper is not None:
        await anyio.to_thread.run_sync(helper.stop)
    request.app.state.cloud_failure = None
    if value:
        await _status(request, lambda conn: oauth.configure(conn, address=value))
    else:
        await _status(request, lambda conn: oauth.configure(conn, clear_address=True, enabled=False))
    return CHECK_AFTER


# --- помощник публичного адреса (gate.py) ---

CHECK_WINDOW = 600.0    # с: новое имя *.ts.net появляется в DNS за минуты; не ответило за это время — заметка
CHECK_EVERY = 10.0      # с между проверками адреса снаружи, пока он не ответил
CHECKING = "checking the address from the internet"
NOT_FROM_HERE = "the address could not be checked from this computer: apps can still reach it"
WATCH_EVERY = 2.0       # с между шагами наблюдения за помощником
PORT_RETRY = 30.0       # с между попытками снова занять облачный порт, пока его держит другая программа
PENDING_LIMIT = 1800.0  # с: вход и разрешение в Tailscale после нажатия; не закончены за это время — откат (ревью R15)
ISSUE_LIMIT = 900.0     # с сверх того, когда человек своё сделал: сертификат выпускается, об отказе помощник скажет сам
NOT_FINISHED = "the sign-in to Tailscale was not finished"
BACKOFF = (5.0, 15.0, 60.0, 300.0)   # с до новой попытки запустить помощник после сбоя, который может пройти сам


def _retry_later(app, reason: str) -> None:
    """Помощник не работает, но может заработать: доступ остаётся включённым, состояние честно называет причину,
    sync() запускает его снова не раньше gate_retry_at (BACKOFF растёт с каждой попыткой, ready его сбрасывает)."""
    app.state.gate_problem = reason
    log.warning("public address helper: %s; trying again later", reason)


async def _launch(app, helper) -> None:
    """Запустить нужный помощник (нажатие уже было): окончательный отказ — откат, временный — попытка позже."""
    settings = app.state.settings
    attempts = app.state.gate_attempts
    app.state.gate_attempts = attempts + 1
    app.state.gate_retry_at = anyio.current_time() + BACKOFF[min(attempts, len(BACKOFF) - 1)]
    try:
        await anyio.to_thread.run_sync(lambda: helper.start(settings.cloud_port, settings.port))
    except gate.GateError as e:
        if e.retry:
            _retry_later(app, str(e))
        else:
            await _rollback(app, str(e))
        return
    except Exception as e:                                  # noqa: BLE001 — старт службы не падает из-за помощника
        _retry_later(app, f"{gate.PREPARE}: {type(e).__name__}")
        return
    app.state.gate_problem = None


def _port_ours(app) -> bool:
    """Облачный порт держит эта служба (CloudListener поднят): только тогда помощник может вести на него. Чужая
    программа на этом порту наружу не попадает — ни после нажатия, ни после перезапуска (ревью R12, R38)."""
    listener = getattr(app.state, "cloud_listener", None)
    return listener is not None and listener.listening is True


def _port_busy(app) -> str:
    return f"the cloud port {app.state.settings.cloud_port} is busy: free it and restart amemo"


async def _hold_port(app, helper) -> bool:
    """Порт не наш — помощник остановлен; пока доступ включён и помощник нужен, порт пробуем занять снова (раз в
    PORT_RETRY): освободился — адрес возвращается сам. True — порт наш."""
    if _port_ours(app):
        return True
    if helper.running:
        log.warning("the cloud port is not held by this amemo: the public address helper is stopped")
        await anyio.to_thread.run_sync(helper.stop)
    listener = getattr(app.state, "cloud_listener", None)
    cloud = app.state.cloud
    if listener is None or not cloud.enabled or not app.state.gate_wanted:
        return False
    now = anyio.current_time()
    if now - app.state.port_tried < PORT_RETRY:
        return False
    app.state.port_tried = now
    await listener.ensure()
    return _port_ours(app)


def _wait_ended(status: gate.Status, waited: float) -> str | None:
    """Причина, если помощник ждёт дольше отведённого (waited — с от нажатия), иначе None: человек закрыл страницу
    или нет сети — не ждать вечно с иконкой. Помощник назвал, что держит ожидание, — причина эта. Его догадка о
    правилах Tailscale — подсказка только на время ожидания: после него вход не закончен и кнопку нажимают снова."""
    if status.state not in ("starting", "needs_sign_in", "needs_approval"):
        return None
    issuing = status.state == "starting" and status.detail is None
    if waited <= PENDING_LIMIT + (ISSUE_LIMIT if issuing else 0.0):
        return None
    if status.detail is None or gate.POLICY_GUESS in status.detail:
        return NOT_FINISHED
    return status.detail


async def sync(app) -> None:
    """Шаг помощника: отказ до первого адреса — выключить доступ с причиной; адрес готов — записать его и проверить
    снаружи (GET <адрес>/oauth/instance через публичное имя). «on» — когда проверка прошла (итог хранится с
    адресом) или кончилось окно CHECK_WINDOW (тогда с заметкой); по проверке отката нет никогда."""
    helper, cloud = getattr(app.state, "gate", None), getattr(app.state, "cloud", None)
    if helper is None or cloud is None or getattr(app.state, "closing", False):
        return                                   # служба останавливается: выход помощника — не отказ (ревью R39)
    if getattr(app.state, "gate_starting", False):
        return                                   # нажатие ещё записывается: start() сам вызовет sync() после
    lock = app.state.gate_lock
    if lock.locked():
        return
    async with lock:
        if not await _hold_port(app, helper):
            return
        # замок помощника держит start() (хэш, копия, запуск — секунды на Windows): ждать его не на цикле (R21)
        failure = await anyio.to_thread.run_sync(helper.forget_failure)
        if failure is not None:
            if not cloud.enabled:
                return
            # адрес уже работал и пропал (узел вышел из сети, ключ истёк, помощник упал): сказать честно и
            # запустить снова с паузой; отказ до первого адреса после нажатия — откат с причиной (ревью R20, R41)
            if app.state.gate_wanted and (failure.kind == "lost" or (failure.kind == "exit"
                                                                       and app.state.gate_ever_ready)):
                _retry_later(app, gate.LOST)
            else:
                await _rollback(app, failure.detail or gate.STOPPED)
            return
        cloud = app.state.cloud
        if cloud.enabled and app.state.gate_wanted and not app.state.gate_ever_ready:
            ended = _wait_ended(helper.status, anyio.current_time() - app.state.gate_started)
            if ended is not None:
                await _rollback(app, ended)
                return
        if cloud.enabled and app.state.gate_wanted and helper.status.state == "idle" and not helper.running:
            if anyio.current_time() >= app.state.gate_retry_at:
                await _launch(app, helper)
            return
        if not cloud.enabled or helper.status.state != "ready":
            return
        address = helper.status.address
        app.state.gate_ever_ready, app.state.gate_attempts, app.state.gate_problem = True, 0, None
        if cloud.public_url != address:
            try:
                cloud = await _app_db(app, lambda conn: oauth.configure(conn, address=address))
            except oauth.CloudError:
                await _rollback(app, "the public address helper gave a wrong address")
                return
            app.state.cloud = cloud
            app.state.gate_since, app.state.gate_checked_done, app.state.gate_note = None, False, None
        # проверка снаружи с этого компьютера может не пройти, если на нём уже есть Tailscale (имя ведёт в сеть
        # Tailscale, а слушатель Funnel ей не отвечает): тогда по окончании окна — «on» с заметкой, не откат
        if app.state.gate_checked_done:
            return
        now = anyio.current_time()
        if app.state.gate_since is None:
            app.state.gate_since = now
        elif now - app.state.gate_checked < CHECK_EVERY:
            return
        app.state.gate_checked = now
        ok, _ = await anyio.to_thread.run_sync(lambda: oauth.check_address(cloud))
        if helper.status.address != address or not app.state.cloud.enabled:
            return                                   # пока шла проверка, адрес сменился или доступ закрыли (R18)
        if ok:
            app.state.gate_checked_done, app.state.gate_note = True, None
            if not app.state.cloud.check_ok:             # запомнить с адресом: после перезапуска — «on» сразу
                app.state.cloud = await _app_db(app, lambda conn: oauth.record_check(conn, True, address=address))
        elif now - app.state.gate_since > CHECK_WINDOW:
            app.state.gate_checked_done, app.state.gate_note = True, NOT_FROM_HERE
            if app.state.cloud.check_ok is None:        # окно кончилось для этого адреса: при следующем старте не ждать
                app.state.cloud = await _app_db(app, lambda conn: oauth.record_check(conn, False, address=address))


async def _rollback(app, reason: str) -> None:
    log.warning("cloud access is switched off: %s", reason)
    app.state.gate_wanted = False
    app.state.gate_problem = None
    helper = getattr(app.state, "gate", None)
    if helper is not None:
        await anyio.to_thread.run_sync(helper.stop)
    app.state.cloud_failure = reason
    app.state.cloud = await _app_db(app, lambda conn: oauth.configure(conn, enabled=False))


async def _app_db(app, work):
    def run():
        with app.state.pool.connection() as conn:
            return work(conn)
    return await anyio.to_thread.run_sync(run)


async def resume(app) -> None:
    """Старт службы: доступ включён человеком раньше и адрес дал помощник — помощник снова запускается (без нового
    нажатия не включается ничего). Включён без адреса и без помощника (след старой версии, G4) — выключить."""
    helper, cloud = getattr(app.state, "gate", None), getattr(app.state, "cloud", None)
    if cloud is None or not cloud.enabled:
        return
    own = cloud.public_url is not None and (helper is None or cloud.public_url != helper.known_address)
    if own:
        return
    settings = app.state.settings
    if helper is None or not helper.shipped:
        reason = gate.NOT_SHIPPED
    elif settings.cloud_port is None:
        reason = "the cloud port is off (AMEMO_CLOUD_PORT=off)"
    elif cloud.public_url is None:
        # помощник так и не дал адреса (вход не закончен): после перезапуска не просить войти снова (ревью R15)
        reason = NOT_FINISHED
    elif not _port_ours(app):
        # порт держит другая программа: помощник не запускается; доступ остаётся включённым, состояние говорит,
        # что порт занят, а sync() пробует занять его снова — освободился, адрес возвращается сам
        app.state.gate_wanted = True
        app.state.gate_ever_ready = True
        log.warning("%s: the public address waits for it", _port_busy(app))
        return
    else:
        app.state.gate_wanted = True
        app.state.gate_ever_ready = True              # адрес помощника уже работал до перезапуска
        await _launch(app, helper)          # ни одна ошибка помощника не останавливает старт службы (ревью R16, R29)
        return
    await _rollback(app, reason)


OWN_RETRY = 300.0       # с между проверками своего адреса, который не ответил за CHECK_WINDOW, пока доступ включён


def _own(app, name: str, empty):
    found = getattr(app.state, name, None)
    if found is None:
        found = empty()
        setattr(app.state, name, found)
    return found


def _checked_here(app, address: str, *, passed: bool = False) -> None:
    """Итог для этого адреса в этом запуске службы решён (показывать сохранённый check_ok); passed — адрес
    ответил, фоновые проверки больше не нужны."""
    _own(app, "own_checked", set).add(address)
    if passed:
        _own(app, "own_passed", set).add(address)


def forget_own_checks(app) -> None:
    """Новый запуск службы: ни один свой адрес ещё не проверен (тесты имитируют перезапуск)."""
    app.state.own_checked, app.state.own_passed, app.state.own_since, app.state.own_last = set(), set(), {}, {}


async def recheck_own(app) -> None:
    """Свой адрес человека (или адрес помощника без address.json) включён, а в этом запуске ещё не ответил:
    итог в базе мог остаться от другого запуска (recheck M3), а сеть после включения компьютера появляется не
    сразу. Первые CHECK_WINDOW — проверка каждые CHECK_EVERY, состояние «starting», «не отвечает» не записывается;
    потом — записать «не отвечает» и проверять раз в OWN_RETRY, пока доступ включён: ответил — «on» сам, без
    нажатия. Ответивший адрес в этом запуске больше не проверяется."""
    cloud, helper = getattr(app.state, "cloud", None), getattr(app.state, "gate", None)
    if cloud is None or not cloud.enabled or cloud.public_url is None:
        return
    address = cloud.public_url
    if helper is not None and address == helper.known_address:
        return                                       # адрес помощника: его проверяет sync()
    if address in _own(app, "own_passed", set):
        return
    now = anyio.current_time()
    since = _own(app, "own_since", dict).setdefault(address, now)
    last = _own(app, "own_last", dict).get(address)
    within = now - since <= CHECK_WINDOW
    # the slow pace only after «does not answer» is stored: the first check past the window decides at once
    settled = address in _own(app, "own_checked", set)
    if last is not None and now - last < (OWN_RETRY if settled and not within else CHECK_EVERY):
        return
    app.state.own_last[address] = now
    ok, _ = await anyio.to_thread.run_sync(lambda: oauth.check_address(cloud))
    latest = app.state.cloud
    if not latest.enabled or latest.public_url != address:
        return                                       # пока шла проверка, доступ закрыли или адрес сменили
    if ok:
        _checked_here(app, address, passed=True)
        if latest.check_ok is not True:
            app.state.cloud = await _app_db(app, lambda conn: oauth.record_check(conn, True, address=address))
    elif not within:
        _checked_here(app, address)
        if latest.check_ok is not False:
            app.state.cloud = await _app_db(app, lambda conn: oauth.record_check(conn, False, address=address))


async def _every(app, step) -> None:
    while True:
        try:
            await step(app)
        except Exception as e:                            # noqa: BLE001
            log.warning("public address step failed: %s", type(e).__name__)
        await anyio.sleep(WATCH_EVERY)


async def watch(app) -> None:
    """Фоновое наблюдение (lifespan службы): помощник и свой адрес — отдельными циклами, проверка своего адреса
    (до 10 с) не задерживает шаг помощника; сбой шага не роняет службу."""
    async with anyio.create_task_group() as tasks:
        tasks.start_soon(_every, app, sync)
        tasks.start_soon(_every, app, recheck_own)


async def open_window(request: Request) -> JSONResponse:
    """Человек пошёл подключать сайт: WINDOW минут входы попадают в список ожидания; первое одобрение окно закрывает."""
    available(request)
    session.person_only(request, "letting an app start a sign-in")
    return await _status(request, oauth.open_window)


async def check(request: Request) -> JSONResponse:
    available(request)
    session.person_only(request, "checking the public address of amemo")
    return await _checked(request)


async def list_requests(request: Request) -> JSONResponse:
    """Кто просит доступ; rights — что получит вошедший, если человек ничего не меняет: права в каждом кристалле, в
    том же виде, что и у выданного доступа (rights.listing). Их же показывает окно нового ключа."""
    available(request)
    owner = request.app.state.settings.agent
    def both(conn):
        return {"requests": oauth.waiting(conn), "rights": rights.proposal(conn, owner)}
    return JSONResponse(await _db(request, both), headers=NO_STORE)


def _chosen(body: dict) -> dict:
    """own, cloud и crystals из тела — права, как они стояли на экране (oauth.given)."""
    found = {k: body[k] for k in ("own", "cloud", "crystals") if k in body}
    if any(found.get(sort, "deny") not in rights.MODES for sort in rights.SORTS) \
            or not isinstance(found.get("crystals", {}), dict):
        raise problems.Problem(400, "bad_request", "own and cloud: deny, read or service; crystals: each crystal id "
                               "with its right")
    return found


async def decide(request: Request) -> JSONResponse:
    available(request)
    session.person_only(request, "letting an app in")
    from .http_v1 import _body
    body = await _body(request)
    decision, chosen = body.get("decision"), _chosen(body)
    if decision not in ("approve", "deny") or body.keys() - chosen.keys() != {"decision"}:
        raise problems.Problem(400, "bad_request", "decision: approve or deny; with approve — own, cloud and crystals")
    try:
        done = await _db(request, lambda conn: oauth.decide(conn, request.path_params["id"],
                                                            approve=decision == "approve", **chosen))
    except oauth.TooOld as e:
        raise problems.Problem(409, "too_old", str(e)) from None
    except ValueError as e:
        raise problems.Problem(400, "bad_crystals", str(e)) from None
    except LookupError as e:
        raise problems.Problem(404, "not_found", str(e)) from None
    return JSONResponse(done)


async def list_grants(request: Request) -> JSONResponse:
    """Действующие доступы и ключи; restored — выключенные восстановлением копии, ждут человека."""
    available(request)
    def both(conn):
        return {"grants": oauth.grants(conn), "restored": oauth.switched_off(conn)}
    return JSONResponse(await _db(request, both), headers=NO_STORE)


KEY_FIELDS = {"name": str, "outside": bool, "replaces": str}


async def create_key(request: Request) -> JSONResponse:
    """Сделать ключ доступа для любого приложения. Ключ — только в этом ответе: в базе его sha256, в списке доступов
    последние 4 знака. Открыт ли адрес в интернете, неважно; address — куда приложению обращаться (у ключа для
    интернета — null, пока адреса нет), texts — готовые настройки с ним и с ключом."""
    cloud = available(request)
    session.person_only(request, "making an access key")
    from .http_v1 import _body
    body = await _body(request)
    chosen = _chosen(body)
    rest = body.keys() - chosen.keys()
    if rest - KEY_FIELDS.keys() or any(not isinstance(body[k], KEY_FIELDS[k]) for k in rest):
        raise problems.Problem(400, "bad_request", "name: text; outside: true or false; own, cloud and crystals: the "
                               "rights; replaces: the id of a key switched off by a restore")
    fields = {**body, **({"replaces": _uuid(body["replaces"])} if "replaces" in body else {})}
    try:
        grant, key = await _db(request, lambda conn: oauth.create_key(conn, **fields))
    except oauth.TooManyKeys as e:
        raise problems.Problem(409, "too_many_keys", str(e)) from None
    except oauth.BadKeyName as e:
        raise problems.Problem(400, "bad_name", str(e)) from None
    except ValueError as e:
        raise problems.Problem(400, "bad_crystals", str(e)) from None
    except LookupError as e:
        raise problems.Problem(404, "not_found", str(e)) from None
    address = _key_address(request, cloud, grant["outside"])
    return JSONResponse({"grant": grant, "key": key, "address": address,
                         "texts": key_texts(address, key) if address else None}, status_code=201, headers=NO_STORE)


def _key_address(request: Request, cloud: oauth.Cloud, outside: bool) -> str | None:
    return cloud.resource if outside else f"{mcp_bridge.service_url(request.app.state.settings)}/mcp"


def key_texts(address: str, key: str) -> dict:
    """Готовые настройки для «Другого приложения»: файл mcpServers, mcp.json VS Code и команда Claude Code. "type":
    "http" нужен Claude Code: без него запись с url он читает как команду."""
    entry = {"type": "http", "url": address, "headers": {"Authorization": f"Bearer {key}"}}
    return {"mcp_servers": json.dumps({"mcpServers": {"amemo": entry}}, indent=2),
            "vscode": json.dumps({"servers": {"amemo": entry}}, indent=2),
            "command": f"claude mcp add --transport http --scope user amemo {address} "
                       f'--header "Authorization: Bearer {key}"'}


async def check_key(request: Request) -> JSONResponse:
    """Ответит ли адрес приложению с этим ключом: служба один раз обращается к нему сама, как приложение. Время
    обращения ключа не трогается (session.OWN_PROBE) — «Подключено» скажет только само приложение."""
    cloud = available(request)
    session.person_only(request, "checking an access key")
    from ..agents import connections, seen
    from .http_v1 import _body
    key = (await _body(request)).get("key")

    def outside(conn) -> bool | None:
        if oauth.authenticate_key(conn, key, outside=False, touch=False) is None:
            return None
        return oauth.authenticate_key(conn, key, outside=True, touch=False) is not None
    where = await _db(request, outside)
    if where is None:
        raise problems.Problem(404, "not_found", "no such access key")
    address = _key_address(request, cloud, where)
    state = state_of(request.app, cloud)
    if where and (address is None or state["state"] != "on"):
        return JSONResponse({"ok": False, "reason": "address_closed", "detail": state["detail"]}, headers=NO_STORE)
    reason, detail = await anyio.to_thread.run_sync(lambda: connections.check_url(
        address, {"Authorization": f"Bearer {key}", seen.PROBE_HEADER: session.OWN_PROBE}))
    if where and reason == "service_down" and state["detail"] == NOT_FROM_HERE:
        reason = "not_from_here"                # с этого компьютера адрес не виден, а приложения до него доходят
    return JSONResponse({"ok": reason == "ok", "reason": reason, "detail": detail}, headers=NO_STORE)


def _uuid(text: str) -> uuid.UUID:
    try:
        return uuid.UUID(text)
    except ValueError:
        raise problems.Problem(404, "not_found", "no such access") from None


def _grant_id(request: Request) -> uuid.UUID:
    return _uuid(request.path_params["id"])


async def revoke_grant(request: Request) -> Response:
    """Удалить доступ или ключ: приложение не войдёт со следующего вызова. Выключенный восстановлением копии — убрать
    из списка."""
    available(request)
    session.person_only(request, "revoking the access of an app")
    grant = _grant_id(request)
    if not await _db(request, lambda conn: oauth.revoke_grant(conn, grant, "person") or oauth.dismiss(conn, grant)):
        raise problems.Problem(404, "not_found", "no such access")
    return Response(status_code=204)


_KEY = re.compile(re.escape(oauth.KEY_PREFIX) + r"[A-Za-z0-9_-]+")


class RedactOAuthQuery(logging.Filter):
    """Журнал обращений uvicorn пишет путь с запросом: у адресов OAuth запрос (ручка страницы ожидания, state)
    в журнал не попадает — только путь; у /mcp тоже: туда по ошибке вставляют ключ доступа (?key=amk_…); у /find — весь
    набор в окне поиска по буквам. В любом другом адресе ключ закрыт."""

    CUT = ("/oauth/", f"{session.MCP}?", "/api/v1/find?")

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str):
            path = args[2].partition("?")[0] if args[2].startswith(self.CUT) else args[2]
            record.args = (*args[:2], _KEY.sub(f"{oauth.KEY_PREFIX}…", path), *args[3:])
        return True


def redact_access_log() -> None:
    """Поставить RedactOAuthQuery на журнал обращений uvicorn (один раз на процесс)."""
    logger = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, RedactOAuthQuery) for f in logger.filters):
        logger.addFilter(RedactOAuthQuery())


GLOBAL_BUCKETS = frozenset({"meta", "revoke"})     # общий порог на маршрут; прочие — по клиенту (limited)


def limits() -> dict[str, access.Limiter]:
    """Частота облачных запросов. За туннелем все приходят с 127.0.0.1, поэтому ключ — не адрес: у регистрации —
    адрес возврата, у входа и токенов — client_id, у страницы ожидания — её ручка; flood — общий потолок от потока."""
    return {"flood": access.Limiter(1200, 60.0), "meta": access.Limiter(120, 60.0),
            "revoke": access.Limiter(60, 60.0), "register": access.Limiter(10, 600.0),

            "authorize": access.Limiter(30, 60.0), "wait": access.Limiter(60, 60.0),
            "token": access.Limiter(60, 60.0), "bearer_fail": access.Limiter(30, 300.0)}


def _source(request: Request) -> str:
    """Адрес клиента за туннелем, если туннель его назвал (CF-Connecting-IP, X-Real-IP, последний в
    X-Forwarded-For); иначе «-». Только для ключа порога: доступ по нему не решается."""
    headers = request.headers
    for name in ("cf-connecting-ip", "x-real-ip"):
        if headers.get(name):
            return headers[name].strip()[:64]
    forwarded = headers.get("x-forwarded-for")
    return forwarded.split(",")[-1].strip()[:64] if forwarded else "-"


def limited(request: Request, bucket: str, key) -> Response | None:
    """Порог bucket по ключу клиента: превышен — ответ 429, иначе None (попытка засчитана)."""
    limiter = request.app.state.cloud_limits[bucket]
    name = key if isinstance(key, str) and key else "-"
    name = name[:512]
    wait = limiter.blocked(name)
    if wait is not None:
        return problems.response(429, "too_many_requests", f"too many requests from this client: try again in "
                                 f"{wait} s", headers={"Retry-After": str(wait)})
    limiter.hit(name)
    return None


ROUTES = [
    Route(PRM, protected_resource, methods=["GET"]),
    Route(PRM_MCP, protected_resource, methods=["GET"]),
    Route(ASM, authorization_server, methods=["GET"]),
    Route(INSTANCE, instance, methods=["GET"]),
    Route(REGISTER, register, methods=["POST"]),
    Route(AUTHORIZE, authorize, methods=["GET"]),
    Route(WAIT, wait, methods=["GET"]),
    Route(WAIT, wait_code, methods=["POST"]),
    Route(TOKEN, token, methods=["POST"]),
    Route(REVOKE, revoke, methods=["POST"]),
    Route(API, get_status, methods=["GET"]),
    Route(f"{API}/start", start, methods=["POST"]),
    Route(f"{API}/stop", stop, methods=["POST"]),
    Route(f"{API}/address", set_address, methods=["PUT"]),
    Route(f"{API}/check", check, methods=["POST"]),
    Route(f"{API}/window", open_window, methods=["POST"]),
    Route(f"{API}/requests", list_requests, methods=["GET"]),
    Route(f"{API}/requests/{{id}}", decide, methods=["POST"]),
    Route(f"{API}/grants", list_grants, methods=["GET"]),
    Route(f"{API}/grants/{{id}}", revoke_grant, methods=["DELETE"]),
    Route(f"{API}/keys", create_key, methods=["POST"]),
    Route(f"{API}/keys/check", check_key, methods=["POST"]),
]
