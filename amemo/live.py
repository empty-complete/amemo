"""The «now» channel of a team server (spec 2026-12-24-amemo-live-editing-design, «Канал» and «Кто правит»; shared
decisions 2026-12-24-amemo-people-network-shared, section 7): format amem.live/1, feature live.

Everything here lives in the memory of the one server process (rule 9 of the spec): who has a stream open, who edits
which record and since when. Nothing of it is written to the database, the log or a backup. A stream is opened by a
person only (the route rows are person=True); a reader sees the list and may only send beat.

Hub — the state, driven by the event loop of the service (no locks: every method runs on that loop). The stream route
puts events into Stream.queue; the check every TIMES["check"] seconds asks the database two things for all streams at
once (are the tokens and roles still valid; the last row of sync_log) and turns the answers into end: revoked, a new
role, and look. The principal of a live request is remembered for TIMES["principal"] seconds (Hub.principal), so a
beat or a mark does not take a connection of the pool.

TIMES — every time of the channel, the rooms and the exchange pause, in one table. AMEMO_LIVE_TIMES (seconds,
`room=30,silence=5,beat=2,sync=5`) shortens them for the cloud stand, and only when AMEMO_TEST=1.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import json
import logging
import os
import secrets
import time
import uuid
from dataclasses import dataclass, field

from . import limits, live_room

log = logging.getLogger("amemo.live")
FORMAT = "amem.live/1"

TIMES: dict[str, float] = {
    "beat": 30.0,          # the client sends beat this often
    "silence": 90.0,       # the server drops a stream after so long without a beat
    "idle_edit": 600.0,    # a mark without typing is taken off by the app after this
    "ask": 300.0,          # «Вместе?» waits so long; after «нет» no new question for no_again
    "no_again": 600.0,
    "snapshot": 60.0,      # a frozen version of a room kept for saving
    "room": 900.0,         # a room without people closes after this
    "check": 5.0,          # tokens, roles and sync_log are asked this often while streams are open
    "principal": 5.0,      # a live request is let in from memory this long after the token was read
    "look_gap": 2.0,       # look is sent not more often than this
    "sync": 30.0,          # the pause of the background exchange of one server
    "sync_look": 5.0,      # an exchange woken by look: not more often than this per server
    "comment": 15.0,       # a comment line keeps the stream open through proxies
    "send": 10.0,          # a stream whose client does not take an event in this long is closed
    "poll": 10.0,          # without a stream the app reads /live/editing this often
    "reader_after": 30.0,  # the own service keeps the reader of a server so long after the last tab
}


def times(env=None) -> dict[str, float]:
    """TIMES, shortened by AMEMO_LIVE_TIMES only when AMEMO_TEST=1; a broken entry is skipped."""
    env = os.environ if env is None else env
    out = dict(TIMES)
    if env.get("AMEMO_TEST") != "1":
        return out
    for part in (env.get("AMEMO_LIVE_TIMES") or "").split(","):
        name, _, value = part.strip().partition("=")
        if name in out:
            try:
                seconds = float(value)
            except ValueError:
                continue
            if 0 < seconds <= 86_400:
                out[name] = seconds
    return out


def together_ok(value) -> dict | None:
    """The form of atom_revision.together («Данные»): {"room": uuid, "version": int, "with": [{"uid", "name"}] up to
    20, "more": bool}. A wrong form is None: the field is dropped, the revision itself is applied."""
    if not isinstance(value, dict) or set(value) - {"room", "version", "with", "more"}:
        return None
    try:
        room = str(uuid.UUID(str(value.get("room"))))
    except ValueError:
        return None
    version, more, people = value.get("version"), value.get("more", False), value.get("with")
    if not isinstance(version, int) or isinstance(version, bool) or not 0 <= version < 1 << 53:
        return None
    if not isinstance(more, bool) or not isinstance(people, list) or len(people) > 20:
        return None
    out = []
    for p in people:
        if not isinstance(p, dict) or set(p) - {"uid", "name"}:
            return None
        try:
            uid = str(uuid.UUID(str(p.get("uid"))))
        except ValueError:
            return None
        name = p.get("name")
        if name is not None and (not isinstance(name, str) or len(name) > 200):
            return None
        out.append({"uid": uid, "name": name})
    return {"room": room, "version": version, "with": out, "more": more}


# a refusal of the channel or of a room: status, code, text (the route turns it into problem+json)
Refused = live_room.Refused


@dataclass
class Who:
    """The person behind a stream: the member of the token, as the check last saw it."""
    person: str
    name: str | None
    role: str
    token: str
    device: str | None = None


@dataclass
class Stream:
    id: str
    who: Who
    opened: float
    last: float                                   # the last beat (or the opening)
    queue: asyncio.Queue = field(default_factory=asyncio.Queue)
    size: int = 0                                 # bytes waiting in the queue
    sent: list = field(default_factory=list)      # message times of the last second (10 a second)
    typed: list = field(default_factory=list)     # times of room changes and cursors of the last second
    closed: str | None = None                     # why the stream ends: revoked, behind, stopped, silence


@dataclass
class Mark:
    since: str
    stream: str
    device: str | None


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def _plain(value):
    """A value as it means, not as it is spelled (collab.ts plain): empty values (None, "", [], {}) as absent."""
    if isinstance(value, dict):
        out = {k: _plain(v) for k, v in value.items()}
        return {k: v for k, v in out.items() if v not in (None, "", [], {})}
    if isinstance(value, list):
        return [_plain(v) for v in value]
    return value


def seed_of(share: dict) -> str:
    """A copy of a text with its base, compared by value: a room remembers the one it was made from."""
    return json.dumps([share.get("base"), _plain(share.get("payload"))], sort_keys=True, ensure_ascii=False)


def _record(value) -> str:
    try:
        return str(uuid.UUID(str(value)))
    except ValueError:
        raise Refused(400, "bad_message", "record: the id of a record is required") from None


class Hub:
    """The memory of the channel on a team server."""

    def __init__(self, *, clock=time.monotonic, table: dict | None = None):
        self.clock = clock
        self.times = table or times()
        self.streams: dict[str, Stream] = {}
        self.editing: dict[str, dict[str, Mark]] = {}     # record → stream id → mark
        self._principals: dict[str, tuple[object, float]] = {}
        self.seq: int | None = None                       # the last row of sync_log the check saw
        self.looked = -1e9                                # when look went out last
        self.wake = asyncio.Event()                       # POST /submit, POST /sync/push: check now
        self.rooms: dict[str, live_room.Room] = {}        # record → its shared text
        self.asks: dict[tuple[str, str], float] = {}      # (asking stream, record) → when
        self.refused: dict[tuple[str, str], float] = {}   # (asking person, record) → when «нет» came

    # --- the principal of a live request, from memory ---

    def principal(self, digest: str):
        hit = self._principals.get(digest)
        if hit is None:
            return None
        principal, at = hit
        if self.clock() - at > self.times["principal"]:
            self._principals.pop(digest, None)
            return None
        return principal

    def remember(self, digest: str, principal) -> None:
        now = self.clock()
        if len(self._principals) > 4 * limits.LIVE_STREAMS:
            self._principals = {k: v for k, v in self._principals.items() if now - v[1] <= self.times["principal"]}
        self._principals[digest] = (principal, now)

    def forget(self, token: str) -> None:
        self._principals = {k: v for k, v in self._principals.items() if str(v[0].token_id) != token}

    # --- streams ---

    def open(self, who: Who) -> Stream:
        if len(self.streams) >= limits.LIVE_STREAMS:
            raise Refused(503, "live_full", "the server has as many open streams as it allows")
        if sum(1 for s in self.streams.values() if s.who.person == who.person) >= limits.LIVE_STREAMS_PERSON:
            raise Refused(429, "too_many", "this person has as many open streams as allowed")
        now = self.clock()
        stream = Stream(id=secrets.token_urlsafe(12), who=who, opened=now, last=now)
        self.streams[stream.id] = stream
        return stream

    def hello(self, stream: Stream, features: list[str]) -> dict:
        return {"format": FORMAT, "conn": stream.id, "features": features,
                "you": {"uid": stream.who.person, "name": stream.who.name, "device": stream.who.device},
                "editing": [{"record": r, "people": self._people(r, stream)} for r in sorted(self.editing)]}

    def close(self, stream_id: str, reason: str | None = None) -> None:
        stream = self.streams.pop(stream_id, None)
        if stream is None:
            return
        if reason is not None and stream.closed is None:
            stream.closed = reason
            self._put(stream, "end", {"reason": reason}, force=True)
        for record in [r for r, marks in self.editing.items() if stream_id in marks]:
            self._unmark(record, stream_id)
        self._leave_rooms(stream_id)

    def _put(self, stream: Stream, event: str, data: dict, *, force: bool = False) -> None:
        text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        if not force and (stream.queue.qsize() >= limits.LIVE_QUEUE or stream.size + len(text) > limits.LIVE_QUEUE_BYTES):
            self.close(stream.id, "behind")
            return
        stream.size += len(text)
        stream.queue.put_nowait((event, text))

    def taken(self, stream: Stream, text: str) -> None:
        stream.size = max(0, stream.size - len(text))

    def broadcast(self, event: str, data_for) -> None:
        for stream in list(self.streams.values()):
            if stream.id in self.streams:
                self._put(stream, event, data_for(stream))

    # --- who edits ---

    def _people(self, record: str, viewer: Stream) -> list[dict]:
        out, seen = [], set()
        for mark_stream, mark in sorted(self.editing.get(record, {}).items(), key=lambda kv: kv[1].since):
            owner = self.streams.get(mark_stream)
            if owner is None:
                continue
            uid = owner.who.person
            own = uid == viewer.who.person
            if own and mark_stream == viewer.id:
                continue                          # the viewer's own pencil on this computer is not news to it
            key = (uid, mark.device) if own else (uid, None)
            if key in seen:
                continue
            seen.add(key)
            person = {"uid": uid, "name": owner.who.name, "since": mark.since, "room": None}
            if own:
                person["device"] = mark.device
            out.append(person)
        return out

    def _changed(self, record: str) -> None:
        self.broadcast("editing", lambda s: {"record": record, "people": self._people(record, s)})

    def _unmark(self, record: str, stream_id: str) -> None:
        marks = self.editing.get(record)
        if not marks or marks.pop(stream_id, None) is None:
            return
        if not marks:
            self.editing.pop(record, None)
        self._changed(record)

    def mark(self, stream: Stream, record, on: bool) -> None:
        record = _record(record)
        if not on:
            self._unmark(record, stream.id)
            return
        if stream.who.role == "reader":
            raise Refused(403, "forbidden", "a reader does not edit")
        if stream.id in self.editing.get(record, {}):
            return
        mine = sum(1 for marks in self.editing.values() for sid in marks
                   if (s := self.streams.get(sid)) is not None and s.who.person == stream.who.person)
        if mine >= limits.LIVE_MARKS:
            raise Refused(429, "too_many", f"a person edits at most {limits.LIVE_MARKS} records at once")
        self.editing.setdefault(record, {})[stream.id] = Mark(since=_now_iso(), stream=stream.id,
                                                              device=stream.who.device)
        self._changed(record)

    def snapshot(self, person: str | None = None) -> list[dict]:
        """GET /live/editing: the list of the whole crystal, for a client whose stream did not open."""
        viewer = Stream(id="", who=Who(person=person or "", name=None, role="reader", token=""), opened=0, last=0)
        return [{"record": r, "people": p} for r in sorted(self.editing) if (p := self._people(r, viewer))]

    # --- messages ---

    def message(self, stream_id: str, principal, body, base: dict | None = None) -> int | dict:
        """POST /live: the message of a stream of the same token. Answer: the HTTP status (204) or a JSON body.
        base — for answer and room.resume, what the route read from the database: {"current": {id, n, payload} of
        the record's main revision, "ancestor": the payload of share.base} (None when either is unknown)."""
        stream = self.streams.get(stream_id) if isinstance(stream_id, str) else None
        if stream is None or stream.who.token != str(principal.token_id):
            raise Refused(409, "no_stream", "no open stream of this token has this conn: open GET /api/v1/live first")
        now = self.clock()
        kind = body.get("type")
        typed = kind in ("room.change", "room.aware")
        times_ = stream.typed if typed else stream.sent
        times_[:] = [t for t in times_ if now - t < 1.0]
        rate = limits.LIVE_ROOM_RATE if typed else limits.LIVE_RATE
        if len(times_) >= rate:
            raise Refused(429, "too_many", f"at most {rate} messages a second")
        times_.append(now)
        stream.last = now
        if kind == "beat":
            return 204
        if stream.who.role == "reader":
            raise Refused(403, "forbidden", "a reader may only send beat")
        if kind == "editing":
            on = body.get("on")
            if not isinstance(on, bool):
                raise Refused(400, "bad_message", "on: true or false")
            self.mark(stream, body.get("record"), on)
            return 204
        handler = {"ask": self.ask, "answer": self.answer, "room.join": self.join, "room.resume": self.resume,
                   "room.change": self.change, "room.at": self.at, "room.set": self.set_,
                   "room.aware": self.aware, "room.freeze": self.freeze, "room.leave": self.leave}.get(kind)
        if handler is None:
            raise Refused(400, "bad_message", f"unknown message type {kind!r}")
        out = handler(stream, body, base) if kind in ("answer", "room.resume") else handler(stream, body)
        return 204 if out is None else out

    # --- the shared text («Общий текст»): question, entry, changes, freezing ---

    def _room(self, stream: Stream, body) -> live_room.Room:
        room = next((r for r in self.rooms.values() if r.id == body.get("room")), None)
        if room is None:
            raise Refused(404, "no_room", "no such room: it closed, or the server restarted")
        if stream.id not in room.conns():
            raise Refused(409, "not_in_room", "this stream has not joined the room")
        return room

    def _to_room(self, room: live_room.Room, event: str, data: dict, *, but: str | None = None) -> None:
        for conn in room.conns():
            stream = self.streams.get(conn)
            if stream is not None and conn != but:
                self._put(stream, event, data)

    def _people_of(self, room: live_room.Room) -> None:
        state = room.state()
        self._to_room(room, "room.people", {"room": room.id, "people": state["people"], "held": state["held"]})

    def ask(self, stream: Stream, body) -> None:
        record = _record(body.get("record"))
        now = self.clock()
        if now - self.refused.get((stream.who.person, record), -1e9) < self.times["no_again"]:
            raise Refused(429, "asked", "the answer was no: ask again later")
        room = self.rooms.get(record)
        targets = set(self.editing.get(record, {})) | (room.conns() if room else set())
        targets = {t for t in targets if t in self.streams and self.streams[t].who.person != stream.who.person}
        if not targets:
            raise Refused(409, "nobody", "nobody else edits this record now")
        self.asks = {k: v for k, v in self.asks.items() if now - v < self.times["ask"]}
        self.asks[(stream.id, record)] = now
        for conn in targets:
            self._put(self.streams[conn], "ask", {"record": record, "conn": stream.id, "room": room is not None,
                                                  "from": {"uid": stream.who.person, "name": stream.who.name}})

    def answer(self, stream: Stream, body, base: dict | None) -> dict | None:
        record = _record(body.get("record"))
        now = self.clock()
        asker = self.streams.get(body.get("to")) if isinstance(body.get("to"), str) else None
        if asker is None or now - self.asks.get((asker.id, record), -1e9) >= self.times["ask"]:
            raise Refused(409, "no_question", "nobody asks about this record now")
        yes = body.get("yes")
        if not isinstance(yes, bool):
            raise Refused(400, "bad_message", "yes: true or false")
        who = {"uid": stream.who.person, "name": stream.who.name}
        if not yes:
            self.asks.pop((asker.id, record), None)
            self.refused[(asker.who.person, record)] = now
            self._put(asker, "answer", {"record": record, "yes": False, "from": who})
            return None
        # «Правила», 3: only one who is in the room lets another in; nobody answers her own question
        if stream.who.person == asker.who.person:
            raise Refused(409, "no_question", "nobody else asks you about this record")
        room = self.rooms.get(record)
        share = body.get("share")
        if room is not None and room.conns():
            if stream.id not in room.conns():
                raise Refused(409, "not_in_room", "only one who is in the room lets another in")
        elif room is not None and stream.who.person in {p.uid for p in room.people.values()}:
            self._back_in(stream, room, share, base)       # the room waits for its people: she comes back first
        else:
            if stream.id not in self.editing.get(record, {}):
                raise Refused(409, "no_question", "you do not edit this record now")
            if not isinstance(share, dict):
                raise Refused(400, "bad_message", "share: {base, payload, slot, client} of the first yes is required")
            if room is not None:
                self.rooms.pop(record, None)               # an empty room of others: its text is not given out
            room = self._new_room(stream, record, share, base)
        self.asks.pop((asker.id, record), None)
        self._put(asker, "answer", {"record": record, "yes": True, "room": room.id, "key": room.key, "from": who})
        return {"room": room.id, "key": room.key}

    def _new_room(self, stream: Stream, record: str, share: dict, base: dict | None, *,
                  key: str | None = None, mark: int | None = None) -> live_room.Room:
        if len(self.rooms) >= limits.LIVE_ROOMS:
            raise Refused(503, "live_full", "the server has as many shared texts open as it allows")
        payload = share.get("payload")
        if not isinstance(payload, dict):
            raise Refused(400, "bad_message", "share.payload: the body of the draft is required")
        if not base or not base.get("current") or base.get("ancestor") is None:
            raise Refused(409, "base_unknown", "share.base: the server does not know this revision of the record")
        current = base["current"]
        slot = live_room.slot_of(payload, share.get("slot"))
        room = live_room.Room(record, current, current["payload"], slot, self.clock(), key=key)
        person = room.join(stream.who.person, stream.who.name, stream.id, share.get("client"))
        room.merge_in(payload, base["ancestor"], person.n if mark is None else mark)
        room.seed = seed_of(share)
        room.version = 0
        self.rooms[record] = room
        self._put(stream, "room.open", {**room.state(stream.id), "variants": room.variants})
        return room

    def _back_in(self, stream: Stream, room: live_room.Room, share, base: dict | None) -> None:
        """One of the room's people enters its empty room again; her draft is merged as room.resume merges it."""
        share = share if isinstance(share, dict) else {}
        room.join(stream.who.person, stream.who.name, stream.id, share.get("client"))
        left = []
        if isinstance(share.get("payload"), dict) and base and base.get("ancestor") is not None:
            _update, left = room.merge_in(share["payload"], base["ancestor"], live_room.UNKNOWN)
        self._put(stream, "room.open", {**room.state(stream.id), "mine_left": left, "variants": room.variants})

    def join(self, stream: Stream, body) -> None:
        room = next((r for r in self.rooms.values() if r.id == body.get("room")), None)
        key = body.get("key")
        if room is None:
            raise Refused(404, "no_room", "no such room: it closed, or the server restarted (room.resume)")
        if not isinstance(key, str) or not secrets.compare_digest(key, room.key):
            raise Refused(403, "bad_key", "the key of the room does not fit")
        if len({p.uid for p in room.people.values() if p.conns} | {stream.who.person}) > limits.LIVE_ROOM_PEOPLE:
            raise Refused(503, "room_full", "the room has as many people as it allows")
        room.join(stream.who.person, stream.who.name, stream.id, body.get("client"))
        self._put(stream, "room.open", room.state(stream.id))
        self._people_of(room)

    def resume(self, stream: Stream, body, base: dict | None) -> dict:
        """Back after a break, or in with the own text on the screen: the text is merged, never put in place of the
        room's; letters of it are «прежний набор» (unknown). No room: a new one with the same key."""
        record = _record(body.get("record"))
        key = body.get("key")
        share = body.get("share")
        if not isinstance(key, str) or not isinstance(share, dict):
            raise Refused(400, "bad_message", "key and share {base, payload, client} are required")
        room = self.rooms.get(record)
        if room is None:                               # a new room: a new id, which the client must take
            room = self._new_room(stream, record, share, base, key=key, mark=live_room.UNKNOWN)
            return {"room": room.id, "left": []}
        if not secrets.compare_digest(key, room.key):
            raise Refused(403, "bad_key", "the key of the room does not fit")
        payload = share.get("payload")
        if not isinstance(payload, dict) or not base or base.get("ancestor") is None:
            raise Refused(409, "base_unknown", "share.base: the server does not know this revision of the record")
        if room.seed is not None and room.seed == seed_of(share):
            # the very copy the room was made from (read-11 live-documents-1): both left after the last change and
            # the other one came back first; its text is in the room already, so it is joined, never merged again
            room.join(stream.who.person, stream.who.name, stream.id, share.get("client"))
            self._put(stream, "room.open", {**room.state(stream.id), "mine_left": [], "variants": room.variants})
            self._people_of(room)
            return {"room": room.id, "left": []}
        room.join(stream.who.person, stream.who.name, stream.id, share.get("client"))
        update, left = room.merge_in(payload, base["ancestor"], live_room.UNKNOWN)
        self._to_room(room, "room.change", {"room": room.id, "update": live_room.b64(update),
                                            "version": room.version, "from": 0}, but=stream.id)
        self._put(stream, "room.open", {**room.state(stream.id), "mine_left": left, "variants": room.variants})
        self._people_of(room)
        return {"room": room.id, "left": left}

    def change(self, stream: Stream, body) -> None:
        room = self._room(stream, body)
        update = room.change(stream.id, live_room.unb64(body.get("update")))
        self._to_room(room, "room.change", {"room": room.id, "update": live_room.b64(update),
                                            "version": room.version, "from": room.who(stream.id).n})

    def at(self, stream: Stream, body) -> None:
        room = self._room(stream, body)
        room.hold(stream.id, body.get("hold"))
        self._people_of(room)

    def set_(self, stream: Stream, body) -> None:
        room = self._room(stream, body)
        room.set(stream.id, body.get("key"), body.get("value"))
        self._to_room(room, "room.set", {"room": room.id, "key": body.get("key"), "value": body.get("value"),
                                         "version": room.version, "from": room.who(stream.id).n})

    def aware(self, stream: Stream, body) -> None:
        """A cursor and a selection: passed on to the others in the room, never kept."""
        room = self._room(stream, body)
        state = body.get("state")
        if not isinstance(state, str) or len(state) > limits.LIVE_AWARE:
            raise Refused(400, "bad_message", f"state: base64 of at most {limits.LIVE_AWARE} characters")
        self._to_room(room, "room.aware", {"room": room.id, "from": room.who(stream.id).n, "state": state},
                      but=stream.id)

    def freeze(self, stream: Stream, body) -> dict:
        room = self._room(stream, body)
        if body.get("update") is not None:
            self.change(stream, body)
        snap = room.freeze(stream.id, self.clock())
        return {"room": room.id, "version": snap.version, "base": room.base.get("n"), "with": snap.with_,
                "touched": snap.touched, "unknown": snap.unknown}

    def leave(self, stream: Stream, body) -> None:
        room = self._room(stream, body)
        room.leave(stream.id, self.clock())
        self._people_of(room)

    def _leave_rooms(self, stream_id: str) -> None:
        for room in list(self.rooms.values()):
            if stream_id in room.conns():
                room.leave(stream_id, self.clock())
                self._people_of(room)

    def sweep_rooms(self) -> None:
        """Rooms without people for TIMES["room"] are closed; nothing of them stays."""
        now = self.clock()
        for record, room in list(self.rooms.items()):
            if room.idle(now, self.times["room"]):
                del self.rooms[record]
        self.refused = {k: v for k, v in self.refused.items() if now - v < self.times["no_again"]}

    # --- saving (http_live.save) and a revision from outside (the check) ---

    def for_save(self, record: str, room_id, version) -> tuple[live_room.Room, live_room.Snapshot]:
        room = self.rooms.get(record)
        if room is None or room.id != room_id:
            raise Refused(409, "room_moved", "the room of this record is gone: write the text again")
        snap = room.snapshot(version, self.clock(), self.times["snapshot"])
        if snap is None:
            raise Refused(409, "room_moved", "this version of the room is not frozen (or no longer): freeze again")
        return room, snap

    def saved(self, room: live_room.Room, revision: dict, snap: live_room.Snapshot | None = None) -> None:
        room.saved(revision, snap)
        who = next((p.name for p in room.people.values() if snap is not None and p.uid == snap.by), None)
        self._to_room(room, "room.saved", {"room": room.id, "revision": revision["n"], "by": who,
                                           "base_id": live_room.id_of(revision), "version": room.version})

    def bases(self) -> dict[str, str]:
        """record → the id of the base revision of its room: the check compares them with the database."""
        return {record: str(room.base.get("id")) for record, room in self.rooms.items()}

    def revision(self, record: str, current: dict, by: str | None = None, *, since: dict | None = None) -> None:
        """A revision written from outside the room: merged in (its letters are the base); a single field in dispute
        keeps the room's value and is listed for everyone («Не вошло»). since — the payload of the room version the
        revision was taken from (a shared text saved alone): the merge counts from it, so the letters typed in the
        room since are not doubled (read-8 live-witness-2)."""
        room = self.rooms.get(record)
        if room is None or str(room.base.get("id")) == str(current.get("id")):
            return
        ancestor = since if since is not None else room.base.get("payload")
        try:
            update, left = room.merge_in(current["payload"], ancestor, live_room.BASE, revision=current.get("n"),
                                         by=by)
        except Exception as e:                       # noqa: BLE001 — a revision the room cannot take stays outside
            log.warning("live: revision %s stays outside the room: %s: %s", current.get("n"), type(e).__name__, e)
            return
        room.base = current
        # a version frozen before holds a text without this revision: its save answers 409 room_moved, never writes
        # over it (read-6 live-moved-5)
        room.snapshots.clear()
        self._to_room(room, "room.revision", {"room": room.id, "update": live_room.b64(update), "left": left,
                                              "variants": room.variants,
                                              "revision": current.get("n"), "base_id": live_room.id_of(current),
                                              "version": room.version,
                                              "fields": room.fields})

    # --- the check: silence, tokens and roles, look ---

    def silent(self) -> None:
        now = self.clock()
        for stream in list(self.streams.values()):
            if now - stream.last > self.times["silence"]:
                self.close(stream.id, "stopped")      # end goes out: the response finishes and the client reconnects
        self.sweep_rooms()

    def apply_check(self, tokens: dict[str, tuple[bool, str | None, str | None, str | None]], seq: int | None) -> None:
        """The answers of the check: token → (valid, role, name, device); the last seq of sync_log."""
        for stream in list(self.streams.values()):
            valid, role, name, device = tokens.get(stream.who.token, (False, None, None, None))
            if not valid:
                self.forget(stream.who.token)
                self.close(stream.id, "revoked")
                continue
            stream.who.name, stream.who.device = name, device
            if role != stream.who.role:
                self.forget(stream.who.token)
                stream.who.role = role or "reader"
                if stream.who.role == "reader":
                    for record in [r for r, marks in self.editing.items() if stream.id in marks]:
                        self._unmark(record, stream.id)
                    self._leave_rooms(stream.id)
        if seq is not None and self.seq is not None and seq != self.seq:
            now = self.clock()
            if now - self.looked >= self.times["look_gap"]:
                self.looked = now
                self.seq = seq
                self.broadcast("look", lambda s: {})
            return                                 # not sent yet: the next check sends it
        if seq is not None:
            self.seq = seq

    def tokens(self) -> list[str]:
        return sorted({s.who.token for s in self.streams.values()})

    def stop(self) -> None:
        for stream_id in list(self.streams):
            self.close(stream_id, "stopped")


def check_rows(conn, tokens: list[str]) -> tuple[dict, int | None]:
    """The two questions of the check, on one connection: the tokens with their member, and the last sync_log row."""
    out = {}
    if tokens:
        for tid, valid, role, name, device in conn.execute(
                "SELECT t.id::text, t.revoked_at IS NULL AND m.removed_at IS NULL, m.role, p.name, t.device "
                "FROM access_token t JOIN member m ON m.person = t.person JOIN person p ON p.uid = m.person "
                "WHERE t.id = ANY(%s::uuid[])", (tokens,)).fetchall():
            out[tid] = (bool(valid), role, name, device)
    row = conn.execute("SELECT max(seq) FROM sync_log").fetchone()
    return out, (row[0] if row else None)


def device_of(conn, token) -> str | None:
    row = conn.execute("SELECT device FROM access_token WHERE id = %s", (token,)).fetchone()
    return row[0] if row else None


def base_rows(conn, record: str, share_base) -> dict:
    """For answer and room.resume: the current main revision of the record and the body of share.base (a revision of
    this record the server knows). Either unknown — None in its place (409 base_unknown)."""
    row = conn.execute("SELECT id::text, n, payload FROM atom_current WHERE atom_id = %s", (record,)).fetchone()
    current = {"id": row[0], "n": row[1], "payload": row[2]} if row else None
    ancestor = None
    try:
        wanted = str(uuid.UUID(str(share_base)))
    except ValueError:
        wanted = None
    if wanted is not None and current is not None:
        if wanted == current["id"]:
            ancestor = current["payload"]
        else:
            hit = conn.execute("SELECT payload FROM atom_revision WHERE id = %s AND atom_id = %s",
                               (wanted, record)).fetchone()
            ancestor = hit[0] if hit else None
    return {"current": current, "ancestor": ancestor}


def moved_rows(conn, bases: dict[str, str]) -> dict[str, dict]:
    """The rooms whose record has another main revision than their base: record → {id, n, payload, by}."""
    if not bases:
        return {}
    out = {}
    for record, rid, n, payload, by in conn.execute(
            "SELECT r.atom_id::text, r.id::text, r.n, r.payload, c.person::text FROM atom_current r "
            "JOIN changeset c ON c.id = r.changeset_id WHERE r.atom_id = ANY(%s::uuid[])", (list(bases),)).fetchall():
        if bases.get(record) != rid:
            out[record] = {"id": rid, "n": n, "payload": payload, "by": by}
    return out
