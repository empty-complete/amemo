"""Owner-authorized local agent connections and vault conversations."""
from __future__ import annotations

import hashlib
import os

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api, derived
from ..agents import chat, providers
from ..agents.install import amemo_command
from ..maintenance import activation, runs
from . import problems, session
from .app import API, provider
from .http_v1 import _body, _call


def _owner(request):
    if (getattr(request.state, "run_principal", None) is not None
            or not api.is_owner(request.state.agent, request.state.can_write, request.app.state.settings.agent)):
        raise problems.Problem(403, "forbidden", "only the signed-in vault owner may use their agent accounts")
    return request.state.agent


def _login(request):
    return hashlib.sha256(session.owner(request).encode()).hexdigest()


async def _operate(request, operation):
    try:
        return JSONResponse(await _call(request, operation))
    except chat.ChatError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None
    except derived.DerivedError as e:
        raise problems.Problem(e.status, e.code, str(e), **e.detail) from None


def _activity(request):
    # Set on the event loop before dispatching synchronous database/client work.
    if not hasattr(request.app.state, "keeper_activity"):
        request.app.state.keeper_activity = chat.Activity()
    return request.app.state.keeper_activity


async def agents(request: Request) -> JSONResponse:
    _owner(request)
    env = os.environ
    login, activity = _login(request), _activity(request)
    if request.method == "GET":
        return await _operate(request, lambda c: chat.connections(c, env, login=login, activity=activity))
    body = await _body(request)
    if not {"slot", "profile"} <= body.keys() or body.keys() - {"slot", "profile", "process_new"}:
        raise problems.Problem(400, "bad_request", "specify a slot and its profile")
    if "process_new" in body and not isinstance(body["process_new"], bool):
        raise problems.Problem(400, "bad_request", "process_new must be boolean")

    def change(conn):
        profile = chat.resolve(body["profile"], env)
        with conn.transaction():
            chat.configure(conn, body["slot"], profile, env)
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
        if not required <= body.keys() or body.keys() - required - {"task"}:
            raise problems.Problem(400, "bad_request", "expected profile, client_key and message")
        activity = _activity(request)
        return await _operate(request, lambda c: chat.respond(
            c, login=login, owner=owner, slot=slot, profile=body["profile"], key=body["client_key"],
            question=body["message"], task=body.get("task", "ask"), activity=activity, env=os.environ,
            search_provider=lambda: provider(request)))
    operation = chat.clear if request.method == "DELETE" else chat.history
    return await _operate(request, lambda c: operation(c, login, slot, request.query_params.get("profile"), os.environ))


async def apply_grouping(request: Request) -> JSONResponse:
    owner = _owner(request)
    body = await _body(request)
    if set(body) != {"profile", "proposal_id", "confirm"} or body["confirm"] is not True:
        raise problems.Problem(400, "bad_request", "confirm the proposal shown in this conversation")
    return await _operate(request, lambda c: chat.apply_grouping(
        c, login=_login(request), owner=owner, slot=request.path_params["slot"], profile=body["profile"],
        turn_id=request.path_params["turn_id"], proposal_id=body["proposal_id"], env=os.environ))


async def provider_list(request: Request) -> JSONResponse:
    _owner(request)
    refresh = request.query_params.get("refresh") == "true"
    return JSONResponse(await run_in_threadpool(lambda: providers.listing(os.environ, refresh=refresh)))


async def provider_models(request: Request) -> JSONResponse:
    _owner(request)
    refresh = request.query_params.get("refresh") == "true"
    name = request.path_params["provider"]
    try:
        out = await run_in_threadpool(lambda: providers.models(name, os.environ, refresh=refresh))
    except providers.ProviderError as e:
        raise problems.Problem(e.status, e.code, str(e)) from None
    return JSONResponse(out)


ROUTES = [Route(API + "/chat/agents", agents, methods=["GET", "PUT"]),
          Route(API + "/chat/providers", provider_list, methods=["GET"]),
          Route(API + "/chat/providers/{provider}/models", provider_models, methods=["GET"]),
          Route(API + "/chat/conversations/{slot}", conversation, methods=["GET", "POST", "DELETE"]),
          Route(API + "/chat/conversations/{slot}/turns/{turn_id:uuid}/apply", apply_grouping, methods=["POST"])]
