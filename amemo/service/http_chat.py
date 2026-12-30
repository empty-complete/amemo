"""Owner-authorized local agent connections and vault conversations."""
from __future__ import annotations

import hashlib
import os
import shutil
import threading
import uuid
from urllib.parse import quote

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import api, derived
from ..catalyst import jobs, limits, scope, spending
from ..agents import accounts, chat, chat_files, chat_followups, chat_note, own_model, providers, usage
from ..agents.install import amemo_command
from ..maintenance import activation, runs
from . import problems, session
from .app import API, connection, provider
from .http_v1 import FILE_HEADERS, _Upload, _body, _boundary, _call, _receive


PLACE = ("crystal", "folder")               # where a note out of a talk goes


def _owner(request):
    if (getattr(request.state, "run_principal", None) is not None
            or not api.is_owner(request.state.agent, request.state.can_write, request.app.state.settings.agent)):
        raise problems.Problem(403, "forbidden", "only the signed-in crystal owner may use their agent accounts")
    return request.state.agent


def _by_hand(request):
    """A request of the page itself: only what the person sent there is written as their own words at once."""
    try:
        session.person_only(request, "notes of a talk")
    except problems.Problem:
        return False
    return True


def _word(exc):
    """The code of a refusal: the page has its words (error.code)."""
    return exc.code if isinstance(exc, chat.ChatError) else problems.to_problem(exc).code


def _login(request):
    return hashlib.sha256(session.owner(request).encode()).hexdigest()


async def _operate(request, operation):
    def run(conn):
        providers.restore_pictures(request.app.state.settings.state)
        return operation(conn)

    try:
        return JSONResponse(await _call(request, run))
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

    def connections(conn):
        return chat.connections(conn, env, login=login, activity=activity, jobs_owner=request.app.state.catalyst_owner)

    if request.method == "GET":
        return await _operate(request, connections)
    body = await _body(request)
    flags = {"process_new", "background"}
    if not {"slot", "profile"} <= body.keys() or body.keys() - {"slot", "profile", "effort"} - flags:
        raise problems.Problem(400, "bad_request", "specify a slot and its profile")
    for flag in sorted(flags & body.keys()):
        if not isinstance(body[flag], bool):
            raise problems.Problem(400, "bad_request", f"{flag} must be boolean")
    if isinstance(body["profile"], str) and body["profile"].startswith("own:"):
        session.person_only(request, "choosing a model for the panel")
        if "process_new" in body:
            raise problems.Problem(400, "bad_request", "this choice does not configure background work")
    effort = body.get("effort")

    def change(conn):
        profile = body["profile"]
        if not chat.managed_profile(body["slot"], env):
            with spending.journal(conn, asked=True):        # never start a client for a locked choice
                profile = chat.resolve(profile, accounts.effective(conn, env), effort)
        with conn.transaction():
            chat.configure(conn, body["slot"], profile, env, effort, body.get("background", False))
            if "process_new" in body and runs.state(conn)["enabled"] != body["process_new"]:
                config = request.app.state.settings.config
                activation.set_enabled(conn, env, body["process_new"], amemo=amemo_command(env)[0],
                                       windows=os.name == "nt", config=str(config) if config else None,
                                       runner=getattr(request.app.state, "schedule_runner", None))
        return connections(conn)
    return await _operate(request, change)


async def panel_model(request: Request) -> JSONResponse:
    session.person_only(request, "the panel model")
    _owner(request)
    checks = request.app.state.own_model_checks
    if request.method == "DELETE":
        return await _operate(request, checks.remove)
    if request.method in ("POST", "PUT"):
        body = await _body(request)
        change = checks.test if request.method == "POST" else checks.save
        return await _operate(request, lambda c: change(c, body))
    return await _operate(request, own_model.read)


async def upload(request: Request) -> JSONResponse:
    session.person_only(request, "chat attachments")
    _owner(request)
    login, root = _login(request), request.app.state.catalyst_registry.chat_files
    boundary = _boundary(request, "chat", chat_files.LIMIT)
    folder = root / str(uuid.uuid4())

    def prepare(conn):
        chat_files.sweep(conn, root)
        if root.parent.is_symlink() or root.is_symlink():
            raise OSError
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        folder.mkdir(mode=0o700)

    try:
        await _call(request, prepare)
        incoming = _Upload(folder / "data", what="chat", hint="one field file is required", limit=chat_files.LIMIT)
        await _receive(request, boundary, incoming)
        meta = await run_in_threadpool(chat_files.save, folder, login, incoming.filename)
        return JSONResponse(meta, status_code=201, headers={"Cache-Control": "no-store"})
    except BaseException as exc:
        shutil.rmtree(folder, ignore_errors=True)
        if isinstance(exc, chat.ChatError):
            raise problems.Problem(exc.status, exc.code, str(exc), **exc.extra) from None
        if isinstance(exc, OSError):
            raise problems.Problem(503, "upload_failed", "the upload could not be saved") from None
        raise


async def file_item(request: Request) -> Response:
    session.person_only(request, "chat attachments")
    _owner(request)
    login, root = _login(request), request.app.state.catalyst_registry.chat_files
    key = request.path_params["id"]
    try:
        if request.method == "DELETE":
            await _call(request, lambda c: chat_files.remove(c, root, login, key))
            return Response(status_code=204)
        meta, raw = await run_in_threadpool(chat_files.download, root, login, key)
    except chat.ChatError as exc:
        raise problems.Problem(exc.status, exc.code, str(exc), **exc.extra) from None
    except OSError:
        raise problems.Problem(503, "file_gone", "the file is unavailable") from None
    how = "inline" if meta["kind"] == "image" or meta["type"] == "application/pdf" else "attachment"
    return Response(raw, media_type=meta["type"], headers={
        **FILE_HEADERS, "Cache-Control": "private, no-store",
        "Content-Disposition": f"{how}; filename*=UTF-8''{quote(meta['name'], safe='')}"})


async def conversation(request: Request) -> JSONResponse:
    owner = _owner(request)
    slot, login = request.path_params["slot"], _login(request)
    root = request.app.state.catalyst_registry.chat_files
    if slot not in chat.SLOTS:
        raise problems.Problem(404, "not_found", "unknown agent slot")
    if request.method == "POST":
        body = await _body(request)
        required = {"profile", "client_key", "message"}
        if isinstance(body.get("profile"), str) and body["profile"].startswith("own:"):
            session.person_only(request, "asking the panel model")
        if "files" in body:
            session.person_only(request, "chat attachments")
        if (not required <= body.keys()
                or body.keys() - required - {"task", "thread", "files", "repeat_pictures", "seen", "selected", "write",
                                             *PLACE}
                or not isinstance(body.get("files", []), list)):
            await run_in_threadpool(chat_files.forget_pictures, root, login, body.get("files"))
            raise problems.Problem(400, "bad_request", "expected profile, client_key and message")
        activity, state = _activity(request), request.app.state

        def answer(conn):
            with scope.operation(conn, owner):
                turn = chat.respond(
                    conn, login=login, owner=owner, slot=slot, profile=body["profile"], key=body["client_key"],
                    question=body["message"], task=body.get("task", "ask"), activity=activity, env=os.environ,
                    search_provider=lambda: provider(request), store=state.store, docs=state.settings.docs,
                    thread=body.get("thread"), files=body.get("files"), root=root,
                    repeat_pictures=body.get("repeat_pictures", False), seen=body.get("seen"),
                    selected=body.get("selected"), write=body.get("write", False))
            offer = turn["offer"] or {}
            if (offer.get("how"), offer.get("state")) != ("said", "offered") or not _by_hand(request):
                return turn
            # the words are the person's own and so is the place: outside of the rights of Catalyst
            turn = chat_note.at_once(conn, state.store, state.settings.docs, turn, login=login, owner=owner,
                                     slot=slot, place={k: body[k] for k in PLACE if k in body},
                                     provider=provider(request), code=_word)
            if turn["offer"]["state"] == "written":
                state.capture_work.wake.set()               # «свяжи с …» in it is a request like in any note
                activity.tell(login, turn["thread"])
            return turn
        return await _operate(request, answer)
    thread, activity = request.query_params.get("thread") or None, _activity(request)
    return await _scoped(request, lambda c: chat.history(c, login, slot, request.query_params.get("profile"),
                                                          os.environ, thread=thread, owner=owner,
                                                          activity=activity, root=root))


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


async def growing(request: Request) -> JSONResponse:
    """GET — the question in work: its stage and the whole pieces of its answer so far. 404 — it is not in work."""
    _owner(request)
    slot, login, activity = _slot(request), _login(request), _activity(request)
    try:
        return JSONResponse(await run_in_threadpool(chat.growing, activity, login, slot,
                                                    request.path_params["turn_id"]))
    except chat.ChatError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None


async def note(request: Request) -> JSONResponse:
    """The card under an exchange. POST {text, title?, links?, crystal?, folder?} — «Записать»: the record of the
    person; also for an answer nobody made a card of. PATCH {left} — × on it, «Вернуть», and «Отменить» of a written
    one."""
    session.person_only(request, "notes of a talk")
    owner, slot, login, body = _owner(request), _slot(request), _login(request), await _body(request)
    state, activity, turn = request.app.state, _activity(request), request.path_params["turn_id"]
    if body.keys() - ({"text", "title", "links", *PLACE} if request.method == "POST" else {"left"}):
        raise problems.Problem(400, "bad_request", "expected the text of the note, its title, links and place")

    def change(conn):
        if request.method == "POST":
            now = chat_note.write(conn, state.store, state.settings.docs, login=login, owner=owner, slot=slot,
                                  turn=turn, body=body, provider=provider(request))
        else:
            now = chat_note.leave(conn, login=login, owner=owner, slot=slot, turn=turn, left=body.get("left"))
        activity.tell(login, now["thread"])                 # every window of the person shows the same card
        return now
    return await _operate(request, change)


def _slot(request):
    slot = request.path_params["slot"]
    if slot not in chat.SLOTS:
        raise problems.Problem(404, "not_found", "unknown agent slot")
    return slot


async def thread_list(request: Request) -> JSONResponse:
    """Чаты этого человека с Каталистом, свежие первыми (только локальная база)."""
    owner = _owner(request)
    slot, login = _slot(request), _login(request)
    root = request.app.state.catalyst_registry.chat_files
    return await _scoped(request, lambda c: chat.threads(c, login, slot, owner=owner, root=root))


async def thread_item(request: Request) -> JSONResponse:
    """PATCH {title} — переименовать чат; DELETE — удалить чат со всеми его обменами."""
    owner = _owner(request)
    slot, login, thread = _slot(request), _login(request), str(request.path_params["thread_id"])
    if request.method == "DELETE":
        activity = _activity(request)
        root = request.app.state.catalyst_registry.chat_files
        out = await _operate(request, lambda c: chat.delete_thread(c, login, slot, thread, activity, owner=owner,
                                                                   root=root))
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


_login_lock = threading.Lock()


def _providers(conn, state, refresh=False):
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
    # Opening the login terminal is not proof of success. Only a change seen by this service is.
    woke = []
    with _login_lock:
        absent = getattr(state, "signed_out_clients", set())
        for p in out["providers"]:
            if not any(a["active"] and a["kind"] == "system" for a in p["accounts"]):
                continue
            client = p["client"]
            if not p["installed"] or p["account"]["state"] == "signed_out":
                absent.add(client)
            elif p["account"]["state"] == "signed_in" and client in absent:
                absent.remove(client)
                woke.append(client)
        state.signed_out_clients = absent
    if woke:
        jobs.signed_in(conn, state.catalyst_owner, woke)
    return out


async def _accounts(request, operation):
    try:
        return JSONResponse(await _call(request, operation))
    except accounts.AccountError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None


async def provider_list(request: Request) -> JSONResponse:
    _owner(request)
    refresh = request.query_params.get("refresh") == "true"

    return await _accounts(request, lambda c: _providers(c, request.app.state, refresh))


async def provider_models(request: Request) -> JSONResponse:
    _owner(request)
    refresh = request.query_params.get("refresh") == "true"
    name = request.path_params["provider"]
    try:
        state = request.app.state.settings.state
        out = await _call(request, lambda c: providers.models(name, accounts.effective(c, os.environ),
                                                              refresh=refresh, state=state))
    except providers.ProviderError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None
    return JSONResponse(out)


async def provider_usage(request: Request) -> JSONResponse:
    """Расход лимитов по провайдерам (agents.usage): из кэша или, по refresh=true, прочитанный заново. Клиенты
    отвечают до TIMEOUT секунд, ответ ждёт их не дольше usage.WAIT — в пуле потоков, не держит цикл событий.
    Прочитанное остаётся в журнале (catalyst.limits). once=true — «Расходы» при выключенной полосе: место читает лимит
    для себя, обходы за ним не следят."""
    _owner(request)
    refresh, once = (request.query_params.get(name) == "true" for name in ("refresh", "once"))
    chosen = await _call(request, accounts.keyed)
    env = accounts.drop_private(os.environ)

    def read():
        if not once:
            usage.asked()
        out = usage.summary(env, refresh=refresh, keyed=chosen)
        limits.store(lambda: connection(request), out["providers"])
        return out
    return JSONResponse(await run_in_threadpool(read))


async def provider_accounts(request: Request) -> JSONResponse:
    """POST — add an API-key account {label, key} (it becomes active) after its provider was asked about the key;
    PUT — choose the active account {active}."""
    _owner(request)
    name = request.path_params["provider"]
    body = await _body(request)
    if request.method == "POST":
        if set(body) != {"label", "key"}:
            raise problems.Problem(400, "bad_request", "expected label and key")
        if await run_in_threadpool(providers.key_refused, name, body["key"]):
            raise problems.Problem(400, "invalid_key", "the provider does not know this key")
    elif set(body) != {"active"} or not isinstance(body["active"], str):
        raise problems.Problem(400, "bad_request", "expected active: an account id or \"system\"")

    def change(conn):
        if request.method == "POST":
            accounts.add(conn, name, body["label"], body["key"])
        else:
            accounts.activate(conn, name, body["active"])
        providers.reset()                   # model lists and sign-in states follow the chosen account
        return _providers(conn, request.app.state)
    return await _accounts(request, change)


async def provider_account(request: Request) -> JSONResponse:
    _owner(request)

    def change(conn):
        accounts.remove(conn, request.path_params["provider"], request.path_params["account"])
        providers.reset()
        return _providers(conn, request.app.state)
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


ROUTES = [Route(API + "/chat/files", upload, methods=["POST"]),
          Route(API + "/chat/files/{id:uuid}", file_item, methods=["GET", "DELETE"]),
          Route(API + "/chat/agents", agents, methods=["GET", "PUT"]),
          Route(API + "/chat/own-model", panel_model, methods=["GET", "PUT", "DELETE"]),
          Route(API + "/chat/own-model/check", panel_model, methods=["POST"]),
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
          Route(API + "/chat/conversations/{slot}/turns/{turn_id:uuid}/events", growing, methods=["GET"]),
          Route(API + "/chat/conversations/{slot}/turns/{turn_id:uuid}/note", note, methods=["POST", "PATCH"]),
          Route(API + "/chat/conversations/{slot}/turns/{turn_id:uuid}/apply", apply_grouping, methods=["POST"])]
