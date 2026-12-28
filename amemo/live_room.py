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

Other fields of the body are whole values (`set`), each held by one person at a time (`hold`). The words an older
record has in `description` are its text: a room begins with them in the live text (opened) and reads every revision so
(Room._as_here), and the revision written from it has them in the body, as an edit by one person does.

Whose letters: one mark per character of the text: 0 — the base revision, n — the person with that number, 255 — an
earlier typing whose author the server does not know (a text that came back after a break). The marks follow the
text by the difference of the text before and after each change, so they do not depend on how either library counts
positions. A person who typed and erased leaves no mark and is not named in `with`.

The server refuses an update that adds letters under a Yjs client id that is not the sender's: a person cannot write
letters in another's name. A change is tried on a copy first: a text with a <private> mark or over the limit is never
applied, kept or sent (422 private_mark, 413 too_large), nor is a part that cannot go in yet: the library would keep it
unseen and let it in later under any name.

A revision written outside is merged into an open room only, where everyone gets the same letters of it. A room that is
gone is made again only from a document that already holds the current revision; from an older one its text goes, line
by line, into a new document of a new lineage (Room.renew). So no two documents of one lineage hold one revision in
different letters, and joining them never doubles a line. The next copy of the old lineage is joined with the old
document, and only what it adds there goes into the new one (Room.bring); one that may hold a line of a revision the
old document took from outside stays with its person (Room.knows), unless the room was made from that very copy.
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

from . import lang as lang_
from . import limits, merges, private, search
from .versions import merge as merge_

TEXT = "body"                                   # the root Text of the document
BASE, UNKNOWN = 0, 255                          # marks of whose letters: the base revision, an unknown earlier typing
NOT_SET = frozenset({"kind", "scope", "ref", "key", "provenance", "confidence"})
_SHAPES = {"set": list, "properties": list, "lang": dict, "text": dict, "content": dict, "map": dict}   # JSON type a merge rule needs
COLORS = 8
CLIENTS = 1 << 53                               # a Yjs client id is below this: the most a browser counts exactly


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


def _hangs(update: bytes, state: bytes) -> bool:
    """A part of the update could not go into a document of this state: letters after a gap, or an erasure of letters
    it does not have. The library keeps such a part without a word till the gap is filled."""
    vector, rest = _vector(state), pycrdt.get_update(update, state)
    letters, at = _uint(rest, 0)
    if letters:
        return True
    clients, at = _uint(rest, at)                     # the erasures stand whole in the rest
    for _ in range(clients):
        client, at = _uint(rest, at)
        ranges, at = _uint(rest, at)
        for _ in range(ranges):
            clock, at = _uint(rest, at)
            length, at = _uint(rest, at)
            if clock + length > vector.get(client, 0):
                return True
    return False


def _document(state: bytes | None = None) -> tuple[pycrdt.Doc, pycrdt.Text]:
    """A document with the one text of a room."""
    doc = pycrdt.Doc()
    doc[TEXT] = text = pycrdt.Text()
    if state is not None:
        doc.apply_update(state)
    return doc, text


def _segments(old: str, new: str) -> list[tuple[int, int, str]]:
    """The changes from old to new: (start, end in old, inserted text), in order. Whole lines first, then letters
    inside the lines that changed: a line added above another one that begins alike («- [ ] ») is a line of its own,
    and the letters of the other one stay in it (read-17 live-server-0)."""
    if old == new:
        return []
    a, b = old.splitlines(keepends=True), new.splitlines(keepends=True)
    start = 0
    top = min(len(a), len(b))
    while start < top and a[start] == b[start]:
        start += 1
    end = 0
    while end < top - start and a[len(a) - 1 - end] == b[len(b) - 1 - end]:
        end += 1
    at, a, b = sum(map(len, a[:start])), a[start:len(a) - end], b[start:len(b) - end]
    out = []
    for i1, i2, j1, j2 in _opcodes(a, b) or [(0, len(a), 0, len(b))]:
        place = at + sum(map(len, a[:i1]))
        out += [(place + i, place + j, text) for i, j, text in _letters("".join(a[i1:i2]), "".join(b[j1:j2]),
                                                                        alike=i2 - i1 == j2 - j1)]
    return out


def _opcodes(a, b) -> list[tuple[int, int, int, int]] | None:
    """The ranges in which a and b differ; None when the comparison costs too much: difflib visits every pair of equal
    items, whatever the lengths (read-2 live-5: 41 s for 2000 characters)."""
    counts = Counter(b)
    if sum(counts[x] for x in a) > merge_.MAX_PAIRS:
        return None
    return [tuple(rest) for op, *rest in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes()
            if op != "equal"]


def _letters(a: str, b: str, *, alike: bool) -> list[tuple[int, int, str]]:
    """The changes inside lines that changed. alike — as many lines as before: their common start and end are the same
    letters. Else (a line added beside one that changed) they may belong to another line: the longest common pieces
    decide, when that comparison is small enough."""
    start = 0
    top = min(len(a), len(b))
    while start < top and a[start] == b[start]:
        start += 1
    end = 0
    while end < top - start and a[len(a) - 1 - end] == b[len(b) - 1 - end]:
        end += 1
    small, new = a[start:len(a) - end], b[start:len(b) - end]
    if not small or not new:                          # only added or only erased: a line parted, two lines joined
        return [(start, start + len(small), new)]
    if not alike and (codes := _opcodes(a, b)) is not None:
        return [(i1, i2, b[j1:j2]) for i1, i2, j1, j2 in codes]
    codes = _opcodes(small, new)
    if codes is None:
        return [(start, start + len(small), new)]
    return [(start + i1, start + i2, new[j1:j2]) for i1, i2, j1, j2 in codes]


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


@dataclass
class Old:
    """What a room was made again from when it got a new document (renew)."""
    origin: str
    doc: pycrdt.Doc
    since: int | None                             # the number of the revision it was based on; None — see renew
    client: Any                                   # the Yjs client id of the editor that brought it


@dataclass
class Copy:
    """A copy that came back: the one a room was made again from, or the last one that brought its fields. The id of
    the room it is of, the last step of that room it has, its fields and the revision they are based on."""
    room: str
    step: int
    fields: dict
    n: int | None
    payload: dict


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
        self.doc, self.text = _document()
        self.text += text
        self.fields = _without_slot(payload, slot)
        self.marks: list[int] = [BASE] * len(text)
        self.field_by: dict[str, set[int]] = {}
        self.version = 0
        self.people: dict[str, Person] = {}
        self.held: dict[str, str] = {}            # field → conn
        self.left: dict[str, dict] = {}           # field → {"revision": n, "by": uid | None, "name", "value"}
        self.changed: dict[str, tuple[int, str | None]] = {}   # field → the step of its last change, whose conn
        self.variants = 0                         # text places of the last merge where both variants stand
        self.first_variant: int | None = None
        self.snapshots: dict[int, Snapshot] = {}
        self.empty_since: float | None = now
        self.numbers = 0
        self.saving = 0                           # saves of this text under way: its own revision is not a foreign one
        self.old: Old | None = None               # the document before renew
        self.copy: Copy | None = None             # see later

    @classmethod
    def again(cls, record: str, base: dict, state: bytes, fields, slot: str, now: float, *, key: str,
              origin: str) -> "Room":
        """A room that is gone, made again from the document of one who was in it: the same key and lineage, a new id.
        base — the revision that document is based on. Letters and fields it does not have are of people this server
        no longer knows (UNKNOWN). A copy of a room of 0.1.0a19 has `description` among its fields: it stays there."""
        apart = isinstance(fields, dict) and lang_.texts(fields.get("description"))
        room = cls(record, base, base["payload"] if apart else search.one_text(base["payload"]), slot, now, key=key,
                   origin=origin)
        old = str(room.text)
        room.doc, room.text = _document()
        new, _, part = room._try(state)
        room.doc.apply_update(part)
        room.marks = follow([BASE] * len(old), old, new, UNKNOWN)
        before, room.fields = room.fields, room._given(fields)
        for name in {*before, *room.fields}:
            if before.get(name) != room.fields.get(name):
                room._field(name, UNKNOWN)
        return room

    def renew(self, since: int | None, client) -> None:
        """The same text in a new document of a new lineage; the old one is kept for the copies still to come (bring).
        since — the number of the revision it was based on. None — a later revision was written from a shared text, so
        another copy may hold lines of it in letters of its own: none is let in but the one of the same editor
        (client), who comes again when the answer to the first time was lost."""
        text = str(self.text)
        self.old = Old(self.origin, self.doc, since, client)
        self.origin = str(uuid.uuid4())
        self.doc, self.text = _document()
        self.text += text

    def later(self, share: dict, since=None, held: dict | None = None) -> tuple[dict, list[str]]:
        """The fields of a copy that went further in the room this one was made again from: what was set there after
        the copy it was made from is joined with what the room has now, as a revision is (merge_in). since, held — the
        number and the body of the last revision that copy holds: one that the first copy lacked is joined with its
        fields before, and the changes are counted from there. Where both sides changed one place, or somebody is in
        the field, the room keeps its value and the other one is listed (left), of nobody in particular.
        ({field: value} of those that went in, None — taken away; the names of the fields listed, to say it again)."""
        copy, version = self.copy, share.get("version")
        if copy is None or share.get("room") != copy.room or not isinstance(version, int) or version <= copy.step:
            return {}, []
        try:
            given = self._given(share.get("fields"))
        except Refused:
            return {}, []
        was = copy.fields
        if held is not None and isinstance(since, int) and isinstance(copy.n, int) and since > copy.n:
            held = self._as_here(held)
            was = _merged(*(_without_slot(p, self.slot) for p in (self._as_here(copy.payload), was, held))).body
        else:
            since, held = copy.n, copy.payload
        names = {k for k in {*was, *given} - NOT_SET if was.get(k) != given.get(k)}
        if names & set(merges.BIB):
            names |= set(merges.BIB)                       # one card: its three fields are chosen together
        was, own, came = ({k: v for k, v in fields.items() if k in names} for fields in (was, self.fields, given))
        result = _merged(was, own, came)
        theirs = _theirs(was, own, came, result, self.slot)
        disputed = {p.path.split(".")[0].split("~")[0] for p in result.places} | self.held.keys()
        went = {k: result.body.get(k) for k in sorted(names - self.held.keys()) if result.body.get(k) != own.get(k)}
        fields = {k: v for k, v in (self.fields | went).items() if v is not None}
        if len(json.dumps(fields, ensure_ascii=False).encode("utf-8")) > limits.LIVE_FIELDS:
            return {}, []
        out = [k for k in sorted(names & disputed) if theirs.get(k) != fields.get(k)]
        for name in {*went, *out}:                         # the copy had what was left out by then, and went on
            n = self.left[name]["revision"] if name in self.left else None
            if n is None or (since is not None and n <= since):
                self.left.pop(name, None)
        self.fields = fields
        for name in went:
            self._field(name, UNKNOWN)
            self.version += 1
            self.changed[name] = (self.version, None)
        for name in out:
            self.left.setdefault(name, {"revision": None, "by": None, "name": None, "value": theirs.get(name)})
        self.copy = Copy(copy.room, version, given, since, held)
        return went, sorted({*went, *out} & self.left.keys())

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
        if not isinstance(client, int) or isinstance(client, bool) or not 0 <= client < CLIENTS:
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
        new, writers, _ = self._try(update, whole=True)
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
        old = str(self.text)
        new, mark, part = self._came(conn, state, self.doc)
        if mark is None and new == old:
            return None
        self.doc.apply_update(part)
        self._follow(old, new, UNKNOWN if mark is None else mark)
        self.version += 1
        return part

    def knows(self, origin: str, since, state: bytes) -> bool:
        """A document of that lineage, based on revision `since`, may come in (bring): it holds nothing of the revisions
        the old document lacked, or adds no letters but those of the editor the room was made from."""
        old = self.old
        if old is None or origin != old.origin:
            return False
        if old.since is not None and isinstance(since, int) and since <= old.since:
            return True
        return self._try(state, doc=old.doc)[1] <= {old.client}

    def bring(self, conn: str, state: bytes) -> bytes | None:
        """A document of the lineage this room had before renew: joined with the old one exactly, and what it adds or
        erases there goes into the room line by line. The update for the others; None when nothing in it was new."""
        doc = self.old.doc
        before = text_of(doc.get_update())
        new, mark, part = self._came(conn, state, doc)
        update, both = None, self.variants
        if new != before:
            now = self.payload()
            was, came = ({**now, "body": {**(now.get("body") or {}), self.slot: text}} for text in (before, new))
            update, _ = self.merge_in(came, was, UNKNOWN if mark is None else mark, keep_variants=True)
            self.variants += both
        doc.apply_update(part)
        return update

    def _came(self, conn: str, state: bytes, doc: pycrdt.Doc) -> tuple[str, int | None, bytes]:
        """The document of a person who comes back, tried on doc: the text of both, the mark of its new letters (None:
        it has none) and the part that is new."""
        person = self.who(conn)
        new, writers, part = self._try(state, doc=doc)
        if any(writers & p.clients for p in self.people.values() if p is not person and p.conns):
            raise Refused(400, "bad_change", "the text adds letters under the client id of another editor")
        return new, (person.n if writers <= person.clients else UNKNOWN) if writers else None, part

    def _try(self, update: bytes, *, whole: bool = False,
             doc: pycrdt.Doc | None = None) -> tuple[str, set[int], bytes]:
        """The text after the update, the client ids that have new letters in it and the part that went in, on a copy:
        refused before the room keeps or sends anything. The ids are found by the clocks of the copy before and
        after, not by the update's own state vector, which leaves out every change after a client's first. whole — an
        update of which a part cannot go in is refused: one editor's changes come in order, with nothing missing."""
        copy, text = _document((doc or self.doc).get_update())
        state = copy.get_state()
        before = _vector(state)
        try:
            copy.apply_update(update)
        except Exception:
            raise Refused(400, "bad_change", "update: the document cannot take it") from None
        after = copy.get_state()
        if whole and _hangs(update, after):
            raise Refused(400, "bad_change", "update: an earlier part of it is missing")
        writers = {c for c, clock in _vector(after).items() if clock > before.get(c, 0)}
        return self._allowed(copy, text), writers, copy.get_update(state)

    @staticmethod
    def _allowed(copy: pycrdt.Doc, text: pycrdt.Text) -> str:
        """The text of a document a room may hold, or the refusal."""
        if set(copy.keys()) != {TEXT}:
            raise Refused(400, "bad_change", f"update: only the text {TEXT!r} is shared")
        if len(copy.get_update()) > limits.LIVE_DOC:
            raise Refused(413, "too_large", f"a shared document of at most {limits.LIVE_DOC} bytes")
        new = str(text)
        if len(new.encode("utf-8")) > limits.LIVE_TEXT:
            raise Refused(413, "too_large", f"a shared text of at most {limits.LIVE_TEXT} bytes")
        if private.marked(new):
            raise Refused(422, "private_mark", "a private mark cannot go into a shared text")
        return new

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

    def set(self, conn: str, key, value, seen=None) -> None:
        """seen — the last step of the room this editor knows: a value another set after it is not on that screen yet,
        so it is not written over (409 field_moved). None — an older editor, which does not say it."""
        person = self.who(conn)
        if not isinstance(key, str) or key in NOT_SET:
            raise Refused(400, "bad_message", f"{key!r} is not set in a shared text")
        if self.held.get(key) != conn:
            raise Refused(409, "held", f"{key}: hold the field first (room.at)")
        step, by = self.changed.get(key, (0, None))
        if isinstance(seen, int) and step > seen and by != conn:
            raise Refused(409, "field_moved", f"{key}: another value came meanwhile")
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
        self.changed[key] = (self.version, conn)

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
        if self.first_variant is not None:
            for start, end, text in reversed(_segments(old, new)):
                if end <= self.first_variant:
                    self.first_variant += len(text) - (end - start)
                elif start < self.first_variant:
                    self.first_variant = start
        self.marks = follow(self.marks, old, new, mark)
        for snap in self.snapshots.values():
            snap.marks = follow(snap.marks, old, new, mark)

    def _field(self, key: str, mark: int) -> None:
        if mark == BASE:
            return
        self.field_by.setdefault(key, set()).add(mark)
        for snap in self.snapshots.values():
            snap.field_by.setdefault(key, set()).add(mark)

    def freeze(self, conn: str, now: float, keep: float = 60.0) -> Snapshot:
        """A version to be written. Of each person only the last one is kept, and none longer than `keep`."""
        person = self.who(conn)
        self.snapshots = {v: s for v, s in self.snapshots.items() if now - s.at < keep and s.by != person.uid}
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
        self.first_variant = None

    # --- a revision written outside the room ---

    def merge_in(self, body: dict, ancestor: dict | None, mark: int, *, revision: int | None = None,
                 by: str | None = None, name: str | None = None,
                 keep_variants: bool = False) -> tuple[bytes, list[str]]:
        """merge3(ancestor, room, incoming): text lines of both stay, the incoming first; a single field in dispute
        keeps the room's value and is listed (left) with the value the incoming one has there. The update that brings
        the room's text to the result. revision — the number of the incoming one; by, name — who wrote it."""
        body, ancestor = (_lined(self._as_here(p), self.slot) for p in (body, ancestor))
        result = _merged(ancestor, self.payload(), body)
        left = sorted({p.path.split(".")[0].split("~")[0] for p in result.places})
        theirs = _theirs(ancestor, self.payload(), body, result, self.slot) if left else {}
        merged = result.body
        body_ = merged.get("body") if isinstance(merged.get("body"), dict) else {}
        new = body_.get(self.slot) if isinstance(body_.get(self.slot), str) else ""
        if len(new.encode("utf-8")) > limits.LIVE_TEXT:
            raise Refused(413, "too_large", f"a shared text of at most {limits.LIVE_TEXT} bytes")
        if private.marked(new) or private.marked_fields(_without_slot(merged, self.slot)):
            raise Refused(422, "private_mark", "a private mark cannot go into a shared text")
        before, old = self.fields, str(self.text)
        update = _written(self.doc, new)
        self.doc.apply_update(update)
        if not keep_variants:
            self.first_variant = None
        self._follow(old, new, mark)
        self.variants = _variants(result)
        first = result.first_both.get(f"body.{self.slot}")
        if first is not None:
            self.first_variant = first if self.first_variant is None else min(first, self.first_variant)
        self.fields = _without_slot(merged, self.slot)
        for key in {*before, *self.fields}:              # a field the incoming text changed is of its person
            if before.get(key) != self.fields.get(key):
                self._field(key, mark)
                self.changed[key] = (self.version + 1, None)
        for key in left:
            self.left[key] = {"revision": revision, "by": by, "name": name}
            if not private.marked_fields(theirs.get(key)):
                self.left[key]["value"] = theirs.get(key)
        self.version += 1
        return update, left

    def _as_here(self, payload: dict | None) -> dict | None:
        """A revision as this room reads it: with one text, unless the room itself has a `description`."""
        if payload is None or lang_.texts(self.fields.get("description")):
            return payload
        return search.one_text(payload)

    # --- what a stream receives ---

    def variant_info(self) -> dict:
        info = {"variants": self.variants}
        if self.first_variant is not None:
            info["variant_line"] = str(self.text).count("\n", 0, self.first_variant) + 1
        return info

    def state(self, conn: str | None = None) -> dict:
        me = None
        if conn is not None:
            try:
                me = self.who(conn).n
            except Refused:
                me = None
        return {"room": self.id, "origin": self.origin, "record": self.record, "version": self.version,
                "slot": self.slot, **self.variant_info(),
                "base": self.base.get("n"), "base_id": id_of(self.base), "update": b64(self.doc.get_update()),
                "fields": self.fields,
                "people": [{"uid": p.uid, "name": p.name, "n": p.n, "color": p.color} for p in self.people.values()
                           if p.conns],
                "held": {k: self._holder(v) for k, v in self.held.items()},
                "left": self.places(), "you": me}

    def places(self) -> list[dict]:
        """«Не вошло»: the fields in dispute, each with the other value, its revision and who wrote it."""
        return [{"field": k, **v} for k, v in sorted(self.left.items())]

    def _holder(self, conn: str) -> int | None:
        for person in self.people.values():
            if conn in person.conns:
                return person.n
        return None


def _merged(ancestor: dict | None, own: dict, incoming: dict):
    """merge3 where a line both changed stays in both forms: nobody's words are lost."""
    result = merge_.merge3(ancestor, own, incoming)
    both = {p.path: "both" for p in result.places if p.text}
    return merge_.merge3(ancestor, own, incoming, choices=both) if both else result


def _theirs(ancestor: dict | None, own: dict, incoming: dict, result, slot: str) -> dict:
    """The fields with the incoming value at every place in dispute, what is not in dispute merged as in the room: what
    a press on the other's value sets, so the press takes nothing else back."""
    picks = {**result.chosen, **{p.path: "cloud" for p in result.places}}
    return _without_slot(merge_.merge3(ancestor, own, incoming, choices=picks).body, slot)


def _variants(result) -> int:
    """The text points where both sides wrote and both stand."""
    return len(result.both_added) + sum(1 for path in result.chosen if path.split(".")[0] == "body")


def _written(doc: pycrdt.Doc, new: str) -> bytes:
    """The update that makes the text of doc `new`; doc itself stays as it is."""
    work, text = _document(doc.get_update())
    old, state = str(text), work.get_state()
    with work.transaction(origin="server"):
        for i, j, insert in reversed(_segments(old, new)):
            start, stop = _offset(old, i), _offset(old, j)
            if stop > start:
                del text[start:stop]
            if insert:
                text.insert(start, insert)
    return work.get_update(state)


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
    return str(_document(state)[1])


def opened(payload: dict, lang: Any) -> tuple[dict, str]:
    """The record as a new room begins with it, and the language of its live text. lang — see slot_of: an app of
    0.1.0a19 names the one of its empty text field, whatever the language of the words in `description`."""
    whole = search.one_text(payload)
    slot = slot_of(whole, lang)
    return whole, slot if whole is payload or slot in whole["body"] else slot_of(whole, None)


def slot_of(payload: dict, lang: Any) -> str:
    """The language of the live text: the one the first opened the draft with, else the first of the body."""
    body = payload.get("body") if isinstance(payload.get("body"), dict) else {}
    if isinstance(lang, str) and 1 <= len(lang) <= 8:
        return lang
    return next(iter(body), "ru")
