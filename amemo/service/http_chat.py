"""Owner-authorized local agent connections and vault conversations."""
from __future__ import annotations

import hashlib
import os

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api, derived
from ..catalyst import limits, scope, spending
from ..agents import accounts, chat, chat_followups, providers, usage
from ..agents.install import amemo_command
from ..maintenance import activation, runs
from . import problems, session
from .app import API, connection, provider
from .http_v1 import _body, _call


def _owner(request):
    if (getattr(request.state, "run_principal", None) is not None
            or not api.is_owner(request.state.agent, request.state.can_write, request.app.state.settings.agent)):
        raise problems.Problem(403, "forbidden", "only the signed-in crystal owner may use their agent accounts")
    return request.state.agent


def _login(request):
    return hashlib.sha256(session.owner(request).encode()).hexdigest()


async def _operate(request, operation):
    try:
        return JSONResponse(await _call(request, operation))
    except chat.ChatError as e:
        raise problems.Problem(e.status, e.code, str(e), **e.extra) from None
    except derived.DerivedError as e:
        raise problems.Problem(e.status, e.code, str(e), **e.detail) from None


async def _scoped(request, work, *, service=False):
    owner = _owner(request)

    def step(conn):
        with scope.operation(conn, owner, service=service):
            return work(conn)
    return await _operate(request, step)


def _activity(request):
    # Set on the event loop before dispatching synchronous database/client work.
    if not hasattr(request.app.state, "keeper_activity"):
        request.app.state.keeper_activity = chat.Activity(tell=request.app.state.relay.talk)
    return request.app.state.keeper_activity


def changed(request, thread):
    """A chat of this person changed: their other windows read it again (the event talk of GET /live)."""
    _activity(request).tell(_login(request), str(thread))


async def agents(request: Request) -> JSONResponse:
    _owner(request)
    env = os.environ
    login, activity = _login(request), _activity(request)
    if request.method == "GET":
        return await _operate(request, lambda c: chat.connections(c, env, login=login, activity=activity))
    body = await _body(request)
    if not {"slot", "profile"} <= body.keys() or body.keys() - {"slot", "profile", "effort", "process_new"}:
        raise problems.Problem(400, "bad_request", "specify a slot and its profile")
    if "process_new" in body and not isinstance(body["process_new"], bool):
        raise problems.Problem(400, "bad_request", "process_new must be boolean")
    effort = body.get("effort")

    def change(conn):
        with spending.journal(conn, asked=True):            # an alias may take one minimal run to become exact
            profile = chat.resolve(body["profile"], accounts.effective(conn, env), effort)
        with conn.transaction():
            chat.configure(conn, body["slot"], profile, env, effort)
            if "process_new" in body and runs.state(conn)["enabled"] != body["process_new"]:
                config = request.app.state.settings.config
                activation.set_enabled(conn, env, body["process_new"], amemo=amemo_command(env)[0],
                                       windows=os.name == "nt", config=str(config) if config else None,
                                       runner=getattr(request.app.state, "schedule_runner", None))
        return chat.connections(conn, env, login=login, activity=activity)
    return await _operate(request, change)


async def conversation(request: Request) -> JSONResponse:
    owner = _owner(request)
    slot, login = request.path_params["slot"], _login(request)
    if slot not in chat.SLOTS:
        raise problems.Problem(404, "not_found", "unknown agent slot")
    if request.method == "POST":
        body = await _body(request)
        required = {"profile", "client_key", "message"}
        if not required <= body.keys() or body.keys() - required - {"task", "thread"}:
            raise problems.Problem(400, "bad_request", "expected profile, client_key and message")
        activity = _activity(request)
        return await _scoped(request, lambda c: chat.respond(
            c, login=login, owner=owner, slot=slot, profile=body["profile"], key=body["client_key"],
            question=body["message"], task=body.get("task", "ask"), activity=activity, env=os.environ,
            search_provider=lambda: provider(request), store=request.app.state.store,
            docs=request.app.state.settings.docs, thread=body.get("thread")))
    thread, activity = request.query_params.get("thread") or None, _activity(request)
    return await _scoped(request, lambda c: chat.history(c, login, slot, request.query_params.get("profile"),
                                                          os.environ, thread=thread, owner=owner, activity=activity))


async def stop(request: Request) -> JSONResponse:
    """POST {client_key} — «Стоп» под вопросом в работе. Без соединения с базой: остановка его не ждёт."""
    _owner(request)
    slot, login, activity, body = _slot(request), _login(request), _activity(request), await _body(request)
    if set(body) != {"client_key"}:
        raise problems.Problem(400, "bad_request", "expected client_key")
    try:
        return JSONResponse(await run_in_threadpool(chat.stop, activity, login, slot, body["client_key"]))
    except chat.ChatError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None


def _slot(request):
    slot = request.path_params["slot"]
    if slot not in chat.SLOTS:
        raise problems.Problem(404, "not_found", "unknown agent slot")
    return slot


async def thread_list(request: Request) -> JSONResponse:
    """Чаты этого человека с Каталистом, свежие первыми (только локальная база)."""
    _owner(request)
    slot, login = _slot(request), _login(request)
    return await _scoped(request, lambda c: chat.threads(c, login, slot))


async def thread_item(request: Request) -> JSONResponse:
    """PATCH {title} — переименовать чат; DELETE — удалить чат со всеми его обменами."""
    _owner(request)
    slot, login, thread = _slot(request), _login(request), str(request.path_params["thread_id"])
    if request.method == "DELETE":
        activity = _activity(request)
        out = await _operate(request, lambda c: chat.delete_thread(c, login, slot, thread, activity))
    else:
        body = await _body(request)
        if set(body) != {"title"}:
            raise problems.Problem(400, "bad_request", "expected title")
        out = await _operate(request, lambda c: chat.rename_thread(c, login, slot, thread, body["title"]))
    changed(request, thread)
    return out


async def thread_followups(request: Request) -> JSONResponse:
    """POST — вопросы под последним ответом чата, если он пришёл без них; уже сохранённые — без вызова модели."""
    owner = _owner(request)
    slot, login, state, activity = _slot(request), _login(request), request.app.state, _activity(request)
    return await _operate(request, lambda c: chat_followups.ask(
        c, state.catalyst_registry, login=login, owner=owner, jobs_owner=state.catalyst_owner, slot=slot,
        thread=str(request.path_params["thread_id"]), activity=activity))


async def starters(request: Request) -> JSONResponse:
    """Первые вопросы пустого чата по состоянию кристалла — без вызова модели."""
    owner = _owner(request)
    return await _scoped(request, lambda c: chat.starters(c, owner))


async def apply_grouping(request: Request) -> JSONResponse:
    owner = _owner(request)
    body = await _body(request)
    if set(body) != {"profile", "proposal_id", "confirm"} or body["confirm"] is not True:
        raise problems.Problem(400, "bad_request", "confirm the proposal shown in this conversation")
    login, activity = _login(request), _activity(request)

    def apply(conn):
        turn = chat.apply_grouping(conn, login=login, owner=owner, slot=request.path_params["slot"],
                                   profile=body["profile"], turn_id=request.path_params["turn_id"],
                                   proposal_id=body["proposal_id"], env=os.environ)
        activity.tell(login, turn["thread"])
        return turn
    return await _scoped(request, apply, service=True)


def _providers(conn, refresh=False):
    """Providers with the system login read from the service environment (for Claude without ANTHROPIC_API_KEY) and
    every provider's accounts from the vault; never a key, only its masked hint."""
    out = providers.listing(accounts.drop_private(os.environ), refresh=refresh)
    mine = accounts.listing(conn)
    current = accounts.effective(conn, os.environ)
    for p in out["providers"]:
        p["client"] = providers.client(p["id"], current)        # у OpenAI — по активной учётной записи
        key = p["id"] if p["id"] in accounts.KEY_PROVIDERS else None
        p["accounts"] = mine[key] if key else [{"id": accounts.SYSTEM, "kind": "system", "label": None,
                                                 "hint": None, "active": True}]
        p["api_keys"] = key is not None
        p["login"] = providers.LOGIN.get(p["id"]) and " ".join(providers.LOGIN[p["id"]])
    return out


async def _accounts(request, operation):
    try:
        return JSONResponse(await _call(request, operation))
    except accounts.AccountError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None


async def provider_list(request: Request) -> JSONResponse:
    _owner(request)
    refresh = request.query_params.get("refresh") == "true"
    return await _accounts(request, lambda c: _providers(c, refresh))


async def provider_models(request: Request) -> JSONResponse:
    _owner(request)
    refresh = request.query_params.get("refresh") == "true"
    name = request.path_params["provider"]
    try:
        out = await _call(request, lambda c: providers.models(name, accounts.effective(c, os.environ),
                                                              refresh=refresh))
    except providers.ProviderError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None
    return JSONResponse(out)


async def provider_usage(request: Request) -> JSONResponse:
    """Расход лимитов по провайдерам (agents.usage): из кэша или, по refresh=true, прочитанный заново. Клиенты
    отвечают до TIMEOUT секунд, ответ ждёт их не дольше usage.WAIT — в пуле потоков, не держит цикл событий.
    Прочитанное остаётся в журнале (catalyst.limits)."""
    _owner(request)
    refresh = request.query_params.get("refresh") == "true"
    chosen = await _call(request, accounts.keyed)
    env = accounts.drop_private(os.environ)

    def read():
        usage.asked()
        out = usage.summary(env, refresh=refresh, keyed=chosen)
        limits.store(lambda: connection(request), out["providers"])
        return out
    return JSONResponse(await run_in_threadpool(read))


async def provider_accounts(request: Request) -> JSONResponse:
    """POST — add an API-key account {label, key} (it becomes active); PUT — choose the active account {active}."""
    _owner(request)
    name = request.path_params["provider"]
    body = await _body(request)
    if request.method == "POST":
        if set(body) != {"label", "key"}:
            raise problems.Problem(400, "bad_request", "expected label and key")
    elif set(body) != {"active"} or not isinstance(body["active"], str):
        raise problems.Problem(400, "bad_request", "expected active: an account id or \"system\"")

    def change(conn):
        if request.method == "POST":
            accounts.add(conn, name, body["label"], body["key"])
        else:
            accounts.activate(conn, name, body["active"])
        providers.reset()                   # model lists and sign-in states follow the chosen account
        return _providers(conn)
    return await _accounts(request, change)


async def provider_account(request: Request) -> JSONResponse:
    _owner(request)

    def change(conn):
        accounts.remove(conn, request.path_params["provider"], request.path_params["account"])
        providers.reset()
        return _providers(conn)
    return await _accounts(request, change)


async def provider_login(request: Request) -> JSONResponse:
    """Open the provider's own sign-in in a terminal of the service computer (Windows), or return the command."""
    _owner(request)
    name = request.path_params["provider"]
    try:
        out = await run_in_threadpool(lambda: providers.login(name, accounts.drop_private(os.environ)))
    except providers.ProviderError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None
    return JSONResponse(out)


ROUTES = [Route(API + "/chat/agents", agents, methods=["GET", "PUT"]),
          Route(API + "/chat/providers", provider_list, methods=["GET"]),
          Route(API + "/chat/usage", provider_usage, methods=["GET"]),
          Route(API + "/chat/providers/{provider}/models", provider_models, methods=["GET"]),
          Route(API + "/chat/providers/{provider}/accounts", provider_accounts, methods=["POST", "PUT"]),
          Route(API + "/chat/providers/{provider}/accounts/{account}", provider_account, methods=["DELETE"]),
          Route(API + "/chat/providers/{provider}/login", provider_login, methods=["POST"]),
          Route(API + "/chat/conversations/{slot}", conversation, methods=["GET", "POST"]),
          Route(API + "/chat/conversations/{slot}/stop", stop, methods=["POST"]),
          Route(API + "/chat/threads/{slot}", thread_list, methods=["GET"]),
          Route(API + "/chat/threads/{slot}/{thread_id}", thread_item, methods=["PATCH", "DELETE"]),
          Route(API + "/chat/threads/{slot}/{thread_id}/followups", thread_followups, methods=["POST"]),
          Route(API + "/chat/starters", starters, methods=["GET"]),
          Route(API + "/chat/conversations/{slot}/turns/{turn_id:uuid}/apply", apply_grouping, methods=["POST"])]
