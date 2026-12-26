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
import os
import secrets
import time
import uuid
from dataclasses import dataclass, field

from . import limits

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


class Refused(Exception):
    """A refusal of the channel: status, code, text (the route turns it into problem+json)."""

    def __init__(self, status: int, code: str, detail: str):
        super().__init__(detail)
        self.status, self.code = status, code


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
    closed: str | None = None                     # why the stream ends: revoked, behind, stopped, silence


@dataclass
class Mark:
    since: str
    stream: str
    device: str | None


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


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

    def message(self, stream_id: str, principal, body) -> int:
        """POST /live: the message of a stream of the same token. Answer: the HTTP status (204)."""
        stream = self.streams.get(stream_id) if isinstance(stream_id, str) else None
        if stream is None or stream.who.token != str(principal.token_id):
            raise Refused(409, "no_stream", "no open stream of this token has this conn: open GET /api/v1/live first")
        now = self.clock()
        stream.sent = [t for t in stream.sent if now - t < 1.0]
        if len(stream.sent) >= limits.LIVE_RATE:
            raise Refused(429, "too_many", f"at most {limits.LIVE_RATE} messages a second")
        stream.sent.append(now)
        stream.last = now
        kind = body.get("type")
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
        raise Refused(400, "bad_message", f"unknown message type {kind!r}")

    # --- the check: silence, tokens and roles, look ---

    def silent(self) -> None:
        now = self.clock()
        for stream in list(self.streams.values()):
            if now - stream.last > self.times["silence"]:
                self.close(stream.id, None)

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
