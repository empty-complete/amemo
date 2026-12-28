"""HTTP of the «now» channel (spec 2026-12-24-amemo-live-editing-design, «Адреса»): GET and POST /api/v1/live,
GET /api/v1/live/editing.

One path, two services. On a team server (app.state.team) the routes serve the Hub of amemo/live.py: the stream of a
member (`text/event-stream`, hello first), the messages of that stream, and the list of who edits for a client whose
stream did not open. The rows of access.HTTP are person=True: a model never reaches them. A request is let in from
the memory of the Hub (session.Guard, Hub.principal) and takes no connection of the pool, except the opening of a
stream (one short read of the computer's name).

On the person's own amemo the same paths are the tab side of the relay (live_relay.Relay): session.person_only, the
crystal named in the query or the body, local ids of records. The token of the server never leaves the service.
"""
from __future__ import annotations

import json
import logging

import anyio
from sse_starlette import EventSourceResponse
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .. import cards, limits, live, search, sync_docs
from . import problems, session
from .app import API
from .http_chat import _login, _owner

log = logging.getLogger("amemo.service.live")
HEADERS = {"Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no"}


def _refused(e: live.Refused) -> problems.Problem:
    return problems.Problem(e.status, e.code, str(e))


async def _json(request: Request) -> dict:
    raw = await request.body()
    if len(raw) > limits.LIVE_MESSAGE:
        raise problems.Problem(413, "too_large", f"a message of the channel is at most {limits.LIVE_MESSAGE} bytes")
    try:
        body = json.loads(raw.decode("utf-8") or "{}")     # out of bytes json would read half a character
    except ValueError:
        raise problems.Problem(400, "bad_message", "the body is not JSON") from None
    if not isinstance(body, dict):
        raise problems.Problem(400, "bad_message", "the body is a JSON object")
    if b"\\u" in raw:                                # half a character («\\ud800») would break the streams it is sent to
        try:
            json.dumps(body, ensure_ascii=False).encode("utf-8")
        except UnicodeEncodeError:
            raise problems.Problem(400, "bad_message", "the body holds half a character") from None
    return body


def _principal(request: Request):
    principal = getattr(request.state, "team", None)
    if principal is None:
        raise problems.Problem(401, "auth_required", "sign-in is required")
    return principal


def _device(app, token) -> str | None:
    with app.state.pool.connection() as conn:
        return live.device_of(conn, token)


def _response(events, table: dict) -> EventSourceResponse:
    return EventSourceResponse(events, headers=HEADERS, ping=table["comment"], send_timeout=table["send"])


async def stream(request: Request):
    if not request.app.state.team:
        return await _tab_stream(request)
    principal = _principal(request)
    hub: live.Hub = request.app.state.live
    device = await anyio.to_thread.run_sync(_device, request.app, principal.token_id)
    who = live.Who(person=str(principal.person), name=principal.name, role=principal.role,
                   token=str(principal.token_id), device=device)
    try:
        opened = hub.open(who)
    except live.Refused as e:
        raise _refused(e) from None
    hello = hub.hello(opened, list(sync_docs.FEATURES))

    async def events():
        try:
            yield {"event": "hello", "data": json.dumps(hello, ensure_ascii=False)}
            while True:
                event, text = await opened.queue.get()
                hub.taken(opened, text)
                yield {"event": event, "data": text}
                if event == "end":
                    return
        finally:
            hub.close(opened.id)
    return _response(events(), hub.times)


async def message(request: Request) -> Response:
    if not request.app.state.team:
        return await _tab_message(request)
    principal = _principal(request)
    body = await _json(request)
    base = None
    share = body.get("share") if isinstance(body.get("share"), dict) else None
    if (body.get("type") == "answer" and body.get("yes") is True) or (body.get("type") == "room.resume" and share):
        try:
            record = str(live.uuid.UUID(str(body.get("record"))))
        except ValueError:
            raise problems.Problem(400, "bad_message", "record: the id of a record is required") from None
        base = await anyio.to_thread.run_sync(_base, request.app, record, (share or {}).get("base"),
                                              (share or {}).get("room"))
    try:
        out = request.app.state.live.message(body.get("conn"), principal, body, base)
    except live.Refused as e:
        raise _refused(e) from None
    if isinstance(out, dict):
        return JSONResponse(out)
    return Response(status_code=out)


def _base(app, record: str, share_base, share_room):
    with app.state.pool.connection() as conn:
        return live.base_rows(conn, record, share_base, share_room)


async def editing(request: Request) -> JSONResponse:
    if not request.app.state.team:
        return await _tab_editing(request)
    principal = _principal(request)
    return JSONResponse({"editing": request.app.state.live.snapshot(str(principal.person))})


# --- the own service: the side of the tabs ---

def _crystals(request: Request, *, needed: bool) -> list[str]:
    values = request.query_params.getlist("crystal")
    if (needed and not values) or len(values) > 20:
        raise problems.Problem(400, "bad_request", "crystal: one to twenty crystal ids")
    return values


async def _tab_stream(request: Request):
    session.person_only(request, "the channel of who edits")
    relay, talk = request.app.state.relay, None
    if request.query_params.get("talk") == "true":
        _owner(request)
        talk = _login(request)
    crystals = _crystals(request, needed=talk is None)
    try:
        tab = relay.open_tab(crystals, talk)
    except live.Refused as e:
        raise _refused(e) from None
    await anyio.to_thread.run_sync(relay.attach, tab)
    return _response(_tab_events(relay, tab), relay.times)


async def _tab_events(relay, tab):
    try:
        while True:
            event, data = await tab.queue.get()
            yield {"event": event, "data": json.dumps(data, ensure_ascii=False)}
    finally:
        # a closed browser cancels the scope: without the shield the thread never starts and the tab stays for ever
        with anyio.CancelScope(shield=True):
            await anyio.to_thread.run_sync(relay.close_tab, tab)


async def _tab_message(request: Request) -> Response:
    session.person_only(request, "a message of the channel of who edits")
    body = await _json(request)
    relay = request.app.state.relay
    try:
        out = await anyio.to_thread.run_sync(relay.post, body)
    except live.Refused as e:
        raise _refused(e) from None
    if isinstance(out, dict):
        return JSONResponse(out)
    return Response(status_code=out)


async def _tab_editing(request: Request) -> JSONResponse:
    session.person_only(request, "the list of who edits")
    crystal = request.query_params.get("crystal")
    if not crystal:
        raise problems.Problem(400, "bad_request", "crystal: the id of a crystal")
    relay = request.app.state.relay
    try:
        people = await anyio.to_thread.run_sync(relay.editing, crystal)
    except live.Refused as e:
        raise _refused(e) from None
    return JSONResponse({"editing": people})


# --- the check of the server: silence, tokens and roles, look ---

def _check(app, tokens: list[str], bases: dict[str, str]):
    with app.state.pool.connection() as conn:
        rows, seq = live.check_rows(conn, tokens)
        return rows, seq, live.moved_rows(conn, bases)


async def watch(app) -> None:
    """While streams are open: every TIMES["check"] seconds (or at once after a write) one read of tokens, roles and
    the last sync_log row for all streams; silent streams are dropped."""
    hub: live.Hub = app.state.live
    while True:
        with anyio.move_on_after(hub.times["check"]):
            await hub.wake.wait()
        hub.wake.clear()
        hub.silent()
        if not hub.streams:
            continue
        asked = hub.bases()
        try:
            rows, seq, moved = await anyio.to_thread.run_sync(_check, app, hub.tokens(), asked)
        except Exception as e:                    # noqa: BLE001 — the check does not stop the service
            log.warning("live check failed: %s: %s", type(e).__name__, e)
            continue
        try:
            hub.apply_check(rows, seq)
        except Exception as e:                    # noqa: BLE001 — nothing of one stream stops the service
            log.warning("live check could not be applied: %s: %s", type(e).__name__, e)
        for record, current in moved.items():      # a revision written from outside a room («Правка со стороны»)
            if hub.bases().get(record) != asked.get(record):
                continue                           # being saved now, or saved meanwhile: the next check asks again
            try:
                hub.revision(record, current, by=current.pop("by", None))
            except Exception as e:                # noqa: BLE001 — one room does not stop the service
                log.warning("live revision of %s failed: %s: %s", record, type(e).__name__, e)


class QuietLive(logging.Filter):
    """The lines of /api/v1/live do not go to the access log of uvicorn: a beat every 30 s of every member."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        return not (isinstance(args, tuple) and len(args) >= 3 and isinstance(args[2], str)
                    and args[2].startswith(f"{API}/live"))


def quiet_access_log() -> None:
    logger = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, QuietLive) for f in logger.filters):
        logger.addFilter(QuietLive())


async def relay_sweeper(app) -> None:
    """The own service: readers of servers whose tabs are gone stop after TIMES["reader_after"]."""
    while True:
        await anyio.sleep(10.0)
        await anyio.to_thread.run_sync(app.state.relay.sweep)


def poke(app) -> None:
    """A write on the server (POST /submit, POST /sync/push): the check runs now, so look goes out at once."""
    hub = getattr(app.state, "live", None)
    if hub is not None:
        hub.wake.set()


# --- the unsaved shared text on this computer (own service only; off on a team server) ---

def _drafts_state(request: Request):
    session.person_only(request, "the drafts of shared texts")
    return request.app.state.settings.state


def _draft_refused(e) -> problems.Problem:
    return problems.Problem(e.status, e.code, str(e))


async def list_drafts(request: Request) -> JSONResponse:
    from .. import live_drafts
    state = _drafts_state(request)

    def run():
        with request.app.state.pool.connection() as conn:
            return live_drafts.listing(conn, state)
    return JSONResponse({"drafts": await anyio.to_thread.run_sync(run)})


async def get_draft(request: Request) -> JSONResponse:
    from .. import live_drafts
    state = _drafts_state(request)
    ref = request.path_params["ref"]

    def run():
        with request.app.state.pool.connection() as conn:
            return live_drafts.kept(conn, state, ref)
    try:
        live_drafts.path(state, ref)                 # a bad ref is refused before the database is asked
        draft = await anyio.to_thread.run_sync(run) if live_drafts.held(state, ref) else None
    except live_drafts.DraftError as e:
        raise _draft_refused(e) from None
    if draft is None:
        raise problems.Problem(404, "not_found", "no unsaved shared text of this record here")
    return JSONResponse(draft)


async def put_draft(request: Request) -> JSONResponse:
    from .. import live_drafts
    state = _drafts_state(request)
    raw = await request.body()
    if len(raw) > live_drafts.MAX:
        raise problems.Problem(413, "too_large", f"a draft of at most {live_drafts.MAX} bytes")
    try:
        body = json.loads(raw or b"null")
        saved = await anyio.to_thread.run_sync(live_drafts.save, state, request.path_params["ref"], body)
    except ValueError:
        raise problems.Problem(400, "bad_request", "a JSON body is required") from None
    except live_drafts.DraftError as e:
        raise _draft_refused(e) from None
    return JSONResponse({"ref": saved["ref"], "saved": "device"})


async def delete_draft(request: Request) -> Response:
    from .. import live_drafts
    state = _drafts_state(request)
    try:
        live_drafts.delete(state, request.path_params["ref"], request.query_params.get("origin"))
    except live_drafts.DraftError as e:
        raise _draft_refused(e) from None
    return Response(status_code=204)


ROUTES = [
    Route(f"{API}/live", stream, methods=["GET"]),
    Route(f"{API}/live", message, methods=["POST"]),
    Route(f"{API}/live/editing", editing, methods=["GET"]),
    Route(f"{API}/live/drafts", list_drafts, methods=["GET"]),
    Route(f"{API}/live/drafts/{{ref}}", get_draft, methods=["GET"]),
    Route(f"{API}/live/drafts/{{ref}}", put_draft, methods=["PUT"]),
    Route(f"{API}/live/drafts/{{ref}}", delete_draft, methods=["DELETE"]),
]


# --- the shared text: saving («Запись общего текста», step 5) ---

def save(request: Request, body: dict):
    """POST /submit on the team server with a proposal carrying together {room, version}: the checks of the room
    before the write. Returns None (no shared text in the batch), or (room, snapshot, together value, same) with the
    proposal rewritten in place: the record and the base are the room's, together is taken out. same — the body
    says what the base does: nothing is written («same: main»)."""
    from ..versions import content
    proposals = body.get("proposals")
    if not isinstance(proposals, list):
        return None
    marked = [i for i, p in enumerate(proposals) if isinstance(p, dict) and "together" in p]
    if not marked:
        return _alone(request, body, proposals)
    if len(marked) > 1 or len(proposals) != 1:
        raise problems.Problem(400, "bad_request", "together: one proposal alone in its batch")
    proposal = dict(proposals[0])
    together = proposal.pop("together")
    principal = _person(request)
    if not isinstance(together, dict) or not isinstance(together.get("version"), int):
        raise problems.Problem(400, "bad_request", "together: {room, version} is required")
    try:
        record = str(live.uuid.UUID(str(proposal.get("record_id", "")).split(":")[-1]))
    except ValueError:
        raise problems.Problem(400, "bad_request", "record_id: the record of the shared text is required") from None
    hub: live.Hub = request.app.state.live
    try:
        room, snap = hub.for_save(record, together.get("room"), together["version"])
    except live.Refused as e:
        raise _refused(e) from None
    if snap.by != str(principal.person):
        raise problems.Problem(409, "room_moved", "this version was frozen by another person: freeze it yourself")
    payload = proposal.get("payload")
    if isinstance(payload, dict) and session.from_copy(request):
        # a copy leaves out the fields a card never sends: compared whole, written whole by api.submit from the base
        # (the batch stays as it came: a repeat under its client_key is the same batch)
        payload = cards.filled(snap.payload, payload)
    if not isinstance(payload, dict) or content.version_key(payload) != content.version_key(snap.payload):
        raise problems.Problem(409, "room_text", "the text differs from the frozen version: freeze and write again")
    proposal["record_id"] = record
    proposal["base_revision"] = room.base.get("n")
    proposal.pop("room", None)
    body["proposals"] = [proposal]
    was = room.base.get("payload") or {}
    # the words of `description` in the live text alone are no change of the record (live_room.opened)
    same = content.version_key(payload) in (content.version_key(was), content.version_key(search.one_text(was)))
    value = None
    if not same:
        room.saving += 1                           # until release(): the caller has the write
        # also when nobody else typed: one who comes back later must learn that this revision holds what they had in
        # common (Hub._has, Hub._held; read-17 live-server-1)
        names = {p.uid: p.name for p in room.people.values()}
        value = {"room": room.id, "version": snap.version,
                 "with": [{"uid": uid, "name": names.get(uid)} for uid in snap.with_], "more": snap.unknown}
    return room, snap, value, same


def _person(request: Request):
    agent = str(getattr(request.state, "agent", ""))
    principal = getattr(request.state, "team", None)
    if principal is None or not agent.startswith("person:") or getattr(principal, "agent_token", False):
        raise problems.Problem(403, "person_required", "a shared text is written by a person, not a model")
    return principal


def _alone(request: Request, body: dict, proposals: list):
    """A shared text saved alone (a field the room never takes, or the text moved twice) with room_version
    (FEATURES together_alone): the text is the one frozen at that version, the base the room's; after the write the
    revision is merged into the room from that version (saved, ALONE). Without room_version: None, a plain edit."""
    marked = [p for p in proposals if isinstance(p, dict) and "room_version" in p]
    if not marked:
        return None
    if len(proposals) != 1:
        raise problems.Problem(400, "bad_request", "room_version: one proposal alone in its batch")
    principal = _person(request)
    proposal = dict(proposals[0])
    version = proposal.pop("room_version")
    if not isinstance(version, int) or isinstance(version, bool):
        raise problems.Problem(400, "bad_request", "room_version: the frozen version of the room is required")
    try:
        record = str(live.uuid.UUID(str(proposal.get("record_id", "")).split(":")[-1]))
    except ValueError:
        raise problems.Problem(400, "bad_request", "record_id: the record of the shared text is required") from None
    hub: live.Hub = request.app.state.live
    try:
        room, snap = hub.for_save(record, proposal.get("room"), version)
    except live.Refused as e:
        raise _refused(e) from None
    if snap.by != str(principal.person):
        raise problems.Problem(409, "room_moved", "this version was frozen by another person: freeze it yourself")
    payload = proposal.get("payload")
    if not isinstance(payload, dict):
        raise problems.Problem(400, "bad_request", "payload: the body of the record is required")
    text = (snap.payload.get("body") or {}).get(room.slot) if isinstance(snap.payload.get("body"), dict) else None
    bodies = dict(payload.get("body") or {}) if isinstance(payload.get("body"), dict) else {}
    if text is None:
        bodies.pop(room.slot, None)
    else:
        bodies[room.slot] = text
    payload = {**payload, "body": bodies} if bodies else {k: v for k, v in payload.items() if k != "body"}
    # room stays in the proposal: no signature of one person; the server reads proposals by their fields
    proposal.update(record_id=record, base_revision=room.base.get("n"), payload=payload)
    body["proposals"] = [proposal]
    room.saving += 1                               # until release()
    return room, snap, {"room": room.id, "version": version, "with": [], "more": False, "alone": True}, False, ALONE


ALONE = "alone"


def release(held) -> None:
    """The write of a shared text ended, one way or another: the check looks at the room again."""
    held[0].saving -= 1


async def moved(request: Request, held) -> None:
    """The record got another revision while the text was being written, and nothing was written: the room takes that
    revision in at once, so that the version frozen next has it."""
    room, hub = held[0], request.app.state.live
    asked = {room.record: str(room.base.get("id"))}

    def read():
        with request.app.state.pool.connection() as conn:
            return live.moved_rows(conn, asked)
    current = (await anyio.to_thread.run_sync(read)).get(room.record)
    # saving: 1 — this very write; more — another person's, whose own revision this may be
    if current and room.saving <= 1 and str(room.base.get("id")) == asked[room.record]:
        hub.revision(room.record, current, by=current.pop("by", None))


async def saved(request: Request, held, result: dict) -> None:
    """After the commit: the new revision is the base of the room; everyone in it gets room.saved. The Hub has no
    locks: it is touched on the event loop only, the database in a thread. A text saved alone is merged into the room
    from its frozen version instead (room.revision)."""
    room, snap = held[0], held[1]
    alone = len(held) > 4 and held[4] == ALONE
    rec = next(iter(result.get("records") or []), None)
    if not rec or not rec.get("revision_id") or rec.get("review_state") == "pending":
        return                                     # nothing written, or a version that waits: not the room's base

    def number():
        with request.app.state.pool.connection() as conn:
            return conn.execute("SELECT r.n, r.payload, c.person::text, p.name FROM atom_revision r "
                                "JOIN changeset c ON c.id = r.changeset_id LEFT JOIN person p ON p.uid = c.person "
                                "WHERE r.id = %s", (rec["revision_id"],)).fetchone()
    row = await anyio.to_thread.run_sync(number)
    if row and alone:
        request.app.state.live.revision(room.record, {"id": str(rec["revision_id"]), "n": row[0], "payload": row[1],
                                                      "name": row[3]}, by=row[2], since=snap.payload)
    elif row:
        request.app.state.live.saved(room, {"id": str(rec["revision_id"]), "n": row[0], "payload": snap.payload},
                                     snap)
