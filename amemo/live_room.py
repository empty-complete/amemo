"""The shared text of one record (spec 2026-12-24-amemo-live-editing-design, «Общий текст», «Запись общего текста»).

A pure module: no database, no network, no clock of its own. The Hub of amemo/live.py keeps one Room per record that
is written together, in memory only: nothing of a room is written anywhere, and it is gone 15 minutes after its last
person left (TIMES["room"]) or when the server restarts.

The text is a Yjs document (pycrdt here, yjs with y-codemirror.next in the app): the body text of the language of
the room (`slot`) is the root Text "body". Its changes are Yjs updates; any order of them gives one text on every
side, so the room needs no order of its own.

One rule keeps every letter once: a text a person sends is never compared with the room's and merged line by line.
Only documents and changes of the room's own lineage (`origin`) come in. A person who comes back (a break, a closed
tab, a server that restarted) brings the whole document (Room.take), and a room that is gone is made again from it
(Room.again): a letter goes in once, an erased one never comes back. What a person typed outside the room goes in as
their own typing, by the app. Lines are merged only for a revision written outside the room (merge_in).
(The brief of line L4 chose Yjs and pycrdt over the spec's @codemirror/collab: the version count below is only a
count of accepted changes, for freezing, not an order the editors depend on.)

Other fields of the body are whole values (`set`), each held by one person at a time (`hold`).

Whose letters: one mark per character of the text: 0 — the base revision, n — the person with that number, 255 — an
earlier typing whose author the server does not know (a text that came back after a break). The marks follow the
text by the difference of the text before and after each change, so they do not depend on how either library counts
positions. A person who typed and erased leaves no mark and is not named in `with`.

The server refuses an update that adds letters under a Yjs client id that is not the sender's: a person cannot write
letters in another's name. A change is tried on a copy first: a text with a <private> mark or over the limit is never
applied, kept or sent (422 private_mark, 413 too_large).
"""
from __future__ import annotations

import base64
import binascii
import json
import difflib
import secrets
import uuid
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

import pycrdt

from . import limits, private
from .versions import merge as merge_

TEXT = "body"                                   # the root Text of the document
BASE, UNKNOWN = 0, 255                          # marks of whose letters: the base revision, an unknown earlier typing
NOT_SET = frozenset({"kind", "scope", "ref", "key", "provenance", "confidence"})
_SHAPES = {"set": list, "lang": dict, "text": dict, "content": dict, "map": dict}   # JSON type a merge rule needs
COLORS = 8


class Refused(Exception):
    """A refusal of the channel or of a room: status, code, text (the route turns it into problem+json)."""

    def __init__(self, status: int, code: str, detail: str):
        super().__init__(detail)
        self.status, self.code = status, code


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def unb64(value, what: str = "update", most: int | None = None) -> bytes:
    most = limits.LIVE_CHANGE if most is None else most
    if not isinstance(value, str):
        raise Refused(400, "bad_change", f"{what}: base64 is required")
    if len(value) > most * 4 // 3 + 8:
        raise Refused(413, "too_large", f"{what}: at most {most} bytes")
    try:
        return base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise Refused(400, "bad_change", f"{what}: not base64") from None


def _uint(data: bytes, at: int) -> tuple[int, int]:
    """A lib0 variable-length unsigned integer at `at`: (value, next position)."""
    value, shift = 0, 0
    while True:
        if at >= len(data) or shift > 63:
            raise ValueError("a broken number")
        byte = data[at]
        at += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, at
        shift += 7


def _vector(state: bytes) -> dict[int, int]:
    """A decoded state vector: client id → clock."""
    try:
        count, at = _uint(state, 0)
        out = {}
        for _ in range(count):
            client, at = _uint(state, at)
            clock, at = _uint(state, at)
            out[client] = clock
        return out
    except Exception:
        raise Refused(400, "bad_change", "update: not a Yjs update") from None


def _segments(old: str, new: str) -> list[tuple[int, int, str]]:
    """The changes from old to new: (start, end in old, inserted text), in order. A common start and end first, then
    difflib on the middle when it is small (a change of a few places), else the middle as one change."""
    if old == new:
        return []
    start = 0
    top = min(len(old), len(new))
    while start < top and old[start] == new[start]:
        start += 1
    end = 0
    while end < top - start and old[len(old) - 1 - end] == new[len(new) - 1 - end]:
        end += 1
    a, b = old[start:len(old) - end], new[start:len(new) - end]
    counts = Counter(b)
    # the cost of difflib is the pairs of equal characters, not the lengths (read-2 live-5: 41 s for 2000 characters)
    if not a or not b or sum(counts[x] for x in a) > merge_.MAX_PAIRS:
        return [(start, start + len(a), b)]
    out = []
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if op != "equal":
            out.append((start + i1, start + i2, b[j1:j2]))
    return out


def follow(marks: list[int], old: str, new: str, mark: int) -> list[int]:
    """The marks of whose letters after the text changed from old to new: inserted letters get `mark`."""
    out, at = [], 0
    for i, j, text in _segments(old, new):
        out += marks[at:i]
        out += [mark] * len(text)
        at = j
    out += marks[at:]
    return out


def lines(text) -> str:
    """The text as the editor of the app holds it: a line ends with \\n alone. The positions of the editor and of the
    document are the same only then (a body written on Windows may have \\r\\n)."""
    return text.replace("\r\n", "\n").replace("\r", "\n") if isinstance(text, str) else ""


def _offset(text: str, i: int) -> int:
    """pycrdt counts positions of a Text in UTF-8 bytes."""
    return len(text[:i].encode("utf-8"))


@dataclass
class Person:
    uid: str
    name: str | None
    n: int                                        # the number of the person in the marks, 1–254
    color: int
    conns: set = field(default_factory=set)       # streams of this person in the room
    clients: set = field(default_factory=set)     # Yjs client ids of this person


@dataclass
class Snapshot:
    """A frozen version (room.freeze): the body as it will be written and who made it."""
    version: int
    payload: dict
    with_: list[str]
    touched: bool
    unknown: bool
    at: float
    by: str
    # whose letters and fields came after this freeze: they are not in this version, so saving it keeps them
    marks: list[int] = field(default_factory=list)
    field_by: dict[str, set[int]] = field(default_factory=dict)


class Room:
    """One shared text of one record. base: {"id", "n", "payload"} of the current main revision on the server.
    origin — the lineage of the document: a room made again keeps it, a room made from a revision has a new one."""

    def __init__(self, record: str, base: dict, payload: dict, slot: str, now: float, *, key: str | None = None,
                 origin: str | None = None):
        self.id = str(uuid.uuid4())
        self.key = key or secrets.token_urlsafe(16)
        self.origin = origin or str(uuid.uuid4())
        self.record = record
        self.base = base
        self.slot = slot
        body = payload.get("body") if isinstance(payload.get("body"), dict) else {}
        text = lines(body.get(slot))
        self.doc = pycrdt.Doc()
        self.text = pycrdt.Text()
        self.doc[TEXT] = self.text
        self.text += text
        self.fields = _without_slot(payload, slot)
        self.marks: list[int] = [BASE] * len(text)
        self.field_by: dict[str, set[int]] = {}
        self.version = 0
        self.people: dict[str, Person] = {}
        self.held: dict[str, str] = {}            # field → conn
        self.left: dict[str, dict] = {}           # field → {"revision": n, "by": uid | None}
        self.variants = 0                         # text places of the last merge where both variants stand
        self.snapshots: dict[int, Snapshot] = {}
        self.empty_since: float | None = now
        self.numbers = 0

    @classmethod
    def again(cls, record: str, base: dict, state: bytes, fields, slot: str, now: float, *, key: str,
              origin: str) -> "Room":
        """A room that is gone, made again from the document of one who was in it: the same key and lineage, a new id.
        base — the revision that document is based on. Letters and fields it does not have are of people this server
        no longer knows (UNKNOWN)."""
        room = cls(record, base, base["payload"], slot, now, key=key, origin=origin)
        old, room.doc, room.text = str(room.text), pycrdt.Doc(), pycrdt.Text()
        room.doc[TEXT] = room.text
        new, _ = room._try(state)
        room.doc.apply_update(state)
        room.marks = follow([BASE] * len(old), old, new, UNKNOWN)
        before, room.fields = room.fields, room._given(fields)
        for name in {*before, *room.fields}:
            if before.get(name) != room.fields.get(name):
                room._field(name, UNKNOWN)
        return room

    def _given(self, fields) -> dict:
        """The fields of a document that comes back, checked as room.set checks them; the ones a room never takes
        stay the base's."""
        if not isinstance(fields, dict):
            raise Refused(400, "bad_message", "share.fields: the fields of the room are required")
        out = {k: v for k, v in _without_slot(fields, self.slot).items() if k not in NOT_SET and v is not None}
        for name, value in out.items():
            shape = _SHAPES.get(merge_.RULES.get(name, "single"))
            if shape is not None and not isinstance(value, shape):
                raise Refused(400, "bad_message", f"{name}: a {shape.__name__} is expected")
        if private.marked_fields(out):
            raise Refused(422, "private_mark", "a private mark cannot go into a shared text")
        if len(json.dumps(out, ensure_ascii=False).encode("utf-8")) > limits.LIVE_FIELDS:
            raise Refused(413, "too_large", f"the fields of a shared text of at most {limits.LIVE_FIELDS} bytes")
        return {k: v for k, v in self.fields.items() if k in NOT_SET} | out

    # --- people ---

    def join(self, uid: str, name: str | None, conn: str, client) -> Person:
        if not isinstance(client, int) or isinstance(client, bool) or not 0 <= client < 2 ** 53:
            raise Refused(400, "bad_message", "client: the Yjs client id of the editor is required")
        for other in self.people.values():
            if other.uid != uid and client in other.clients:
                raise Refused(409, "client_taken", "this Yjs client id belongs to another person in the room")
        person = self.people.get(uid)
        if person is None:
            if self.numbers >= 254:
                raise Refused(503, "room_full", "too many people have been in this room")
            self.numbers += 1
            person = Person(uid, name, self.numbers, (self.numbers - 1) % COLORS)
            self.people[uid] = person
        person.name = name or person.name
        person.conns.add(conn)
        person.clients.add(client)
        self.empty_since = None
        return person

    def leave(self, conn: str, now: float) -> None:
        for field_, holder in list(self.held.items()):
            if holder == conn:
                del self.held[field_]
        for person in self.people.values():
            person.conns.discard(conn)
        if not any(p.conns for p in self.people.values()):
            self.empty_since = now

    def conns(self) -> set[str]:
        return {c for p in self.people.values() for c in p.conns}

    def who(self, conn: str) -> Person:
        for person in self.people.values():
            if conn in person.conns:
                return person
        raise Refused(409, "not_in_room", "this stream has not joined the room")

    def idle(self, now: float, after: float) -> bool:
        return self.empty_since is not None and now - self.empty_since >= after

    # --- changes ---

    def change(self, conn: str, update: bytes) -> bytes:
        """Apply a Yjs update of a person; the update to send to everyone in the room (the same bytes)."""
        person = self.who(conn)
        if len(update) > limits.LIVE_CHANGE:
            raise Refused(413, "too_large", f"a change of at most {limits.LIVE_CHANGE} bytes")
        old = str(self.text)
        new, writers = self._try(update)
        if writers - person.clients:                       # nobody writes letters in another's name
            raise Refused(400, "bad_change", "the change adds letters under the client id of another editor")
        self.doc.apply_update(update)
        self._follow(old, new, person.n)
        self.version += 1
        return update

    def take(self, conn: str, state: bytes) -> bytes | None:
        """The whole document of a person who comes back, with what they typed meanwhile. It is of the room's lineage,
        so a letter the room has is not added again and one erased here stays erased. The update for the others; None
        when nothing in it was new. Letters under ids this room does not know are an earlier typing (UNKNOWN); under
        the id of another person who is in the room now they are refused."""
        person = self.who(conn)
        old = str(self.text)
        new, writers = self._try(state)
        if any(writers & p.clients for p in self.people.values() if p is not person and p.conns):
            raise Refused(400, "bad_change", "the text adds letters under the client id of another editor")
        if not writers and new == old:
            return None
        before = self.doc.get_state()
        self.doc.apply_update(state)
        self._follow(old, new, person.n if writers <= person.clients else UNKNOWN)
        self.version += 1
        return self.doc.get_update(before)

    def _try(self, update: bytes) -> tuple[str, set[int]]:
        """The text after the update and the client ids that have new letters in it, on a copy: refused before the
        room keeps or sends anything. The ids are found by the clocks of the copy before and after, not by the
        update's own state vector, which leaves out every change after a client's first."""
        copy = pycrdt.Doc()
        copy[TEXT] = text = pycrdt.Text()
        copy.apply_update(self.doc.get_update())
        before = _vector(copy.get_state())
        try:
            copy.apply_update(update)
        except Exception:
            raise Refused(400, "bad_change", "update: the document cannot take it") from None
        writers = {c for c, clock in _vector(copy.get_state()).items() if clock > before.get(c, 0)}
        if set(copy.keys()) != {TEXT}:
            raise Refused(400, "bad_change", f"update: only the text {TEXT!r} is shared")
        if len(copy.get_update()) > limits.LIVE_DOC:
            raise Refused(413, "too_large", f"a shared document of at most {limits.LIVE_DOC} bytes")
        new = str(text)
        if len(new.encode("utf-8")) > limits.LIVE_TEXT:
            raise Refused(413, "too_large", f"a shared text of at most {limits.LIVE_TEXT} bytes")
        if private.marked(new):
            raise Refused(422, "private_mark", "a private mark cannot go into a shared text")
        return new, writers

    def hold(self, conn: str, keys) -> None:
        self.who(conn)
        if not isinstance(keys, list) or not all(isinstance(k, str) and k for k in keys) or len(keys) > 20:
            raise Refused(400, "bad_message", "hold: a list of field names")
        for key in keys:
            holder = self.held.get(key)
            if holder is not None and holder != conn:
                raise Refused(409, "held", f"{key}: another person is editing this field")
        for key, holder in list(self.held.items()):
            if holder == conn and key not in keys:
                del self.held[key]
        for key in keys:
            self.held[key] = conn

    def set(self, conn: str, key, value) -> None:
        person = self.who(conn)
        if not isinstance(key, str) or key in NOT_SET:
            raise Refused(400, "bad_message", f"{key!r} is not set in a shared text")
        if self.held.get(key) != conn:
            raise Refused(409, "held", f"{key}: hold the field first (room.at)")
        if key == "body":
            if not isinstance(value, dict) or self.slot in value:
                raise Refused(400, "bad_message", "body: the other languages only; the live text is the room's")
        if private.marked_fields(value):
            raise Refused(422, "private_mark", "a private mark cannot go into a shared text")
        shape = _SHAPES.get(merge_.RULES.get(key, "single"))
        if value is not None and shape is not None and not isinstance(value, shape):
            raise Refused(400, "bad_message", f"{key}: a {shape.__name__} is expected")
        after = {k: v for k, v in self.fields.items() if k != key} | ({} if value is None else {key: value})
        if len(json.dumps(after, ensure_ascii=False).encode("utf-8")) > limits.LIVE_FIELDS:
            raise Refused(413, "too_large", f"the fields of a shared text of at most {limits.LIVE_FIELDS} bytes")
        if value is None:
            self.fields.pop(key, None)
        else:
            self.fields[key] = value
        self._field(key, person.n)
        self.left.pop(key, None)
        self.version += 1

    # --- the body, freezing and saving ---

    def payload(self) -> dict:
        out = dict(self.fields)
        body = dict(out.get("body") or {})
        text = str(self.text)
        if text or self.slot in body:
            body[self.slot] = text
        if body:
            out["body"] = body
        return out

    def _follow(self, old: str, new: str, mark: int) -> None:
        """Letters of `mark` from old to new: in the room and in every frozen version since."""
        self.marks = follow(self.marks, old, new, mark)
        for snap in self.snapshots.values():
            snap.marks = follow(snap.marks, old, new, mark)

    def _field(self, key: str, mark: int) -> None:
        if mark == BASE:
            return
        self.field_by.setdefault(key, set()).add(mark)
        for snap in self.snapshots.values():
            snap.field_by.setdefault(key, set()).add(mark)

    def freeze(self, conn: str, now: float) -> Snapshot:
        person = self.who(conn)
        numbers = {m for m in self.marks if m not in (BASE, UNKNOWN)}
        unknown = UNKNOWN in self.marks
        for by in self.field_by.values():
            numbers |= by - {BASE, UNKNOWN}
            unknown = unknown or UNKNOWN in by
        others = sorted(p.uid for p in self.people.values() if p.n in numbers and p.uid != person.uid)
        snap = Snapshot(self.version, self.payload(), others, bool(others), unknown, now, person.uid,
                        marks=[BASE] * len(str(self.text)))
        self.snapshots[self.version] = snap
        return snap

    def snapshot(self, version, now: float, keep: float) -> Snapshot | None:
        self.snapshots = {v: s for v, s in self.snapshots.items() if now - s.at < keep}
        return self.snapshots.get(version) if isinstance(version, int) else None

    def saved(self, revision: dict, snap: Snapshot | None = None) -> None:
        """The text was written: the new revision is the base, the count of letters starts from it. What came after
        the written freeze is not in it and keeps its people (read-2 live-7)."""
        self.base = revision
        if snap is not None and len(snap.marks) == len(str(self.text)):
            self.marks = list(snap.marks)
            self.field_by = {k: set(v) for k, v in snap.field_by.items()}
        else:
            self.marks = [BASE] * len(str(self.text))
            self.field_by = {}
        self.snapshots.clear()
        self.left.clear()
        self.variants = 0

    # --- a revision written outside the room ---

    def merge_in(self, body: dict, ancestor: dict | None, mark: int, *, revision: int | None = None,
                 by: str | None = None) -> tuple[bytes, list[str]]:
        """merge3(ancestor, room, incoming): text lines of both stay, the incoming first; a single field in dispute
        keeps the room's value and is listed (left). The update that brings the room's text to the result."""
        body, ancestor = _lined(body, self.slot), _lined(ancestor, self.slot)
        result = merge_.merge3(ancestor, self.payload(), body)
        both = {p.path: "both" for p in result.places if p.text}
        if both:                                         # a line both changed: both stay, nobody's words are lost
            result = merge_.merge3(ancestor, self.payload(), body, choices=both)
        left = sorted({p.path.split(".")[0].split("~")[0] for p in result.places})
        # «Два варианта: N»: the text points where both sides wrote and both stand
        self.variants = len(result.both_added) + sum(1 for path in result.chosen if path.split(".")[0] == "body")
        merged = result.body
        body_ = merged.get("body") if isinstance(merged.get("body"), dict) else {}
        new = body_.get(self.slot) if isinstance(body_.get(self.slot), str) else ""
        if len(new.encode("utf-8")) > limits.LIVE_TEXT:
            raise Refused(413, "too_large", f"a shared text of at most {limits.LIVE_TEXT} bytes")
        if private.marked(new) or private.marked_fields(_without_slot(merged, self.slot)):
            raise Refused(422, "private_mark", "a private mark cannot go into a shared text")
        before = self.fields
        update = self._rewrite(new, mark)
        self.fields = _without_slot(merged, self.slot)
        for key in {*before, *self.fields}:              # a field the incoming text changed is of its person
            if before.get(key) != self.fields.get(key):
                self._field(key, mark)
        for key in left:
            self.left[key] = {"revision": revision, "by": by}
        self.version += 1
        return update, left

    def _rewrite(self, new: str, mark: int) -> bytes:
        old = str(self.text)
        state = self.doc.get_state()
        with self.doc.transaction(origin="server"):
            for i, j, text in reversed(_segments(old, new)):
                start, stop = _offset(old, i), _offset(old, j)
                if stop > start:
                    del self.text[start:stop]
                if text:
                    self.text.insert(start, text)
        self._follow(old, new, mark)
        return self.doc.get_update(state)

    # --- what a stream receives ---

    def state(self, conn: str | None = None) -> dict:
        me = None
        if conn is not None:
            try:
                me = self.who(conn).n
            except Refused:
                me = None
        return {"room": self.id, "origin": self.origin, "record": self.record, "version": self.version,
                "slot": self.slot, "variants": self.variants,
                "base": self.base.get("n"), "base_id": id_of(self.base), "update": b64(self.doc.get_update()),
                "fields": self.fields,
                "people": [{"uid": p.uid, "name": p.name, "n": p.n, "color": p.color} for p in self.people.values()
                           if p.conns],
                "held": {k: self._holder(v) for k, v in self.held.items()},
                "left": [{"field": k, **v} for k, v in sorted(self.left.items())], "you": me}

    def _holder(self, conn: str) -> int | None:
        for person in self.people.values():
            if conn in person.conns:
                return person.n
        return None


def id_of(revision: dict) -> str | None:
    """The id of a base revision, as room.open, room.saved and room.revision give it with its number (the base of
    the typed text, read-8 live-witness-1)."""
    value = revision.get("id")
    return str(value) if value is not None else None


def _lined(payload: dict | None, slot: str) -> dict | None:
    """The payload with the live text as the editor holds it (lines)."""
    body = payload.get("body") if isinstance(payload, dict) else None
    if not isinstance(body, dict) or "\r" not in str(body.get(slot) or ""):
        return payload
    return {**payload, "body": {**body, slot: lines(body[slot])}}


def _without_slot(payload: dict, slot: str) -> dict:
    out = {k: v for k, v in payload.items()}
    body = out.get("body")
    if isinstance(body, dict):
        rest = {k: v for k, v in body.items() if k != slot}
        if rest:
            out["body"] = rest
        else:
            out.pop("body", None)
    return out


def text_of(state: bytes) -> str:
    """The text of a whole Yjs state (a draft, a test)."""
    doc = pycrdt.Doc()
    doc[TEXT] = text = pycrdt.Text()
    doc.apply_update(state)
    return str(text)


def slot_of(payload: dict, lang: Any) -> str:
    """The language of the live text: the one the first opened the draft with, else the first of the body."""
    body = payload.get("body") if isinstance(payload.get("body"), dict) else {}
    if isinstance(lang, str) and 1 <= len(lang) <= 8:
        return lang
    return next(iter(body), "ru")
