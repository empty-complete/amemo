"""Защита запросов и сессия (спецификация подпроекта 4, разд. 3.1) — промежуточный слой ASGI перед маршрутами.

Для каждого запроса, в любом режиме:
- Host — 127.0.0.1, localhost, [::1], адрес из настроек (--host) или имя из AMEMO_ALLOWED_HOSTS (compose: имя службы
  при --host 0.0.0.0); порт в Host — любой; чужое имя — 421 (DNS rebinding);
- Origin, если пришёл, — свой источник или один из AMEMO_UI_ORIGINS; чужой — 403. Запасная проверка — запрос без
  Origin, но с Sec-Fetch-Site: cross-site или same-site: так браузер помечает запрос с чужой страницы, даже если
  Origin не прислал (<img>, <script>, переход по форме), — 403 у любой записи и у любого запроса к /api/v1, кроме
  /health: иначе чужая страница картинкой с /api/v1/search писала бы строки в журнал выдачи и засоряла полезность;
- запись (POST, PUT, PATCH, DELETE) с телом — только application/json, иначе 415. Запись без тела (DELETE папки)
  проверять нечего: межсайтовый запрос без тела всё равно несёт Origin и упирается в проверку выше. /mcp защищён так
  же (и Sec-Fetch-Site — у любого метода, как /api/v1).
  Исключение — загрузки (UPLOADS: POST /bundles/inspect, /objects, /chat/files): multipart/form-data, Origin обязателен.

Кто пишет — request.state.agent и request.state.can_write:
- локальная служба: запрос с cookie amemo_session этого запуска — человек (AMEMO_AGENT), без неё — модель
  (AMEMO_MODEL_AGENT); писать вправе оба, записи модели идут через проверку. Запрос не человека (без cookie и не со
  своей страницы или с X-Amemo-Agent) — программа: в каждом кристалле ей можно то, что позволил человек
  (amemo/rights.py, amemo/service/programs.py; request.state.program);
- общая служба (AMEMO_TOKENS): Authorization: Bearer <токен>; без верного токена — 401, токен без права записи — 403
  на запись. Cookie в этом режиме не выдаётся и не читается. Без входа — /health и статика интерфейса (/, /ui,
  /ui/…; запросы интерфейса к API — по токену, как у всех). Токен только для чтения может экспортировать подборку,
  проверить загрузку и сделать пробный импорт (READ_ONLY_POSTS); настоящий импорт — 403 read_only в обработчике.

Сервер команды (amemo team init, amemo/team.py): app.state.team — режим включён. Тогда файл токенов не читается, а
решение о каждом запросе принимает amemo/service/access.py: маршрут ищется так же, как его найдёт маршрутизатор, его
строка таблицы называет наименьшую роль; без строки — отказ. Без входа — только строки NONE (/health, статика, /join
и POST /api/v1/join — с ограничением частоты попыток). Остальное — Bearer-токен участника (team.authenticate при
каждом запросе, без кэша: отзыв и исключение действуют на следующий запрос); отказ во входе считается по адресу
клиента (access.client_address), после порога — 429 с Retry-After. Агент запроса — человек участника или, с
X-Amemo-Agent: model:…, его модель; владелец вызова (owner, amemo.identity) — всегда человек участника. Host и
Origin — по public_url (и AMEMO_UI_ORIGINS). Ключи прогонов обслуживания в режиме команды не принимаются: обслуживание
выключено. Токен, код приглашения и заголовок Authorization в журнал службы не пишутся.

Служба без режима команды не чаще раза в TEAM_PROBE секунд (первый раз — на первом запросе) сверяет базу: если тем временем выполнили amemo team init, она
отвечает 503 team_restart, пока её не перезапустят (файл токенов после init не действует).

Cookie выдаёт обработчик вызовом grant(request) — GET /api/v1/session и /ui/index.html, — если запрос пришёл со своей
страницы (Sec-Fetch-Site: same-origin) или с источника из AMEMO_UI_ORIGINS. Сама выдача — здесь, в заголовке ответа:
секрет не выходит из промежуточного слоя. Записи GET-ом служба не делает, поэтому проверки записи — по методу.

Страница со скриптами из записи (GET /run/<билет>, amemo/service/http_run.py) входа не ждёт: вход — одноразовый билет.
Рамка с ней — чужая страница: без cookie, с Origin: null; ни прочесть, ни записать ей по правилам выше нечего.

Cookie прошлого запуска. Секрет живёт столько, сколько процесс, а cookie не различает порт: после перезапуска (или
после другого amemo на этом компьютере) открытое окно человека присылает старую. Запись своей страницы с такой cookie
не проходит за модель: 403 session_old до любого обработчика, ничего не записано. Чтение отвечается как без cookie, с
заголовком X-Amemo-Session: old. По отказу и по заголовку страница берёт новую cookie у GET /api/v1/session и
повторяет запрос один раз. Своя страница совсем без cookie, программа и запрос с X-Amemo-Agent — как прежде.

Доступ из облачных чатов (план 2026-12-15-amemo-cloud-access, amemo/oauth.py): облачный запрос — пришедший на
облачный порт (Settings.cloud_port, слушается только на 127.0.0.1; туннель смотрит туда), что служба узнаёт по
локальному сокету соединения (scope["server"], его ставит uvicorn по getsockname), а не по заголовку. При включённом
личной службе запрос на основной порт с заголовками посредника (Forwarded, X-Forwarded-*, …) или с публичным именем
в Host — не «свой» при любом состоянии доступа: включён — облачный, выключен — 403 forwarded_request. Заголовок
может сделать запрос только строже, но никогда — «своим». Облачный запрос не
получает cookie человека и не считается человеком; он достаёт только до адресов OAuth (http_cloud.CLOUD_ROUTES) и до
/mcp с токеном доступа; остальное — 404, как и всё, пока доступ выключен. Частота — по маршруту (за туннелем все
приходят с 127.0.0.1).

Ключ доступа (amk_, oauth.create_key) — вход приложения без OAuth, на обоих портах и только к /mcp. На основном порту
личной службы запрос к /mcp без Authorization — свой, с полным правом; но кто показал заголовок, тот просит войти с
ключом: неверный, удалённый или истёкший ключ, чужой токен, пустой заголовок, ключ не в том заголовке или в адресе —
401, и никогда молча «свой». С верным ключом право и кристаллы — те, что дал человек (state.cloud, как у входа OAuth).
С публичного адреса годится только ключ, сделанный для интернета. База не ответила — 503, а не 401: ключ или токен,
может быть, верный, и просить у человека новый нельзя. Ключ ограничивает приложение, которое им пользуется, но не
запирает amemo от других программ этого компьютера: им ключ не нужен.

Известный предел: Sec-Fetch-Site и Origin задаёт любой клиент, поэтому процесс от имени пользователя получает
cookie человека одним запросом; подтверждение проекта (amemo.binding) от такой программы не защищено.
"""
from __future__ import annotations

import hmac
import re
import secrets
from urllib.parse import unquote_to_bytes, urlsplit

import anyio

from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import HTTPConnection, Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .. import authorship, oauth
from .. import settings as settings_
from .. import team as team_
from ..agents import seen
from . import access, problems, programs

COOKIE = "amemo_session"
WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
FOREIGN_SITES = frozenset({"cross-site", "same-site"})       # Sec-Fetch-Site запроса с чужой страницы
LOCAL_HOSTS = ("127.0.0.1", "localhost", "[::1]")
WILDCARD_HOSTS = frozenset({"0.0.0.0", "::", "[::]", ""})      # адрес «на всех интерфейсах» — не имя службы
API_PREFIX = "/api/v1/"
INSPECT = "/api/v1/bundles/inspect"
# routes that take a file as application/octet-stream: a dropped file, a reference list for the import
BYTES_ROUTES = (("POST", "/api/v1/documents/add"), ("POST", "/api/v1/references/import/inspect"),
                ("POST", "/api/v1/references/import"))
UPLOADS = {INSPECT: "bundle upload", "/api/v1/objects": "file upload",
           "/api/v1/chat/files": "chat upload"}    # POST multipart с Origin
PUBLIC = frozenset({"/health"})          # без входа и в общей службе: проверка живости для compose и мониторинга
UI_PUBLIC = ("/", "/ui")                 # статика интерфейса без входа и в общей службе; API за ней — по токену
# подборки по токену только для чтения: экспорт, его счёт и проверка загрузки ничего не пишут в базу, импорт — пробный
# (dry_run: true; настоящий импорт такой токен не сделает — обработчик ответит 403 read_only); проверка обновлений
# ничего не меняет, кроме времени последней проверки
READ_ONLY_POSTS = frozenset({"/api/v1/bundles/export", "/api/v1/bundles/count", "/api/v1/bundles/inspect",
                             "/api/v1/bundles/import", "/api/v1/updates/check", "/api/v1/thought-suggestions"})
# /mcp: протокол MCP — запросы POST (и DELETE сессии) даже для чтения; токен только для чтения туда пускается,
# а инструменты записи сами отвечают ему read_only (amemo/service/mcp.py)
MCP = "/mcp"
RUN_PREFIX = "amr_"                      # one-run maintenance credential (amemo/maintenance/runs.py): only /mcp
# where a run credential is accepted (method, path); every other request with one is 403
RUN_ROUTES = (("POST", re.compile(r"/mcp")), ("GET", re.compile(r"/mcp")), ("DELETE", re.compile(r"/mcp")),
              ("GET", re.compile(r"/api/v1/link-changes")), ("POST", re.compile(r"/api/v1/link-proposals")),
              ("POST", re.compile(r"/api/v1/link-reviews/claim")),
              ("POST", re.compile(r"/api/v1/link-proposals/[^/]+/(?:resolve|release)")))


def run_route(method: str, path: str) -> bool:
    return any(m == method and pattern.fullmatch(path) for m, pattern in RUN_ROUTES)


RUN_SECRET = "amemo.run_secret"          # scope key between _refusal and __call__; never in request.state
TEAM_SECRET = "amemo.team_secret"        # то же для токена участника: между _refusal и _team_principal
KEY_SECRET = "amemo.key_secret"          # то же для ключа доступа: между _refusal и _key_principal
# ключ доступа в чужом заголовке или в адресе (длина отсекает случайное совпадение в чужих секретах)
_KEY = re.compile(re.escape(oauth.KEY_PREFIX).encode() + rb"[A-Za-z0-9_-]{16,}")
AGENT_HEADER = "x-amemo-agent"
SESSION_HEADER = "x-amemo-session"       # ответ своей странице, чья cookie не этого запуска: old
OWN_PROBE = secrets.token_urlsafe(24)    # X-Amemo-Probe самой службы: живёт столько, сколько процесс
TEAM_PROBE = 1.0                         # с между сверками «не включили ли режим команды» у службы без него
# заголовки посредника: при включённом доступе из облака запрос с ними на основной порт — облачный (только строже)
FORWARD_HEADERS = ("forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip",
                   "cf-connecting-ip", "cf-ray", "true-client-ip", "ngrok-trace-id")
FORWARD_PREFIXES = ("tailscale-", "x-forwarded-")


def _bracketed(host: str) -> str:
    host = host.strip().lower()
    return f"[{host}]" if ":" in host and not host.startswith("[") else host


def allowed_hosts(host: str, extra: tuple[str, ...] = ()) -> frozenset[str]:
    """Имена в заголовке Host, на которые служба отвечает: локальные, адрес из настроек и AMEMO_ALLOWED_HOSTS
    (IPv6 — в скобках, как в Host). Адрес «на всех интерфейсах» (0.0.0.0) — не имя: его заменяет AMEMO_ALLOWED_HOSTS."""
    own = {_bracketed(host)} - WILDCARD_HOSTS
    return frozenset(LOCAL_HOSTS) | own | ({_bracketed(name) for name in extra} - WILDCARD_HOSTS)


def hostname(host: str) -> str:
    """Имя из заголовка Host без порта: «[::1]:8767» → «[::1]», «Localhost:8767» → «localhost»."""
    host = host.strip().lower()
    if host.startswith("["):
        end = host.find("]")
        return host[:end + 1] if end > 0 else host
    return host.partition(":")[0]


def grant(request: Request) -> bool:
    """Выдать cookie человека в ответе на этот запрос, если он пришёл со своей страницы или из AMEMO_UI_ORIGINS.
    Тогда и сам запрос — уже человек: интерфейс узнаёт это из первого же ответа /session."""
    person = getattr(request.state, "grant_agent", None)
    if person is None:
        return False
    request.state.grant = True
    request.state.agent = person
    request.state.can_write = True
    return True


def person_only(request: Request, what: str) -> None:
    """Только человек, вошедший в приложение своей службы: запрос с его cookie сессии и без X-Amemo-Agent. Модель
    отличается от человека именно cookie (без неё запрос — модель), и заголовок агента её не заменяет; токен общей
    службы и сервер команды этих действий не делают. Отказ — 403 person_required."""
    if request.app.state.team or not getattr(request.state, "cookie_person", False) \
            or request.headers.get("x-amemo-agent") is not None:
        raise problems.Problem(403, "person_required", f"{what} is done only by the person signed in to the amemo app; "
                               "a request without the app's session, with an agent header or with a token cannot")


def from_copy(request: Request) -> bool:
    """Сервер команды: запрос прислала служба участника (sync.forward), а не страница в браузере. Вход у обеих один —
    токен участника; различие в том, что браузер ставит Origin у каждой записи (и Sec-Fetch-Site), а служба не шлёт
    ни того, ни другого. Программа без браузера считается копией: поле, о котором она промолчала, остаётся."""
    return getattr(request.state, "team", None) is not None and "origin" not in request.headers \
        and "sec-fetch-site" not in request.headers


def owner(request: Request) -> str:
    """Чьи подборки и загрузки (AMEMO_STATE): в общей службе и на сервере команды — токена (у двух токенов одного
    агента — свои), в локальной — агента запроса (человек с cookie и модель без неё не видят чужого)."""
    token = getattr(request.state, "token", None)
    return f"token:{token}" if token else f"agent:{request.state.agent}"


class Guard:
    """Промежуточный слой: защита Host/Origin/тела записи, затем агент запроса в scope["state"]."""

    def __init__(self, app: ASGIApp, *, settings: settings_.Settings, secret: str) -> None:
        self.app = app
        self.settings = settings
        self.secret = secret
        public = urlsplit(settings.public_url).hostname if settings.public_url else None
        self.hosts = allowed_hosts(settings.host, settings.allowed_hosts + ((public,) if public else ()))
        self.origins = frozenset(settings.ui_origins)
        self.public_origin = settings.public_url
        self.trusted = access.networks(settings.trusted_proxies)
        self.cloud_port = settings.cloud_port

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "websocket":          # веб-сокетов у службы нет: рукопожатие отклоняется сразу
            await send({"type": "websocket.close", "code": 1008})
            return
        if scope["type"] != "http":               # lifespan
            await self.app(scope, receive, send)
            return
        app_state = getattr(scope.get("app"), "state", None)
        team = bool(getattr(app_state, "team", False))
        if not team and app_state is not None and await _team_switched(app_state):
            refusal = problems.response(503, "team_restart", "team mode was initialised (amemo team init): restart "
                                        "the service — the tokens file no longer applies")
        elif not team and self._is_cloud(scope, app_state):
            refusal = await self._cloud(scope, app_state)
            if refusal is not None:
                await refusal(scope, receive, send)
            else:                                 # облачному запросу cookie человека не выдаётся никогда
                await self.app(scope, receive, send)
            return
        else:
            refusal = self._refusal(scope, team=team, tokens=getattr(app_state, "tokens", None))
        if refusal is None and RUN_SECRET in scope:
            refusal = await self._run_principal(scope)
        if refusal is None and KEY_SECRET in scope:
            refusal = await self._key_principal(scope)
        if refusal is None and team:
            refusal = await self._team_principal(scope)
        if refusal is not None:
            await refusal(scope, receive, send)
            return
        state = scope["state"]
        # своя программа (amemo/service/programs.py): её права в кристаллах, а не полный доступ
        state["program"] = None if team else programs.who(scope)
        refusal = await programs.refusal(scope) if state["program"] is not None else None
        if refusal is not None:
            await refusal(scope, receive, send)
            return

        async def send_with_cookie(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                if state.get("grant"):
                    headers.append("set-cookie", f"{COOKIE}={self.secret}; HttpOnly; Path=/; SameSite=Strict")
                elif state["session_old"]:
                    headers[SESSION_HEADER] = "old"
            await send(message)

        await self.app(scope, receive, send_with_cookie if state["program"] is None
                       else programs.Answer(scope, receive, send_with_cookie))

    def _refusal(self, scope: Scope, *, team: bool = False, tokens: tuple[settings_.Token, ...] | None = None):
        """Ответ-отказ или None; при None агент запроса уже записан в scope["state"] (в режиме команды — после
        _team_principal)."""
        headers = Headers(scope=scope)
        method, path = scope["method"], scope["path"]
        host = headers.get("host")
        if host is None or hostname(host) not in self.hosts:
            return problems.response(421, "bad_host", f"the service does not answer to the address {host!r}: allowed "
                                     f"are {', '.join(sorted(self.hosts))} (a guard against DNS rebinding)")
        origin = headers.get("origin")
        if origin is not None and not self._own_origin(origin, scope, host, team=team):
            return problems.response(403, "bad_origin", f"a request from the page {origin!r}: the service accepts "
                                     f"only its own origin and AMEMO_UI_ORIGINS")
        site = headers.get("sec-fetch-site", "").strip().lower()
        if origin is None and site in FOREIGN_SITES and path not in PUBLIC \
                and (method in WRITE_METHODS or path.startswith(API_PREFIX) or path == MCP):
            return problems.response(403, "bad_origin", f"a request from a foreign page (Sec-Fetch-Site: {site}) "
                                     "without Origin: the service answers only its own page and AMEMO_UI_ORIGINS")
        if method in WRITE_METHODS:
            media = headers.get("content-type", "").partition(";")[0].strip().lower()
            if path == "/api/v1/speech/transcribe" and method == "POST":
                if origin is None:
                    return problems.response(403, "bad_origin", "dictation requires the interface Origin")
                if media != "audio/wav":
                    return problems.response(415, "unsupported_media_type", "dictation requires audio/wav")
            elif path in UPLOADS and method == "POST":
                if origin is None:
                    return problems.response(403, "bad_origin", f"{UPLOADS[path]}: the Origin header is required "
                                             "(a request from the interface page)")
                if media != "multipart/form-data":
                    return problems.response(415, "unsupported_media_type",
                                             f"{UPLOADS[path]}: multipart/form-data is required")
            elif path.startswith("/api/v1/sync/objects/") and method == "PUT":
                if media != "application/octet-stream":     # файл участника для push (http_sync.sync_upload)
                    return problems.response(415, "unsupported_media_type",
                                             "a file for a push is sent as application/octet-stream")
            elif (media or _has_body(headers)) and media != "application/json":
                # The document handler checks its binary body after authenticating the owner.
                # A dropped file comes to documents/add as application/octet-stream (http_add.add_endpoint), and so
                # does a reference list to the import (http_exchange.import_inspect, import_run; literature 8.2).
                route = access.route_of(scope["app"], scope)[0] if method == "POST" and path.startswith(
                    ("/api/v1/documents/", "/api/v1/references/import")) else None
                if not (route == ("POST", "/api/v1/documents/{id:uuid}/attachments") or (
                        route in BYTES_ROUTES and media == "application/octet-stream")):
                    return problems.response(415, "unsupported_media_type",
                                             "writing accepts only application/json, not "
                                             f"{media or 'a body without a type'}")
        state = scope.setdefault("state", {})
        state.update(run_principal=None, team=None, role=None, cookie_person=False, session_old=False,
                     cloud_request=False, cloud=None)
        scheme, _, bearer = headers.get("authorization", "").partition(" ")
        bearer = bearer.strip()
        if team:
            state.update(agent=self.settings.model_agent, can_write=False, grant_agent=None, token=None, owner=None)
            scope[TEAM_SECRET] = bearer if scheme.lower() == "bearer" else ""
            return None
        if scheme.lower() == "bearer" and bearer.startswith(RUN_PREFIX):
            if not run_route(method, path):
                return problems.response(403, "forbidden", "a maintenance run credential reaches only /mcp and "
                                         "the link maintenance routes")
            state.update(agent=self.settings.model_agent, can_write=False, grant_agent=None, token=None, owner=None)
            scope[RUN_SECRET] = bearer
            return None
        if tokens is not None:
            if path in PUBLIC or (method not in WRITE_METHODS and _ui_path(path)):
                state.update(agent=self.settings.model_agent, can_write=False, grant_agent=None, token=None,
                             owner=None)
                return None
            scheme, _, token = headers.get("authorization", "").partition(" ")
            entry = settings_.match_token(tokens, token.strip()) if scheme.lower() == "bearer" and token else None
            if entry is None:
                detail = ("sign-in is required: the header Authorization: Bearer <token>" if not token
                          else "the token did not match")
                return problems.response(401, "auth_required", detail, headers={"WWW-Authenticate": "Bearer"})
            if method in WRITE_METHODS and not entry.write and path not in READ_ONLY_POSTS and path != MCP:
                return problems.response(403, "read_only", f"the token of {entry.agent} is read-only")
            state.update(agent=entry.agent, can_write=entry.write, grant_agent=None, token=entry.hash, owner=None)
            return None
        shown = headers.getlist("authorization")
        if path != MCP:
            if _key_shown(scope):
                return problems.response(403, "forbidden", "an access key reaches only /mcp")
        elif shown or _key_shown(scope):
            key = access_key(shown)
            if key is None:
                return problems.response(401, "auth_required", "this is not an access key of this amemo. The key goes "
                                         "in the header Authorization: Bearer <key>: check the settings of the app",
                                         headers={"WWW-Authenticate": "Bearer"})
            state.update(agent=self.settings.model_agent, can_write=False, grant_agent=None, token=None, owner=None)
            scope[KEY_SECRET] = key
            return None
        cookie = HTTPConnection(scope).cookies.get(COOKIE)
        person = cookie is not None and hmac.compare_digest(cookie.encode(), self.secret.encode())
        own_page = site == "same-origin" or _origin(origin) in self.origins
        # окно человека, открытое до этого запуска: запись не становится записью модели (см. начало файла)
        old = own_page and cookie is not None and not person and AGENT_HEADER not in headers
        if old and method in WRITE_METHODS:
            return problems.response(403, "session_old", "the page was opened before this start of the service: "
                                     "nothing was written; GET /api/v1/session gives the page a new cookie")
        # cookie_person — запрос пришёл с cookie человека этого запуска (session.person_only): так и только так своя
        # служба узнаёт человека для действий, которые модель не делает ни с каким заголовком (привязка проекта,
        # подключение командного кристалла, управление командой)
        state.update(agent=self.settings.agent if person else self.settings.model_agent, can_write=True,
                     grant_agent=self.settings.agent if own_page else None, token=None, owner=self.settings.agent,
                     cookie_person=person, session_old=old)
        return None

    def _is_cloud(self, scope: Scope, app_state) -> bool:
        """Облачный ли запрос: пришёл на облачный порт (сокет, не заголовок) или — у личной службы, при любом
        состоянии доступа — пришёл через посредника (forwarded): такой запрос никогда не «свой»."""
        server = scope.get("server")
        if self.cloud_port is not None and server is not None and len(server) > 1 and server[1] == self.cloud_port:
            return True
        return forwarded(scope, getattr(app_state, "cloud", None)) is not None

    async def _cloud(self, scope: Scope, app_state):
        """Облачный запрос: доступ включён, Host — публичный адрес, маршрут из http_cloud.CLOUD_ROUTES,
        частота по маршруту; у /mcp — токен доступа OAuth или ключ доступа (проверка при каждом запросе). Ответ-отказ
        или None (агент запроса — модель выданного доступа)."""
        from . import http_cloud

        headers = Headers(scope=scope)
        method, path = scope["method"], scope["path"]
        state = scope.setdefault("state", {})
        state.update(run_principal=None, team=None, role=None, cookie_person=False, cloud_request=True, cloud=None,
                     agent=self.settings.model_agent, can_write=False, grant_agent=None, token=None, owner=None)
        cloud = getattr(app_state, "cloud", None)
        server = scope.get("server")
        on_cloud_port = self.cloud_port is not None and server is not None and len(server) > 1 \
            and server[1] == self.cloud_port
        if not on_cloud_port and (cloud is None or not cloud.serving):
            via = forwarded(scope, cloud)
            return problems.response(403, "forwarded_request", f"this request came through a proxy or tunnel ({via}): "
                                     "amemo answers it only as an app on the internet, and that access is off. If a "
                                     "browser extension or a proxy adds this header to requests to this computer, "
                                     "turn it off for 127.0.0.1")
        if cloud is None or not cloud.serving:
            return problems.response(404, "not_found", "no such address")
        host = headers.get("host")
        public = urlsplit(cloud.public_url).hostname
        if host is None or hostname(host) not in {public, *LOCAL_HOSTS}:
            return problems.response(421, "bad_host", "the request names another host")
        # Origin облачному запросу не проверяется: адреса OAuth и /mcp не знают cookie (вход — токеном в заголовке или
        # кодом с PKCE в теле), подделывать нечего; серверы чатов могут прислать Origin своего сайта (ревью P3)
        bucket = http_cloud.CLOUD_ROUTES.get((method, path))
        if bucket is None:
            return problems.response(404, "not_found", "no such address")
        if method in WRITE_METHODS and path not in http_cloud.FORM_ROUTES:
            media = headers.get("content-type", "").partition(";")[0].strip().lower()
            if (media or _has_body(headers)) and media != "application/json":
                return problems.response(415, "unsupported_media_type", "only application/json")
        limits = app_state.cloud_limits
        if bucket != "mcp":
            # общий потолок — высокий, только от потока; свои пороги регистрации, входа, ожидания и токенов —
            # по клиенту, в обработчиках (http_cloud.limited): чужой клиент не исчерпает их владельцу
            for name in ("flood", bucket) if bucket in http_cloud.GLOBAL_BUCKETS else ("flood",):
                wait = limits[name].blocked("all")
                if wait is not None:
                    return _too_many(wait, "too many requests to this address")
                limits[name].hit("all")
            return None
        scheme, _, bearer = headers.get("authorization", "").partition(" ")
        bearer = bearer.strip() if scheme.lower() == "bearer" else ""
        principal = None
        key = access_key(headers.getlist("authorization"))
        try:
            if key is not None:              # и без слова Bearer: так ключ вставляют в настройки приложения
                bearer = key
                principal = await anyio.to_thread.run_sync(_key_principal, scope, key, True)
            elif bearer.startswith(oauth.ACCESS_PREFIX) and len(bearer) <= 128:
                principal = await anyio.to_thread.run_sync(_cloud_principal, scope["app"], bearer, cloud)
        except Exception as e:               # noqa: BLE001 — не сверено: входа нет, но и неверным не назван
            return await problems.handle(Request(scope), e)
        if principal is None and bearer.startswith(oauth.ACCESS_PREFIX) and len(bearer) <= 128 \
                and await anyio.to_thread.run_sync(_cloud_known, scope["app"], bearer):
            # токен этой службы, но истёк: 401 без счёта отказов — клиент обновит его, порог ему не мешает
            return problems.response(401, "auth_required", "the access token expired: refresh it",
                                     headers={"WWW-Authenticate": http_cloud.challenge(cloud, invalid=True)})
        if principal is None:
            if bearer:                       # предъявленный неверный токен; верный не блокируется никогда
                wait = limits["bearer_fail"].blocked("all")
                if wait is not None:
                    return _too_many(wait, "too many wrong tokens")
                limits["bearer_fail"].hit("all")
            return problems.response(401, "auth_required", "sign-in is required: connect amemo in the app again"
                                     if key is None else "the access key is not valid at this address",
                                     headers={"WWW-Authenticate": http_cloud.challenge(cloud, invalid=bool(bearer))})
        self._enter(state, principal, "oauth" if key is None else "key")
        return None

    def _enter(self, state: dict, principal: oauth.Principal, how: str) -> None:
        """Вход приложения: агент, право и кристаллы — выданного доступа, владелец — человек этой службы."""
        state.update(agent=principal.agent, can_write=principal.write, token=f"{how}:{principal.grant_id}",
                     owner=self.settings.agent, cloud=principal)

    async def _key_principal(self, scope: Scope):
        """Ключ доступа на основном порту: сверяется с базой при каждом запросе — удалённый ключ и смена его права
        действуют со следующего вызова."""
        secret = scope.pop(KEY_SECRET)
        try:
            principal = await anyio.to_thread.run_sync(_key_principal, scope, secret, False)
        except Exception as e:               # noqa: BLE001 — не сверено: входа нет, но и неверным не назван
            return await problems.handle(Request(scope), e)
        if principal is None:
            return problems.response(401, "auth_required", "the access key is not valid: it was deleted or copied "
                                     "wrong. The person makes a new one in amemo",
                                     headers={"WWW-Authenticate": "Bearer"})
        self._enter(scope["state"], principal, "key")
        return None

    async def _team_principal(self, scope: Scope):
        """Режим команды: строка таблицы маршрута, частота, вход по токену участника и решение access.decide."""
        secret = scope.pop(TEAM_SECRET, "")
        app = scope["app"]
        state = scope["state"]
        limits: access.Limits = app.state.limits
        key, params = access.route_of(app, scope)
        if key is None:                    # ни один маршрут не совпал: ответит маршрутизатор (404 или 405)
            return None
        rule = access.http_rule(key)
        address = access.client_address(scope, self.trusted)
        state["address"] = address
        what = f"{key[0]} {key[1]}"
        if rule is not None and rule.role == access.NONE:
            # POST /join: порог отказов проверяет http_team.join уже после кода — верный код порог не останавливает
            return None
        # канал «сейчас» («Сейчас», «Вход и проверки»): модель с заголовком — 403 до обращения к базе; вход — из памяти
        # канала (Hub.principal, не старше 5 с), иначе из базы
        hub = getattr(app.state, "live", None) if key[1].startswith(f"{API_PREFIX}live") else None
        if hub is not None and rule is not None and rule.person and Headers(scope=scope).get(AGENT_HEADER) is not None:
            return problems.response(403, "forbidden", f"{what} is done by the person, not by a model (X-Amemo-Agent)")
        # сначала токен: верный токен не блокируется никогда, сколько бы отказов ни набрал его адрес (общий NAT)
        principal = None
        if secret.startswith(team_.TOKEN_PREFIX) and len(secret) <= 128:
            digest = team_.digest(secret) if hub is not None else None
            principal = hub.principal(digest) if digest is not None else None
            if principal is None:
                principal = await anyio.to_thread.run_sync(_authenticate, app, secret)
                if principal is not None and digest is not None:
                    hub.remember(digest, principal)
        if principal is None:
            # отказом во входе считается предъявленный неверный токен; запрос без токена (интерфейс до входа) —
            # нет: иначе страница, открытая до входа, сама исчерпала бы порог своего адреса
            if secret:
                limited = access.limit_key(address)
                wait = limits.auth.blocked(limited)
                if wait is not None:
                    return _too_many(wait, "too many failed sign-ins from this address")
                limits.auth.hit(limited)
                await anyio.to_thread.run_sync(_refused, app, address, key)
            detail = ("sign-in is required: the header Authorization: Bearer <token>" if not secret
                      else "the token is not valid")
            return problems.response(401, "auth_required", detail, headers={"WWW-Authenticate": "Bearer"})
        model = None
        header = Headers(scope=scope).get(AGENT_HEADER)
        if key[1] != MCP:                                 # /mcp: агента модели задаёт HttpMcp тем же правилом
            # токен агента («Токен для агента»): любой запрос — модель, и без заголовка (model:member.<имя>)
            model = access.team_model(header, principal, default=principal.agent_token)
            if isinstance(model, access.Refusal):
                return problems.response(model.status, model.code, model.detail)
            if model is not None:
                model = await anyio.to_thread.run_sync(_model_name, app, principal, model)
                if isinstance(model, access.Refusal):
                    return problems.response(model.status, model.code, model.detail)
        # Catalyst of a member takes back the links he made here: which batch it is, api.revert_changeset looks
        own = model is not None and rule is not None and rule.scope == "own_changeset" and \
            model.startswith(authorship.KEEPER_THERE)
        refusal = access.decide(rule, principal, model=model is not None and not own, what=what)
        if refusal is None and rule.scope == "own_changeset":
            refusal = await anyio.to_thread.run_sync(_own_changeset, app, principal, params.get("id"))
        if refusal is None and rule.scope == "own_proposal":
            refusal = await anyio.to_thread.run_sync(_own_proposal, app, principal, params.get("id"))
        if refusal is None and rule.scope == "own_merge":
            refusal = await anyio.to_thread.run_sync(_own_merge, app, principal, params.get("id"))
        if refusal is None and rule.scope == "own_merge_record":
            refusal = await anyio.to_thread.run_sync(_own_merge_record, app, principal, params.get("ref"))
        if refusal is not None:
            return problems.response(refusal.status, refusal.code, refusal.detail, extra=refusal.extra)
        state.update(agent=model or principal.agent, can_write=access.ROLE[principal.role] >= access.MEMBER,
                     grant_agent=None, token=f"team:{principal.token_id}", owner=principal.agent, team=principal,
                     role=principal.role)
        return None

    async def _run_principal(self, scope: Scope):
        """Resolve a run credential against the database: the run must be running, the credential live and unrevoked.
        The principal acts as its run's model agent, read-only for ordinary writes; the link tools check its role."""
        secret = scope.pop(RUN_SECRET)
        principal = await anyio.to_thread.run_sync(_resolve_run, scope.get("app"), secret)
        if principal is None:
            return problems.response(401, "run_credential_invalid", "the run credential is not valid or has expired",
                                     headers={"WWW-Authenticate": "Bearer"})
        scope["state"].update(agent=principal.agent, can_write=False, run_principal=principal,
                              token=f"run:{principal.run_id}")
        return None

    def _own_origin(self, origin: str, scope: Scope, host: str, *, team: bool = False) -> bool:
        value = _origin(origin)
        if value in self.origins or (self.public_origin is not None and value == self.public_origin):
            return True
        # сервер команды за прокси: свой источник — только public_url (схема запроса у службы — http прокси)
        return not team and value == f"{scope['scheme']}://{host.strip().lower()}"




def _too_many(wait: int, detail: str):
    """429 с Retry-After (и для отказов в приглашении — http_team.join)."""
    return problems.response(429, "too_many_requests", f"{detail}: try again in {wait} s",
                             headers={"Retry-After": str(wait)})


def _authenticate(app, secret: str):
    with app.state.pool.connection() as conn:
        return team_.authenticate(conn, secret)


def _refused(app, address: str, key) -> None:
    """Отказ во входе — в журнал доступа (адрес и маршрут, без токена), но не строкой на каждый: access.RefusalBook
    пропускает одну строку на адрес (IPv6 — сеть /64) за окно и не больше PER_MINUTE строк в минуту, остальное
    считает (suppressed_before в следующей строке). Сбой записи не меняет ответ."""
    detail = app.state.refusals.admit(address, "sign_in_refused")
    if detail is None:
        return
    try:
        with app.state.pool.connection() as conn:
            team_.log_refusal(conn, "sign_in_refused", address=address,
                              detail={"route": f"{key[0]} {key[1]}", **detail})
    except Exception:                                 # noqa: BLE001 — журнал доступа не роняет ответ 401
        pass


def forwarded(scope: Scope, cloud) -> str | None:
    """Пришёл ли запрос личной службы через посредника: заголовок посредника (Forwarded, X-Forwarded-*, Tailscale-*,
    CF-Connecting-IP, …) или публичное имя службы в Host. Ответ — что выдало посредника, иначе None. Только у личной
    службы (cloud не None): сервер команды и общая служба стоят за своим прокси законно. Заголовок делает запрос
    только строже — «своим» его не делает ничто, кроме сокета и отсутствия посредника."""
    if cloud is None:
        return None
    for key, _ in scope["headers"]:
        name = key.decode("latin-1").lower()
        if name in FORWARD_HEADERS or name.startswith(FORWARD_PREFIXES):
            return name
    if cloud.public_url:
        public = urlsplit(cloud.public_url).hostname
        if hostname(Headers(scope=scope).get("host", "")) == public:
            return "the public host name"
    return None


def access_key(shown: list[str]) -> str | None:
    """Ключ доступа из заголовков Authorization запроса: ровно один, «Bearer amk_…» или сам ключ; иначе None."""
    if len(shown) != 1:
        return None
    scheme, _, rest = shown[0].strip().partition(" ")
    secret = rest.strip() if scheme.lower() == "bearer" else shown[0].strip()
    return secret if secret.startswith(oauth.KEY_PREFIX) and len(secret) <= 128 else None


def _key_shown(scope: Scope) -> bool:
    """Показан ли в запросе ключ доступа, пусть неверный или не на своём месте: в Authorization, в другом заголовке
    (X-API-Key) или в адресе. Referer не в счёт: это адрес страницы, а не вход."""
    for name, value in scope["headers"]:
        name = name.lower()
        if name == b"authorization" and oauth.KEY_PREFIX.encode() in value or name != b"referer" and _KEY.search(value):
            return True
    return scope["path"] == MCP and _KEY.search(unquote_to_bytes(scope.get("query_string", b""))) is not None


def _own_probe(scope: Scope) -> bool:
    """Запрос сделала сама служба, проверяя новый ключ (http_cloud.check_key). Любой другой X-Amemo-Probe времени
    обращения не прячет: иначе чужой с украденным ключом читал бы базу невидимо."""
    return hmac.compare_digest(Headers(scope=scope).get(seen.PROBE_HEADER, "").encode("utf-8"), OWN_PROBE.encode())


def _key_principal(scope: Scope, secret: str, outside: bool):
    with scope["app"].state.pool.connection() as conn:
        return oauth.authenticate_key(conn, secret, outside=outside, touch=not _own_probe(scope))


def _cloud_principal(app, secret: str, cloud):
    with app.state.pool.connection() as conn:
        return oauth.authenticate(conn, secret, cloud)


def _cloud_known(app, secret: str) -> bool:
    try:
        with app.state.pool.connection() as conn:
            return oauth.known_token(conn, secret)
    except Exception:                       # noqa: BLE001
        return False


def _model_name(app, principal, model: str):
    with app.state.pool.connection() as conn:
        return access.model_name(conn, principal, model)


def _own_merge_record(app, principal, ref):
    with app.state.pool.connection() as conn:
        return access.own_merge_record(conn, principal, ref)


def _own_merge(app, principal, merge_id):
    with app.state.pool.connection() as conn:
        return access.own_merge(conn, principal, merge_id)


def _own_proposal(app, principal, item_id):
    with app.state.pool.connection() as conn:
        return access.own_proposal(conn, principal, item_id)


def _own_changeset(app, principal, changeset_id):
    with app.state.pool.connection() as conn:
        return access.own_changeset(conn, principal, changeset_id)


async def _team_switched(app_state) -> bool:
    """Служба без режима команды: не включили ли его в базе (amemo team init) — не чаще раза в TEAM_PROBE с."""
    probe = getattr(app_state, "team_probe", None)
    if probe is None:
        return False
    return await probe()


def _resolve_run(app, secret: str):
    from ..maintenance import runs

    pool = getattr(getattr(app, "state", None), "pool", None)
    if pool is None:
        return None
    try:
        with pool.connection() as conn:
            return runs.principal(conn, secret)
    except Exception:                       # no table yet, database down: no proof, no principal
        return None


def _origin(origin: str | None) -> str | None:
    if origin is None:
        return None
    value = origin.strip().rstrip("/").lower()
    parts = urlsplit(value)
    return value if parts.scheme and parts.netloc else None        # «null» и мусор не равны ничему


def _ui_path(path: str) -> bool:
    return path in UI_PUBLIC or path.startswith("/ui/")


def _has_body(headers: Headers) -> bool:
    return headers.get("content-length", "0").strip() != "0" or "transfer-encoding" in headers
