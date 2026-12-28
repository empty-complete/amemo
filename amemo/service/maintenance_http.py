"""Background maintenance over HTTP (the Settings screen): GET/PUT /api/v1/maintenance, POST /api/v1/maintenance/run,
POST /api/v1/maintenance/stop (the running pass ends after the record it is at, runner.Wish), GET
/api/v1/maintenance/progress (what a running pass is doing, with record titles: the crystal owner only), POST
/api/v1/records/{ref}/compare (one record is compared with its document now; «Перепроверить» at a record does it too).

Anyone with read access sees MaintenanceStatus (amemo/maintenance/status.py). Only a person with write access turns
maintenance on or off, pauses it, chooses the agents, turns checking by another model on or off, or starts a pass. A pass runs in a background thread on its
own connection; app.state.maintenance_pass replaces it in tests, so no real agent client ever starts there.
"""
from __future__ import annotations

import os
import threading
from functools import partial

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api, identity
from . import problems

API = "/api/v1"
KEYS = {"enabled", "paused", "allow_clarity", "independent_review", "keeper_writes", "auto_merge", "linker",
        "reviewer", "catalyst_verifies", "verify_budget", "tidies", "when", "week_share", "offers"}
SWITCHES = ("enabled", "paused", "allow_clarity", "independent_review", "keeper_writes", "auto_merge",
            "catalyst_verifies", "tidies", "offers")
SYNTHETIC_ENV = "AMEMO_MAINTENANCE_SYNTHETIC"     # UI tests: a fake status in memory; no database writes, no agents


def _synthetic(app) -> dict | None:
    """The in-memory status of synthetic mode (status.synthetic(kind)), or None in normal operation."""
    kind = os.environ.get(SYNTHETIC_ENV, "").strip()
    if not kind:
        return None
    if getattr(app.state, "maintenance_synthetic", None) is None:
        from ..maintenance import status

        app.state.maintenance_synthetic = status.synthetic(kind)
    return app.state.maintenance_synthetic


def _synthetic_apply(fake: dict, body: dict) -> dict:
    from ..maintenance import runner

    for key in (*SWITCHES, "when", "week_share"):
        if key in body:
            fake[key] = body[key]
    if "verify_budget" in body:
        fake["verification"]["budget"] = body["verify_budget"]
    if "catalyst_verifies" in body:
        fake["verification"]["enabled"] = body["catalyst_verifies"]
    if "independent_review" in body:              # the keeper reviews its own proposals unless the option is on
        keeper = fake["executors"]["linker"]
        fake["executors"]["reviewer"] = (
            {"client": "codex", "model": "gpt-5.5-codex", "source": "default", "available": True, "reason": None}
            if body["independent_review"] else {**keeper, "source": "keeper"})
    for role in ("linker", "reviewer"):
        if role in body:
            spec = body[role] or runner.DEFAULTS[role]
            client, _, model = spec.partition(":")
            fake["executors"][role] = {"client": client, "model": model,
                                       "source": "settings" if body[role] else "default",
                                       "available": True, "reason": None}
    if fake["state"] != "running":
        fake["state"] = "paused" if fake["paused"] else "idle" if fake["enabled"] else "off"
    return fake


def _synthetic_run(fake: dict) -> dict:
    return _synthetic_end(fake, "paused" if fake["paused"] else "done", ["paused"] if fake["paused"] else [])


def _synthetic_stop(fake: dict) -> dict:
    from ..maintenance import status

    if fake["state"] != "running":
        return fake
    fake["state"] = "idle"
    for run in fake["runs"]:
        if run["state"] == "running":
            run.update(state="done", reason="stopped", label=status.RUN_LABELS[run["role"], "done"],
                       finished_at="2026-12-04T03:35:00+00:00")
    return _synthetic_end(fake, "partial", ["stopped"])


def _synthetic_end(fake: dict, result: str, reasons: list[str]) -> dict:
    from ..maintenance import runner

    fake["last_run"] = {"started_at": "2026-12-04T03:30:00+00:00", "finished_at": "2026-12-04T03:35:00+00:00",
                        "result": result, "label": runner.label({"result": result}), "reasons": reasons,
                        "reason_labels": [runner.reason_label(r) for r in reasons]}
    return fake


def _person_writer(request: Request, what: str) -> None:
    if not request.state.agent.startswith("person:"):
        raise api.Forbidden(f"only a person (person:) {what}, not {request.state.agent}")
    if not request.state.can_write:
        raise api.ReadOnly(f"the login {request.state.agent} is read-only")


def _status(app) -> dict:
    from ..catalyst import scope
    from ..maintenance import schedule, status

    with app.state.pool.connection() as conn, scope.operation(conn, app.state.settings.agent, service=True):
        config = app.state.settings.config
        # the OS scheduler at most once a minute (schedule.REMEMBERED); a change in the settings forgets the answer
        return status.status(conn, os.environ, config=str(config) if config else None, present=schedule.REMEMBERED)


def _spec(value):
    from ..maintenance import attest, runner

    if value is None:
        return None
    if not isinstance(value, str):
        raise problems.Problem(400, "bad_request", "an executor is \"client:exact-model\" or null")
    client, _, model = value.partition(":")
    if client not in runner.SUPPORTED:
        raise problems.Problem(400, "executor_unsupported", f"client {client!r}: use one of "
                               f"{', '.join(runner.SUPPORTED)}")
    try:
        attest.pin(model, client=client)
    except attest.Unpinned as e:
        raise problems.Problem(400, "model_unpinned", str(e)) from None
    return value


def _apply(app, body: dict) -> dict:
    from ..agents.install import amemo_command
    from ..maintenance import activation, runs

    with app.state.pool.connection() as conn:
        if "enabled" in body:           # one owner action: the switch and the vault's daily schedule together
            config = app.state.settings.config
            activation.set_enabled(conn, os.environ, body["enabled"], amemo=amemo_command(os.environ)[0],
                                   windows=os.name == "nt", runner=getattr(app.state, "schedule_runner", None),
                                   config=str(config) if config else None)
        if "allow_clarity" in body:
            runs.set_flags(conn, allow_clarity=body["allow_clarity"])
        if "independent_review" in body:
            runs.set_flags(conn, independent_review=body["independent_review"])
        if "keeper_writes" in body:
            runs.set_flags(conn, keeper_writes=body["keeper_writes"])
        if "catalyst_verifies" in body:
            runs.set_flags(conn, catalyst_verifies=body["catalyst_verifies"])
        if "verify_budget" in body:
            runs.set_verify_budget(conn, body["verify_budget"])
        if "auto_merge" in body:
            runs.set_flags(conn, auto_merge=body["auto_merge"])
        if "tidies" in body:
            with conn.transaction():
                runs.set_flags(conn, tidies=body["tidies"])
                if body["tidies"]:
                    # Accepting the offer in New and enabling the same switch in Settings settle it for good.
                    person = identity.ensure(conn, app.state.settings.agent)
                    conn.execute("INSERT INTO need_mark (person, key, seen_at) VALUES (%s, 'tidy:old', now()) "
                                 "ON CONFLICT (person, key) DO UPDATE SET seen_at = now()", (person,))
        if "when" in body:
            runs.set_when(conn, body["when"])
        if "week_share" in body:
            runs.set_week_share(conn, body["week_share"])
        if "offers" in body:
            runs.set_flags(conn, offers=body["offers"])
        if "paused" in body:
            runs.set_flags(conn, paused=body["paused"])
        for role in ("linker", "reviewer"):
            if role in body:
                runs.set_executor(conn, role, body[role])
    return _status(app)


async def get_maintenance(request: Request) -> JSONResponse:
    fake = _synthetic(request.app)
    if fake is not None:
        return JSONResponse(fake)
    return JSONResponse(await run_in_threadpool(_status, request.app))


async def put_maintenance(request: Request) -> JSONResponse:
    from ..maintenance import runs

    _person_writer(request, "changes background maintenance")
    try:
        body = await request.json()
    except ValueError:
        raise problems.Problem(400, "bad_request", "the body is not JSON") from None
    if not isinstance(body, dict) or not body or set(body) - KEYS:
        raise problems.Problem(400, "bad_request", f"body: one or more of {', '.join(sorted(KEYS))}")
    if (body.keys() - {"enabled", "paused"}
            and request.state.agent != request.app.state.settings.agent):
        raise api.Forbidden("only the crystal owner changes agent connections, checking by another model, the "
                            "wording-edit permission, Catalyst's own notes, merging of duplicates, "
                            "Catalyst's verification, tidying of records, or when and how much he works by himself")
    for key in SWITCHES:
        if key in body and not isinstance(body[key], bool):
            raise problems.Problem(400, "bad_request", f"{key}: true or false")
    if "when" in body and body["when"] not in runs.WHEN:
        raise problems.Problem(400, "bad_request", f"when: one of {', '.join(runs.WHEN)}")
    if "week_share" in body and body["week_share"] not in (None, *runs.WEEK_SHARES):
        raise problems.Problem(400, "bad_request", f"week_share: one of {', '.join(map(str, runs.WEEK_SHARES))}, "
                               "or null")
    if "verify_budget" in body and (isinstance(body["verify_budget"], bool) or not isinstance(body["verify_budget"], int)
                                    or not 1 <= body["verify_budget"] <= 500):
        raise problems.Problem(400, "bad_request", "verify_budget: an integer from 1 to 500")
    for role in ("linker", "reviewer"):
        if role in body:
            body[role] = _spec(body[role])
    fake = _synthetic(request.app)
    if fake is not None:
        return JSONResponse(_synthetic_apply(fake, body))
    return JSONResponse(await run_in_threadpool(_apply, request.app, body))


def _lease_free(app) -> bool:
    with app.state.pool.connection() as conn:
        row = conn.execute("SELECT holder IS NULL OR held_until < now() FROM maintenance_state WHERE id = 1").fetchone()
    return bool(row and row[0])


def start_pass(app) -> None:
    """One manual pass in a background thread; the runner takes the lease itself (a second one gets lease_held)."""
    def work():
        from ..agents.install import amemo_command
        from ..maintenance import runner
        from .app import choose_provider

        env, provider = dict(os.environ), choose_provider(app.state)
        with app.state.pool.connection() as conn:
            runner.run_once(conn, env, amemo=amemo_command(env)[0], scheduled=False, owner=app.state.settings.agent,
                            semantic_ok=provider is not None, provider=provider)

    threading.Thread(target=work, name="amemo-maintain", daemon=True).start()


async def run_maintenance(request: Request) -> JSONResponse:
    _person_writer(request, "starts a maintenance pass")
    app = request.app
    fake = _synthetic(app)
    if fake is not None:
        if fake["state"] == "running":
            raise problems.Problem(409, "maintenance_running", "a maintenance pass is already running")
        return JSONResponse(_synthetic_run(fake), status_code=202)
    if not await run_in_threadpool(_lease_free, app):
        raise problems.Problem(409, "maintenance_running", "a maintenance pass is already running")
    (getattr(app.state, "maintenance_pass", None) or start_pass)(app)
    return JSONResponse(await run_in_threadpool(_status, app), status_code=202)


def start_compare(app, item: str) -> None:
    """One comparison in a background thread, as start_pass; app.state.maintenance_compare replaces it in tests."""
    def work():
        from ..agents.install import amemo_command
        from ..maintenance import runner

        env = dict(os.environ)
        with app.state.pool.connection() as conn:
            runner.compare_one(conn, env, item, amemo=amemo_command(env)[0], owner=app.state.settings.agent)

    threading.Thread(target=work, name="amemo-compare", daemon=True).start()


# the words of the screen for a program that cannot work (agents.chat says the same of a talk)
NO_AGENT = {"executor_missing": "agent_missing", "auth_required": "agent_signed_out"}


def _ask_to_compare(app, ref: str, agent: str, *, pretend: bool) -> dict:
    from ..agents import accounts
    from ..catalyst import scope
    from ..maintenance import runner, verify

    with app.state.pool.connection() as conn, scope.operation(conn, app.state.settings.agent, service=True):
        problem = None if pretend else runner.configured(conn, accounts.effective(conn, os.environ))["linker"].problem
        if problem:
            raise api.Conflict("Catalyst has no agent that can work now", code=NO_AGENT.get(problem, problem))
        return verify.ask(conn, ref, agent=agent)


def _compare(app, item: str) -> None:
    (getattr(app.state, "maintenance_compare", None) or start_compare)(app, item)


async def compare_too(app, ref: str, agent: str) -> None:
    """One press «Перепроверить» at a record is his second look (http_notes.again) and this comparing. Nothing to
    compare it with, or no agent that can work now, is no refusal here: the second look is asked for already. While a
    pass runs, the item waits in the queue."""
    if _synthetic(app) is not None:
        return
    try:
        asked = await run_in_threadpool(partial(_ask_to_compare, app, ref, agent, pretend=False))
    except api.Conflict:
        return
    if await run_in_threadpool(_lease_free, app):
        _compare(app, asked["item"])


async def compare_record(request: Request) -> JSONResponse:
    """Catalyst compares this record with its document now, whatever the daily work is set to. The answer names the
    item; what came of it is read there. If the run fails, the next pass takes the item."""
    _owner(request, "has a record compared with its document")
    app, fake = request.app, _synthetic(request.app)
    busy = fake["state"] == "running" if fake is not None else not await run_in_threadpool(_lease_free, app)
    if busy:
        raise problems.Problem(409, "maintenance_running", "a maintenance pass is already running")
    asked = await run_in_threadpool(partial(_ask_to_compare, app, request.path_params["ref"], request.state.agent,
                                            pretend=fake is not None))
    if fake is None:
        _compare(app, asked["item"])
    return JSONResponse(asked, status_code=202)


def _stop(app) -> dict:
    from ..maintenance import runs

    with app.state.pool.connection() as conn:
        runs.ask_stop(conn)
    return _status(app)


async def stop_maintenance(request: Request) -> JSONResponse:
    """«Пауза» of the running pass; without one the answer is the same status."""
    _person_writer(request, "stops a maintenance pass")
    fake = _synthetic(request.app)
    if fake is not None:
        return JSONResponse(_synthetic_stop(fake))
    return JSONResponse(await run_in_threadpool(_stop, request.app))


def _owner(request: Request, what: str) -> None:
    """Владелец в своей сессии (session.person_only: cookie приложения), а не токен с его именем и не модель."""
    from . import session

    _person_writer(request, what)
    session.person_only(request, what)


def _with_conn(app, work):
    with app.state.pool.connection() as conn:
        return work(conn)


async def list_lessons(request: Request) -> JSONResponse:
    """Служебная память Каталиста (agents.lessons) и найденные заметки не по правилам — только владельцу."""
    _owner(request, "reads Catalyst's lessons")
    from ..agents import lessons

    return JSONResponse({"items": await run_in_threadpool(_with_conn, request.app, lessons.listing)})


async def delete_lesson(request: Request) -> JSONResponse:
    _owner(request, "deletes Catalyst's lessons")
    from ..agents import lessons

    await run_in_threadpool(_with_conn, request.app, lambda c: lessons.remove(c, request.path_params["id"]))
    return JSONResponse({"deleted": request.path_params["id"]})


async def list_flagged_notes(request: Request) -> JSONResponse:
    _owner(request, "reads Catalyst's flagged notes")
    from ..agents import lessons

    return JSONResponse({"items": await run_in_threadpool(_with_conn, request.app, lessons.flagged)})


async def decide_flagged_note(request: Request) -> JSONResponse:
    _owner(request, "decides on Catalyst's flagged notes")
    from ..agents import lessons

    action = lessons.move if request.url.path.endswith("/move") else lessons.keep
    agent = request.state.agent
    return JSONResponse(await run_in_threadpool(
        _with_conn, request.app, lambda c: action(c, request.path_params["ref"], agent=agent)))
IDLE_PROGRESS = {"running": False, "run": None, "phase": None, "total": None, "seen": 0, "recent": [], "events": [],
                 "proposed": None, "last": None}


def _progress(app) -> dict:
    from ..catalyst import scope
    from ..maintenance import progress

    with app.state.pool.connection() as conn, scope.operation(conn, app.state.settings.agent, service=True):
        return progress.progress(conn)


async def get_progress(request: Request) -> JSONResponse:
    """The running pass for Catalyst's crystal and the progress line: record titles go to the crystal owner only."""
    if request.state.agent != request.app.state.settings.agent:
        raise api.Forbidden("only the crystal owner sees what a maintenance pass is reading")
    fake = _synthetic(request.app)
    if fake is not None:
        return JSONResponse({**IDLE_PROGRESS, "running": fake["state"] == "running"})
    return JSONResponse(await run_in_threadpool(_progress, request.app))


async def list_passes(request: Request) -> JSONResponse:
    """«Журнал»: the passes of the last 30 days and what came out of each (maintenance.passes); the owner only."""
    _owner(request, "reads the log of the background work")
    from ..maintenance import passes

    fake = _synthetic(request.app) is not None
    return JSONResponse({"items": [] if fake else await run_in_threadpool(_with_conn, request.app, passes.passes)})


ROUTES = [
    Route(f"{API}/maintenance", get_maintenance, methods=["GET"]),
    Route(f"{API}/maintenance", put_maintenance, methods=["PUT"]),
    Route(f"{API}/maintenance/run", run_maintenance, methods=["POST"]),
    Route(f"{API}/maintenance/stop", stop_maintenance, methods=["POST"]),
    Route(f"{API}/records/{{ref}}/compare", compare_record, methods=["POST"]),
    Route(f"{API}/maintenance/lessons", list_lessons, methods=["GET"]),
    Route(f"{API}/maintenance/lessons/{{id}}", delete_lesson, methods=["DELETE"]),
    Route(f"{API}/maintenance/notes", list_flagged_notes, methods=["GET"]),
    Route(f"{API}/maintenance/notes/{{ref}}/move", decide_flagged_note, methods=["POST"]),
    Route(f"{API}/maintenance/notes/{{ref}}/keep", decide_flagged_note, methods=["POST"]),
    Route(f"{API}/maintenance/progress", get_progress, methods=["GET"]),
    Route(f"{API}/maintenance/passes", list_passes, methods=["GET"]),
]
