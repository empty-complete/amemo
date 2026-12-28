"""The relay of the «now» channel on the person's own amemo (spec 2026-12-24-amemo-live-editing-design, «Канал»,
«Вход и проверки»): one reader per server, however many tabs are open; a stream per tab.

A tab opens GET /api/v1/live?crystal=…: the crystals it shows. For a crystal that is connected, kept in full
(remote.sync) and whose server has the feature live, the relay starts one Reader: a thread that holds the server's
stream (remote.stream) and sends beat. A crystal kept in brief, a disconnected one and an old server are never asked:
the tab gets hello with live false and nothing goes out.

Nothing of the server is trusted on receipt: an event over LIVE_EVENT_IN bytes closes the stream (for the person a
broken connection), the editing list is cut to LIVE_EDITING_IN rows, an event of an unknown kind is dropped. Record ids
are translated at this edge (sync_ids): the tabs see local ids only, the server wire ids only. A pencil sends the id of
the record and on, never its text (rule 2).

A tab opened with talk=true also hears talk {thread}: a chat of its person with Catalyst changed, here and not on a
server. Only the id of the chat goes out; the page reads the chat itself.

look from the server wakes the exchange of that connection (sync.look), not more often than TIMES["sync_look"].
The reader of a server closes TIMES["reader_after"] seconds after its last tab, and at the next look at the
connections (sweep) when the crystal is disconnected or kept in brief while a tab is open.
"""
from __future__ import annotations

import asyncio
import json
import logging
import secrets
import threading
import time
import uuid

from .. import cards, limits, live, live_room, private, remote, sync, sync_ids

log = logging.getLogger("amemo.service.live")
RETRY = (1.0, 2.0, 4.0, 8.0, 15.0)
# the kinds the relay knows; the room events go to the one tab that opened the room (ask and answer: every tab of the
# crystal), with the record in the local id
ROOM_EVENTS = frozenset({"ask", "answer", "room.open", "room.change", "room.set", "room.people", "room.aware",
                         "room.saved", "room.revision"})
EVENTS = frozenset({"hello", "editing", "look", "end"}) | ROOM_EVENTS
ROOM_MESSAGES = frozenset({"ask", "answer", "room.join", "room.resume", "room.change", "room.at", "room.set",
                           "room.aware", "room.freeze", "room.leave"})


class Tab:
    def __init__(self, crystals: list[str], loop, talk: str | None = None):
        self.id = secrets.token_urlsafe(9)
        self.crystals = crystals
        self.talk = talk                                  # whose talk with Catalyst it hears (login of the session)
        self.loop = loop
        self.queue: asyncio.Queue = asyncio.Queue()
        self.marks: set[tuple[str, str]] = set()          # (connection name, wire record) this tab marked

    def push(self, event: str, data: dict) -> None:
        try:
            self.loop.call_soon_threadsafe(self.queue.put_nowait, (event, data))
        except RuntimeError:                              # the loop of the tab is gone: the tab closes itself
            pass


class Reader:
    """The stream of one server: a thread reading events, and the marks this service sent."""

    def __init__(self, relay: "Relay", name: str, url: str, token: str, crystal: str, remote_id):
        self.relay, self.name, self.url, self.token = relay, name, url, token
        self.crystal, self.remote_id = crystal, remote_id
        self.conn: str | None = None
        self.you: dict | None = None
        self.features: list = []
        self.editing: dict[str, list] = {}                # wire record → people, as the server last said
        self.open = False
        self.marks: set[str] = set()                      # wire records marked through this reader
        self.stopped = threading.Event()
        self.unused_since: float | None = None
        self.reason: str | None = None
        self.watch = None
        self.looked = 0.0
        self.thread = threading.Thread(target=self.run, name=f"amemo-live-{name}", daemon=True)

    # --- the thread ---

    def run(self) -> None:
        tries = 0
        while not self.stopped.is_set():
            try:
                self._read()
                tries = 0
            except Exception as e:                        # noqa: BLE001 — a broken stream is a broken connection
                log.info("live %s: %s: %s", self.name, type(e).__name__, e)
            was_open, self.open, self.conn = self.open, False, None
            if self.reason == "format":                   # another format: as a server without live
                self.relay.tell(self, "hello", {"live": False})
                break
            if (was_open or tries == 0) and not self.stopped.is_set():     # stopped: who stopped it tells the tabs
                self.relay.tell(self, "hello", self.hello())
            if self.reason == "revoked" or self.stopped.is_set():
                if self.reason == "revoked":
                    self.relay.tell(self, "end", {"reason": "revoked"})
                break
            self.reason = None
            self.stopped.wait(RETRY[min(tries, len(RETRY) - 1)])
            tries += 1
        self.open = False

    def _read(self) -> None:
        response, self.watch = remote.stream(self.url, self.token, timeout=max(45.0, 3 * self.relay.times["comment"]))
        beat = threading.Thread(target=self._beat, name=f"amemo-live-beat-{self.name}", daemon=True)
        with response:
            event, data, size = "message", [], 0
            started = False
            while not self.stopped.is_set():
                line = response.readline(limits.LIVE_EVENT_IN + 2)
                if not line:
                    return
                if len(line) > limits.LIVE_EVENT_IN or (size := size + len(line)) > limits.LIVE_EVENT_IN:
                    raise ValueError("an event of the server is larger than allowed")
                text = line.decode("utf-8", "replace").rstrip("\r\n")
                if text == "":
                    if data:
                        self._event(event, "\n".join(data))
                        if not started and self.open:
                            started = True
                            beat.start()
                        if self.reason is not None:
                            return
                    event, data, size = "message", [], 0
                elif text.startswith(":"):                 # a comment keeps the connection open
                    size = 0 if not data else size
                elif text.startswith("event:"):
                    event = text[6:].strip()
                elif text.startswith("data:"):
                    data.append(text[5:].removeprefix(" "))

    def _beat(self) -> None:
        while self.open and not self.stopped.wait(self.relay.times["beat"]):
            if self.open and self.conn and self.send({"type": "beat"}) == 409 and self.watch is not None:
                self.watch.kill()                     # the server forgot this stream: read it again

    def _event(self, event: str, raw: str) -> None:
        if event not in EVENTS:
            return
        try:
            data = json.loads(raw)
        except ValueError:
            return
        if not isinstance(data, dict):
            return
        if event == "hello":
            if data.get("format") != live.FORMAT or not isinstance(data.get("conn"), str):
                self.reason = "format"
                return
            self.conn, self.you = data["conn"], data.get("you") if isinstance(data.get("you"), dict) else None
            self.features = [f for f in data.get("features") or [] if isinstance(f, str)][:50]
            self.editing = {}
            for row in (data.get("editing") or [])[:limits.LIVE_EDITING_IN]:
                if isinstance(row, dict) and isinstance(row.get("record"), str):
                    self.editing[row["record"]] = _people(row.get("people"))
            self.open = True
            for wire in sorted(self.marks):              # a new stream: the marks of this service again
                self.send({"type": "editing", "record": wire, "on": True})
            self.relay.tell(self, "hello", self.hello())
        elif event == "editing":
            wire = data.get("record")
            if not isinstance(wire, str):
                return
            people = _people(data.get("people"))
            if people:
                if wire not in self.editing and len(self.editing) >= limits.LIVE_EDITING_IN:
                    return
                self.editing[wire] = people
            else:
                self.editing.pop(wire, None)
            local = self.relay.local(self, [wire]).get(wire)
            if local is not None:
                self.relay.tell(self, "editing", {"record": local, "people": people})
        elif event == "look":
            now = time.monotonic()
            if now - self.looked >= self.relay.times["sync_look"]:
                self.looked = now
                sync.look(self.name)
        elif event == "end":
            self.reason = data.get("reason") if data.get("reason") in ("revoked", "behind", "stopped") else "stopped"
        elif event in ROOM_EVENTS:
            self.relay.room_event(self, event, data)

    # --- for the relay ---

    def send(self, body: dict) -> int:
        return self.ask(body)[0]

    def ask(self, body: dict) -> tuple[int, object]:
        """A message to the server: (status, its JSON answer or None)."""
        if not self.conn:
            return 503, None
        try:
            status, raw = remote.send(self.url, self.token, "/api/v1/live", {"conn": self.conn, **body})
        except OSError as e:
            log.info("live %s: a message did not go: %s", self.name, e)
            return 503, None
        try:
            return status, remote.parse_json(raw) if raw else None    # remote.send gives the bytes of the answer
        except ValueError:
            return status, None

    def hello(self) -> dict:
        people = self.relay.local(self, list(self.editing)) if self.editing else {}
        return {"live": True, "open": self.open, "you": self.you, "features": self.features,
                "editing": [{"record": people[w], "people": p} for w, p in sorted(self.editing.items()) if w in people]}

    def stop(self) -> None:
        self.stopped.set()
        if self.watch is not None:
            self.watch.kill()


def _marked(state) -> bool:
    """A private mark in the text of a whole document; one that cannot be read is left to the server to refuse."""
    if state is None:
        return False
    try:
        return private.marked(live_room.text_of(live_room.unb64(state, "share.state", limits.LIVE_DOC)))
    except Exception:                                     # noqa: BLE001 — not a document
        return False


def _people(value) -> list:
    out = []
    for p in value if isinstance(value, list) else []:
        if isinstance(p, dict) and isinstance(p.get("uid"), str):
            out.append({k: p.get(k) for k in ("uid", "name", "since", "room", "device") if k in p})
        if len(out) >= 50:
            break
    return out


class Relay:
    """Tabs and readers of the own service. Its methods run in the thread pool (they may read the database)."""

    def __init__(self, app, *, table: dict | None = None, clock=time.monotonic):
        self.app = app
        self.times = table or live.times()
        self.clock = clock
        self.tabs: dict[str, Tab] = {}
        self.room_tabs: dict[str, str] = {}               # local record of an open room → the tab that has it
        self.room_held: dict[str, tuple] = {}             # … → (the Yjs client id of its editor, the room)
        self.room_ids: dict[str, str] = {}                # room id → local record (room.open names both)
        self.readers: dict[str, Reader] = {}             # connection name → reader
        self.lock = threading.Lock()
        self._wire: dict[tuple[str, str], str] = {}      # (crystal, local) → wire
        self._local: dict[tuple[str, str], str] = {}     # (crystal, wire) → local

    # --- tabs ---

    def open_tab(self, crystals: list[str], talk: str | None = None) -> Tab:
        with self.lock:
            if len(self.tabs) >= limits.LIVE_TABS:
                raise live.Refused(503, "live_full", f"at most {limits.LIVE_TABS} tabs hold the channel")
            tab = Tab([str(c) for c in crystals], asyncio.get_running_loop(), talk)
            self.tabs[tab.id] = tab
        return tab

    def attach(self, tab: Tab) -> None:
        """For each crystal of the tab: hello at once (live false, or what the reader knows) and a reader if needed.
        First the id of the tab: its marks name it, and go off when it closes."""
        tab.push("tab", {"tab": tab.id})
        for crystal in tab.crystals:
            reader = self._reader(crystal)
            if reader is None:
                tab.push("hello", {"crystal": crystal, "live": False})
                continue
            reader.unused_since = None
            tab.push("hello", {"crystal": crystal, **reader.hello()})

    def talk(self, login: str, thread: str) -> None:
        """A chat of this person with Catalyst changed: a question, an answer, its name, or it is deleted."""
        with self.lock:
            tabs = [t for t in self.tabs.values() if t.talk == login]
        for tab in tabs:
            tab.push("talk", {"thread": thread})

    def close_tab(self, tab: Tab) -> None:
        with self.lock:
            self.tabs.pop(tab.id, None)
            left = [r for r, t in self.room_tabs.items() if t == tab.id]
            self.room_tabs = {r: t for r, t in self.room_tabs.items() if t != tab.id}
            rooms = [held[1] for r in left if (held := self.room_held.pop(r, None)) and held[1]]
        for reader in list(self.readers.values()):
            if rooms and reader.crystal in tab.crystals:   # a closed tab types no more: the others see it leave
                for room in rooms:
                    reader.send({"type": "room.leave", "room": room})
        for name, wire in sorted(tab.marks):
            reader = self.readers.get(name)
            if reader is not None and wire in reader.marks and not self._marked_elsewhere(name, wire):
                reader.marks.discard(wire)
                reader.send({"type": "editing", "record": wire, "on": False})
        self.sweep()

    def _marked_elsewhere(self, name: str, wire: str) -> bool:
        return any((name, wire) in t.marks for t in self.tabs.values())

    def _drop(self, reader: Reader) -> None:
        """Its crystal is asked no more (disconnected, in brief): the stream ends and the open tabs hear so."""
        with self.lock:
            if self.readers.get(reader.name) is reader:
                self.readers.pop(reader.name)
        reader.stop()
        self.tell(reader, "hello", {"live": False})

    def sweep(self) -> None:
        """Readers without a tab for TIMES["reader_after"] seconds stop, and those whose crystal is asked no more. An
        open tab gets a new one when the connection changed: another address («Перейти»), a new token (read-21)."""
        with self.lock:
            open_ = {c for t in self.tabs.values() for c in t.crystals}
        for crystal in open_ | {r.crystal for r in list(self.readers.values())}:
            try:
                if crystal in open_:
                    self._reader(crystal)
                elif self._remote(crystal) is None:
                    for reader in [r for r in list(self.readers.values()) if r.crystal == crystal]:
                        self._drop(reader)
            except Exception as e:                        # noqa: BLE001 — the database is away: looked at again later
                log.info("live %s: the connection is not read: %s: %s", crystal, type(e).__name__, e)
        now = self.clock()
        with self.lock:
            used = {c for t in self.tabs.values() for c in t.crystals}
            for name, reader in list(self.readers.items()):
                if reader.crystal in used:
                    reader.unused_since = None
                elif reader.unused_since is None:
                    reader.unused_since = now
                elif now - reader.unused_since >= self.times["reader_after"] or reader.stopped.is_set():
                    reader.stop()
                    self.readers.pop(name, None)

    def tell(self, reader: Reader, event: str, data: dict) -> None:
        for tab in list(self.tabs.values()):
            if reader.crystal in tab.crystals:
                tab.push(event, {"crystal": reader.crystal, **data})

    # --- which server, and its reader ---

    def _remote(self, crystal: str):
        try:
            uuid.UUID(crystal)
        except ValueError:
            return None
        with self.app.state.pool.connection() as conn:
            row = conn.execute("SELECT name, url, token, crystal, sync, id FROM remote WHERE crystal = %s",
                               (crystal,)).fetchone()
            if row is None or not row[4] or not row[2] or "live" not in sync.seen(conn, row[3]):
                return None
        return row

    def _reader(self, crystal: str) -> Reader | None:
        row = self._remote(crystal)
        if row is None:
            for old in [r for r in list(self.readers.values()) if r.crystal == crystal]:
                self._drop(old)
            return None
        name, url, token, crystal_id, _, remote_id = row
        with self.lock:
            reader = self.readers.get(name)
            if reader is not None and (reader.stopped.is_set() or reader.token != token or reader.url != url):
                reader.stop()
                reader = None
            if reader is None:
                reader = Reader(self, name, url, token, str(crystal_id), remote_id)
                self.readers[name] = reader
                reader.thread.start()
        return reader

    # --- ids at the edge ---

    def local(self, reader: Reader, wires: list[str]) -> dict[str, str]:
        out, missing = {}, []
        for w in wires:
            hit = self._local.get((reader.crystal, w))
            if hit is not None:
                out[w] = hit
            else:
                missing.append(w)
        if missing:
            with self.app.state.pool.connection() as conn:
                ids = sync_ids.Ids(conn, reader.remote_id, reader.crystal)
                for w in missing:
                    found = ids.record(w)
                    if found is not None:
                        out[w] = str(found)
                        self._keep(reader.crystal, str(found), w)
        return out

    def wire(self, reader: Reader, local: str) -> str | None:
        """The server's id of a local record of the crystal, only when the server confirmed it (it knows it)."""
        hit = self._wire.get((reader.crystal, local))
        if hit is not None:
            return hit
        with self.app.state.pool.connection() as conn:
            row = conn.execute(
                "SELECT coalesce(a.origin, a.id) FROM atom a JOIN sync_known k ON k.ref = a.id AND k.confirmed "
                "AND k.remote = %s WHERE a.id = %s AND a.crystal = %s", (reader.remote_id, local, reader.crystal)
            ).fetchone()
        if row is None:
            return None
        self._keep(reader.crystal, local, str(row[0]))
        return str(row[0])

    def _keep(self, crystal: str, local: str, wire: str) -> None:
        if len(self._wire) > 10_000:
            self._wire.clear()
            self._local.clear()
        self._wire[(crystal, local)] = wire
        self._local[(crystal, wire)] = local

    # --- messages and the list ---

    def post(self, body: dict) -> int | dict:
        """POST /live of a tab: {crystal, tab, type, …}. Only editing goes on to the server, and only the id."""
        crystal, kind = body.get("crystal"), body.get("type")
        if not isinstance(crystal, str):
            raise live.Refused(400, "bad_message", "crystal: the id of a crystal")
        if kind == "beat":
            return 204
        if kind in ROOM_MESSAGES:
            return self.room(body)
        if kind != "editing":
            raise live.Refused(400, "bad_message", f"unknown message type {kind!r}")
        on, local = body.get("on"), body.get("record")
        if not isinstance(on, bool) or not isinstance(local, str):
            raise live.Refused(400, "bad_message", "record and on are required")
        local = local.split(":", 1)[-1]
        try:
            local = str(uuid.UUID(local))
        except ValueError:
            raise live.Refused(400, "bad_message", "record: the id of a record") from None
        tab = self.tabs.get(body.get("tab")) if isinstance(body.get("tab"), str) else None
        row = self._remote(crystal)
        reader = self.readers.get(row[0]) if row is not None else None
        if reader is None:
            return 204                                    # no channel here: nothing goes out
        wire = self.wire(reader, local)
        if wire is None:
            return 204                                    # the server does not know the record: no mark
        if tab is not None:
            (tab.marks.add if on else tab.marks.discard)((reader.name, wire))
        if on:
            reader.marks.add(wire)
        elif self._marked_elsewhere(reader.name, wire):
            return 204
        else:
            reader.marks.discard(wire)
        status = reader.send({"type": "editing", "record": wire, "on": on})
        if status == 429:
            raise live.Refused(429, "too_many", "the server takes no more marks of this person")
        return 204

    # --- the shared text: messages of a tab, events of the server ---

    def room(self, body: dict):
        """A room message of a tab: the record goes out in the server's id; a document that comes back (share) is
        checked for a private mark here, before anything leaves this computer. One room is open in one tab (409
        open_elsewhere); the same editor in a tab whose stream was made again is not another one. The answer of the
        server comes back as it is (freeze, answer)."""
        crystal, kind = body.get("crystal"), body.get("type")
        row = self._remote(crystal) if isinstance(crystal, str) else None
        reader = self.readers.get(row[0]) if row is not None else None
        if reader is None or not reader.open:
            raise live.Refused(503, "live_off", "the channel of this crystal is not open")
        out = {k: v for k, v in body.items() if k not in ("crystal", "tab", "conn")}
        local = None
        if isinstance(body.get("record"), str):
            local = body["record"].split(":", 1)[-1]
            wire = self.wire(reader, local)
            if wire is None:
                raise live.Refused(409, "base_unknown", "the server does not know this record yet")
            out["record"] = wire
        share = body.get("share")
        if isinstance(share, dict) and (private.marked_fields(share.get("fields")) or _marked(share.get("state"))):
            raise live.Refused(422, "private_mark", "a private mark cannot go into a shared text")
        if kind in ("room.set",) and private.marked_fields(body.get("value")):
            raise live.Refused(422, "private_mark", "a private mark cannot go into a shared text")
        if kind == "room.set" and body.get("key") in cards.BIB_FIELDS:
            # some of its fields never leave this computer (cards.wire): a submit keeps them here, a room would not
            raise live.Refused(400, "bad_message", "a bibliography is saved by a submit, not set in a shared text")
        if any(k in out for k in ("share", "value", "incoming")):
            out = self.ids(reader, out, inward=False)  # share.base and references go as the server's ids
        tab = body.get("tab") if isinstance(body.get("tab"), str) else None
        client = body.get("client")
        entry = kind in ("room.resume", "room.join")
        if entry and tab not in self.tabs:
            # its stream is closed (a hidden tab): no event would reach it, and nothing would ever free the room
            raise live.Refused(503, "live_off", "the stream of this tab is closed: open it first")
        if local is not None and (entry or kind == "answer"):
            holder = self.room_tabs.get(local)
            same = client is not None and client == self.room_held.get(local, (None,))[0]
            if holder is not None and holder != tab and holder in self.tabs and not same:
                raise live.Refused(409, "open_elsewhere", "this shared text is open in another tab")
        if kind == "room.leave" and tab is not None and isinstance(body.get("room"), str):
            # the tab leaves its room (also after a save): the record is open in no tab, its questions go to all
            # (read-9 live-screens-4)
            gone = self.room_ids.get(body["room"])
            if gone is not None and self.room_tabs.get(gone) == tab:
                del self.room_tabs[gone]
                self.room_held.pop(gone, None)
        status, answer = reader.ask(out)
        if status >= 400:
            code = answer.get("code") if isinstance(answer, dict) else None
            raise live.Refused(status, code if isinstance(code, str) else "live_failed",
                               (answer or {}).get("detail", "the server refused") if isinstance(answer, dict)
                               else "the server refused")
        # an answer opens nothing yet: the one who said yes enters by room.join
        if local is not None and entry:
            room = answer.get("room") if isinstance(answer, dict) else None
            with self.lock:
                stays = tab in self.tabs
                if stays:
                    self.room_tabs[local], self.room_held[local] = tab, (client, room)
            if not stays:                                # the tab closed while the server answered
                if isinstance(room, str):
                    reader.send({"type": "room.leave", "room": room})
                raise live.Refused(503, "live_off", "the stream of this tab is closed: open it first")
            if isinstance(room, str):
                self.room_ids[room] = local              # so that its room.leave frees the tab
        return answer if isinstance(answer, dict) else status

    def ids(self, reader: Reader, value, *, inward: bool):
        """A room message or event with the ids of this crystal translated (sync_ids: local ids stay here). Going
        out, a reference to a row of another crystal leaves as the copy this crystal holds, as a forwarded edit
        does (body_out); one with no copy is refused: a private id never leaves (personal_reference). The question
        is asked about the ids of this computer, as outgoing.refusals does: the server's id of a record may stand
        here on a row of another crystal too (read-15 live-road-2)."""
        with self.app.state.pool.connection() as conn:
            ids = sync_ids.Ids(conn, reader.remote_id, reader.crystal)
            if inward:
                return ids.inward(value)
            refs = {uuid.UUID(m.group(2)) for m in sync_ids._REF.finditer(json.dumps(value)) if m.group(1) != "obj"}
            refs -= set(sync_ids.held(conn, reader.crystal, refs))
            if refs and conn.execute("SELECT 1 FROM atom WHERE id = ANY(%s::uuid[]) AND crystal <> %s LIMIT 1",
                                     (sorted(str(r) for r in refs), reader.crystal)).fetchone():
                raise live.Refused(422, "personal_reference", "a record of another crystal cannot go into a shared "
                                   "text: link it by its name")
            return ids.outward(ids.body_out(value))

    def room_event(self, reader: Reader, event: str, data: dict) -> None:
        wire = data.get("record")
        local = None
        if isinstance(wire, str):
            local = self.local(reader, [wire]).get(wire)
            if local is None:
                return                                    # a record this computer does not have: not shown
            data = {**data, "record": local}
        if event in ("room.open", "room.set", "room.revision", "room.saved"):
            data = self.ids(reader, data, inward=True)   # the fields of the room speak the server's ids
        room = data.get("room") if isinstance(data.get("room"), str) else None
        if event == "room.open" and room and local:
            if len(self.room_ids) > 1000:
                self.room_ids.clear()
            self.room_ids[room] = local
        if local is None and room:
            local = self.room_ids.get(room)
        holder = self.room_tabs.get(local) if local else None
        if holder not in self.tabs:                      # nobody there: a question goes to every tab
            holder = None
        for tab in list(self.tabs.values()):
            if reader.crystal in tab.crystals and (holder is None or tab.id == holder):
                tab.push(event, {"crystal": reader.crystal, **data})

    def editing(self, crystal: str) -> list[dict]:
        """GET /live/editing of a tab: from the reader's memory, else one read of the server's list."""
        row = self._remote(crystal)
        if row is None:
            return []
        reader = self.readers.get(row[0])
        if reader is None:
            reader = Reader(self, row[0], row[1], row[2], str(row[3]), row[5])
        if reader.open:
            return reader.hello()["editing"]
        import urllib.request

        request = urllib.request.Request(row[1].rstrip("/") + "/api/v1/live/editing", method="GET",
                                         headers={"Accept": "application/json"})
        request.add_unredirected_header("Authorization", f"Bearer {row[2]}")
        try:
            with remote._open(request, 10.0) as response:
                answer = remote.parse_json(remote.read_bounded(response, limits.LIVE_EVENT_IN))
        except (OSError, ValueError, remote.Unbounded):
            return []
        rows = [r for r in (answer.get("editing") or [])[:limits.LIVE_EDITING_IN]
                if isinstance(r, dict) and isinstance(r.get("record"), str)] if isinstance(answer, dict) else []
        people = self.local(reader, [r["record"] for r in rows]) if rows else {}
        return [{"record": people[r["record"]], "people": _people(r.get("people"))} for r in rows
                if r["record"] in people]

    def stop(self) -> None:
        with self.lock:
            readers, self.readers = list(self.readers.values()), {}
        for reader in readers:
            reader.stop()
