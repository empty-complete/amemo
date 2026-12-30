// One text for two people in the browser (spec «Сейчас», «Общий текст», «Общий редактор»): the text of the record
// is a Yjs document bound to the CodeMirror editor by y-codemirror.next; the changes go to the room through the
// channel (POST /api/v1/live, room.change), the others' come back through its stream. Loaded only when a shared text
// opens (a lazy chunk).
//
// One rule keeps every letter once: a text is never compared with the room's and merged line by line. The first
// entry brings nothing (room.join, the room gives its whole state). Every later one, after a break, a restart of the
// server or a closed tab, brings the whole document (room.resume): a letter goes in once, an erased one never comes
// back. What was typed in the ordinary editor before goes in as this person's own typing (carry). A change stays in
// `pending` until the server took it. A room that went on with a newer revision than this document holds gives a new
// document in its place (room.open, moved): what was sent is in it already, the rest goes in as own typing (move).
import { EditorState, type Extension, Text } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from "y-codemirror.next";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { remoteRanges } from "../write/sharedLines";
import { asRoom, canSet, fieldPlan, inRoom, type LeftOut, same, slotText, withoutSlot } from "./fields";
import type { Kept } from "./kept";
import type { RoomAnswer } from "./stream";
import { changesOf, lines } from "./textChange";

/** The private mark, as amemo/private.py marks it: any case, spaces inside the brackets. */
const MARK = /<\s*\/?\s*private\s*>/gi;
const marks = (text: string) => text.match(MARK)?.length ?? 0;

/** An id of a record or a file written as text. In a shared text only the server's ids stand (those the room
 * brought); one typed or pasted here is an id of this computer, which leads nowhere for the others. */
const ID = /\b(?:atm|ent|obj):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** Ids the new text has more often than the old one: added by this change. */
export function addedIds(before: string, after: string): string[] {
  const count = (t: string) => {
    const out = new Map<string, number>();
    for (const m of t.matchAll(ID)) out.set(m[0].toLowerCase(), (out.get(m[0].toLowerCase()) ?? 0) + 1);
    return out;
  };
  const old = count(before);
  return [...count(after)].filter(([id, n]) => n > (old.get(id) ?? 0)).map(([id]) => id);
}

const REMOTE = Symbol("remote");
const CARRIED = Symbol("carried"); // typed before the shared text opened: Ctrl+Z does not take it away at once
const TAB = Symbol("tab"); // from the copy another tab of this browser kept
const FLUSH = 60; // ms: typing goes in small batches
const AWARE = 100; // ms between two cursor messages
const PAUSE = 500; // ms after «too many messages»
const OPENS = 10_000; // ms: an entry was taken, and its room.open must come
const AGAIN = [1000, 2000, 5000]; // ms before the next try to come back
const ON_ITS_WAY = 1000; // ms: the event of a value another set, already named by a refusal
const LARGE = 200 << 10; // bytes of one change (the server takes 256 KB); a larger one goes with the whole document
const LONG = 512 << 10; // bytes of a shared text (amemo/limits.py LIVE_TEXT)

type Fields = Record<string, unknown>;
export type SharedState = "joining" | "open" | "offline" | "closed";
export type Ended = "closed" | "read_only" | "record_closed" | "other_tab" | "not_together";

/** The refusal that ended a shared text, in the words of the screen. */
export function endOf(a: { status: number; code?: string }): Ended {
  if (a.status === 401) return "closed";
  if (a.code === "forbidden") return "read_only";
  if (a.code === "base_unknown" || a.code === "not_found" || a.code === "gone") return "record_closed";
  if (a.code === "open_elsewhere") return "other_tab";
  return a.status === 403 && a.code !== "bad_key" ? "closed" : "not_together";
}

/** The connection or the room was lost, not the right to be in it: the text comes back by itself. */
const lost = (a: RoomAnswer) =>
  a.status === 0 ||
  a.status >= 500 ||
  a.status === 429 ||
  a.status === 404 ||
  a.code === "no_stream" ||
  a.code === "not_in_room";

export interface RoomPerson {
  uid: string;
  name: string | null;
  n: number;
  color: number;
}

/** The place of the cursor in the editor that takes over, and whether it takes the focus. */
export interface Landing {
  anchor: number;
  head: number;
  focused: boolean;
}

export interface SharedOptions {
  crystal: string;
  record: string;
  room: string;
  key: string;
  me: { name: string; color: string; colorLight: string };
  /** The body slot of this screen; the room gives its own when it opens. */
  slot: string;
  /** The message to the server (liveStream.room). */
  post: (body: Record<string, unknown>) => Promise<RoomAnswer>;
  /** The payload the editor opened with (the revision its text began from): the fields this person changed are
   * counted from it. Absent: from the room's fields when it first opened. */
  from?: () => Record<string, unknown> | null | undefined;
  /** The id of that revision: a room based on it has nothing to write until something is changed. */
  fromId?: () => string | null | undefined;
  /** The copy kept on this computer: the document goes on from it. */
  kept?: Kept | null;
  /** The cursor of the editor that shows this text now; null: none does. */
  here?: () => Landing | null;
  onChange?: () => void;
  /** The copies other tabs of this browser kept of the text of that lineage. */
  others?: (origin: string | null) => Kept[];
  /** This text has a new document (move), of another lineage than `was`: the editor shows it anew. all: no copy of
   * another tab has letters of the old text that were not here. */
  onMoved?: (was: string | null, all: boolean) => void;
  /** A piece the shared text does not take: it is not in it, or stays on this screen. null: the next letter went in. */
  onRefused?: (code: string | null) => void;
}

/** An own set the server has not answered yet, or whose answer was lost: its event, or the next room.open, tells
 * whether it went in. */
interface Asked {
  value: unknown;
  /** The value was seen in the room. */
  in: boolean;
  /** The room opened again before the answer, and the value was not in it. */
  again: boolean;
  /** Taken for sure: only its event is missing. */
  sure: boolean;
  /** What a good answer in time would have done here; set once there was none. */
  late: (() => void) | null;
}

const b64 = (u: Uint8Array) => {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export class SharedText {
  doc = new Y.Doc();
  text = this.doc.getText("body");
  awareness = new Awareness(this.doc);
  undo = new Y.UndoManager(this.text);
  state: SharedState = "joining";
  version = 0;
  people: RoomPerson[] = [];
  held: Record<string, number | null> = {};
  /** «Не вошло» of the room: the values of a revision written outside it; everyone in it has the same list. */
  left: LeftOut[] = [];
  /** Own values that gave way to the ones in the room, by field: «Не вошло» shows them here («Моё»), and only a press
   * puts one in. No save writes one over the value of another. */
  aside: Record<string, unknown> = {};
  /** Fields the form has to take from the room, whatever stands in it, with the own value that gave way there. */
  taken = new Map<string, unknown>();
  you: number | null = null;
  saved: { revision: number; at: number; by: string | null } | null = null;
  /** A relative position in the server copy follows local typing too. */
  variants = 0;
  private firstVariant: Y.RelativePosition | null = null;
  /** Why the shared text ended for this person: the page takes it into the ordinary editor and says why. */
  ended: Ended | null = null;
  /** The last refusal of the server, for the words of the line. */
  refusal: { status: number; code?: string } | null = null;
  /** The room opened for this editor once (room.open). */
  opened = false;
  /** Something here is of this person (typed, or a kept copy): only then a copy is kept on this computer. */
  mine = false;
  /** The lineage of the document: the server takes it back only into a room of the same one. */
  origin: string | null = null;
  /** The fields of the room (all but the live text) now, and those this person's editor began from (see from): what
   * the form holds over start is this person's own change. */
  fields: Record<string, unknown> = {};
  start: Record<string, unknown> = {};
  /** Grows when the form has something to look at: a field, who holds one, the connection. */
  stamp = 0;
  /** This person set a field in the room, and it is not written yet. */
  wrote = false;
  /** The revision the room's text is based on, the one value every later step counts from (read-8 live-witness-1):
   * set by room.open, room.saved (own or another's) and room.revision. */
  base: { id: string; n: number | null } | null = null;
  /** The payload of that revision, only while it is known for sure; null: «Готово» stays active. */
  private clean: Fields | null = null;
  /** The last own text sent to be written together: the version it was frozen at, its payload and its base. */
  private goes: { version: number; payload: Fields; base: string | undefined } | null = null;
  /** Fields a save alone wrote past the room stand here already, and their revision has not come yet. */
  private past = false;
  /** The body slot of the live text: the room's, whatever the language of this screen; until the room opens, the
   * one of the kept copy or of the screen (read-8 live-witness-0). */
  slot: string;
  private pending: Uint8Array[] = [];
  /** What the server is known to have, with the version of the same moment: fed only by its own events. */
  private known = new Y.Doc();
  /** The same from a later copy of another tab, until the room opens here again. */
  private heard: { synced: string | null } | null = null;
  /** The text of the last room.resume, and its number: the room.open of an earlier one brings an older text. */
  private sent: string | null = null;
  private turn = 0;
  /** The document is one of the room: it opened here, or came from the kept copy. */
  private whole = false;
  private entering = false;
  private stale = false;
  private gone = false;
  private tries = 0;
  private sending: Promise<boolean> | null = null;
  /** The field this person is in; the fields the server holds for this editor (null: not known). */
  private at: string | null = null;
  private holding: string | null = "";
  /** The messages about fields go one after another: each hold takes the place of the one before. */
  private steps: Promise<unknown> = Promise.resolve();
  /** Own sets whose event has not come back yet, by field; the step of the last one that did. */
  private echo = new Map<string, number>();
  private wroteAt = 0;
  /** The step of the last letters of this person: one of a person in two editors counts as well. */
  private typedAt = 0;
  /** The last own value of the form each field of the room took, numbered; how many there were at each counted(). */
  private placed = new Map<string, { value: unknown; n: number }>();
  private sets = 0;
  private counts = new WeakMap<Fields, number>();
  /** Own values the server took whose event has not come back: an event of before them does not take them away. */
  private ahead = new Map<string, unknown>();
  /** The last own set of a field, while nobody knows yet whether the server took it. */
  private asked = new Map<string, Asked>();
  /** Fields an own set of which waits for its answer. Its event may be here first; what the form is counted from comes
   * with the answer, so the form is not changed in between. */
  readonly going = new Set<string>();
  /** What a save alone laid over the room of the fields a room never takes; was: the value the room had. */
  private over = new Map<string, { was: unknown; value: unknown }>();
  /** What the room had when an own value gave way to it. */
  private gave: Fields = {};
  /** What the form was counted from before that. */
  readonly before: Fields = {};
  /** The ordinary text in another language of the body, typed before this one opened: only an own save takes it. */
  beside: { slot: string; text: string } | null = null;
  /** Changes of the text typed here, and how many there were at the last freeze. */
  private strokes = 0;
  private frozen = 0;
  private landing: Landing | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private back: ReturnType<typeof setTimeout> | null = null;
  private awareTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly o: SharedOptions) {
    this.slot = o.slot;
    const kept = o.kept;
    if (kept) {
      Y.applyUpdate(this.doc, unb64(kept.state), REMOTE);
      this.slot = kept.slot ?? o.slot;
      this.origin = kept.origin ?? null;
      this.base = kept.base ?? null;
      this.version = kept.version ?? 0;
      this.fields = withoutSlot(kept.payload, this.slot);
      this.whole = true;
      this.mine = true;
    }
    this.listen();
  }

  /** The changes and the cursor of this editor go to the room. */
  private listen() {
    const { doc, awareness } = this;
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE || this.gone || doc !== this.doc) return;
      this.mine = true;
      this.strokes += 1;
      this.pending.push(update);
      this.schedule();
      this.o.onRefused?.(null);
      this.o.onChange?.();
    });
    awareness.setLocalStateField("user", this.o.me);
    awareness.on("update", (_: unknown, origin: unknown) => {
      if (origin === REMOTE || this.awareTimer || this.gone || awareness !== this.awareness) return;
      this.awareTimer = setTimeout(() => {
        this.awareTimer = null;
        if (!this.is("open")) return;
        const state = b64(encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
        void this.tell({ type: "room.aware", state });
      }, AWARE);
    });
  }

  private is(state: SharedState) {
    return this.state === state;
  }

  get baseN(): number | null {
    return this.base?.n ?? null;
  }

  /** The editor's extension, new for each editor that shows this text: the shared text, the others' cursors, Ctrl+Z
   * of own changes only, no private mark. */
  extension(): Extension {
    const { text, doc, awareness } = this;
    return [
      yCollab(text, awareness, { undoManager: this.undo }),
      // yCollab dispatches a transaction on awareness changes. Local typing reaches Yjs after this one.
      remoteRanges.of((tr) => {
        const ranges = [];
        const changes = tr?.docChanged && !tr.annotation(ySyncAnnotation) ? tr.changes : null;
        const at = (pos: Y.RelativePosition) => {
          try {
            const here = Y.createAbsolutePositionFromRelativePosition(pos, doc);
            if (here?.type === text) return changes ? changes.mapPos(here.index, 1) : here.index;
          } catch {
            // An unreadable cursor must not stop typing here.
          }
        };
        for (const [id, { cursor }] of awareness.getStates()) {
          if (id === doc.clientID || !cursor?.anchor || !cursor.head) continue;
          const a = at(cursor.anchor);
          const b = at(cursor.head);
          if (a === undefined || b === undefined) continue;
          ranges.push({ from: Math.min(a, b), to: Math.max(a, b) });
        }
        return ranges;
      }),
      keymap.of(yUndoManagerKeymap),
      EditorState.transactionFilter.of((tr) => {
        // the room's own changes go in as they are: nothing is rewritten, so no cursor moves, no letter becomes the
        // reader's, and the editor never parts from the document
        if (!tr.docChanged || tr.annotation(ySyncAnnotation)) return tr;
        const [before, after] = [tr.startState.doc.toString(), tr.newDoc.toString()];
        if (marks(after) > marks(before)) {
          this.o.onRefused?.("private");
          return [];
        }
        if (addedIds(before, after).length) {
          this.o.onRefused?.("id"); // an id typed or pasted by this person does not go in
          return [];
        }
        return tr;
      }),
    ];
  }

  // --- into the room and back ---

  /** Into the room. The first time with nothing: the room gives its whole state. A document that is one of the room
   * already goes with all it holds, and what was unsent is in it. No connection or no room: again by itself, after a
   * pause; any other refusal ends the shared text here. */
  async enter(): Promise<void> {
    if (this.entering || this.gone || this.is("closed")) return;
    this.entering = true;
    this.stale = false;
    this.later(null);
    this.state = "joining";
    this.o.onChange?.();
    const sent = this.whole ? this.pending.slice() : [];
    this.sent = this.whole ? this.text.toString() : null;
    this.turn += 1;
    const { record, key, room } = this.o;
    const who = { record, key, client: this.doc.clientID };
    const answer = await this.o.post(
      this.whole
        ? { type: "room.resume", ...who, origin: this.origin, share: this.share(), try: this.turn }
        : { type: "room.join", ...who, room },
    );
    this.entering = false;
    if (this.gone || this.is("closed")) {
      // closed here meanwhile: the server took this editor in, and lets it go
      if (answer.ok) void this.o.post({ type: "room.leave", room: answer.json?.room ?? this.o.room });
      return;
    }
    if (!answer.ok) return this.fail(answer);
    this.pending = this.pending.filter((u) => !sent.includes(u));
    if (this.stale) void this.enter();
    else {
      if (this.is("joining")) this.later(OPENS);
      if (this.pending.length) this.schedule();
      this.o.onChange?.();
    }
  }

  /** The document as room.resume brings it: the state, the revision and the fields it is based on, and what the
   * server had of it (synced), so that a revision written meanwhile from this very room is not taken twice. */
  private share(): Record<string, unknown> {
    const synced = this.synced();
    return {
      state: b64(Y.encodeStateAsUpdate(this.doc)),
      base: this.base?.id ?? "",
      fields: this.fields,
      slot: this.slot,
      room: this.o.room,
      // without a known step in common no revision counts as one that holds this text
      ...(synced === null ? {} : { version: this.version }),
      ...(synced === null || synced === this.text.toString() ? {} : { synced }),
    };
  }

  /** The text the server is known to have; null when that is not known. */
  private synced(): string | null {
    if (this.heard) return this.heard.synced;
    if (this.opened) return this.known.getText("body").toString();
    const kept = this.o.kept;
    if (!kept) return null;
    return kept.dirty ? (kept.synced ?? null) : this.text.toString();
  }

  private fail(a: RoomAnswer) {
    this.refusal = { status: a.status, code: a.code };
    if (a.code === "private_mark" || a.code === "too_large") this.o.onRefused?.(a.code);
    else if (!lost(a)) {
      this.state = "closed";
      this.ended = endOf(a);
      this.later(null);
      this.o.onChange?.();
      return;
    }
    this.offline();
  }

  private offline() {
    this.state = "offline";
    this.stamp += 1;
    this.later(AGAIN[Math.min(this.tries, AGAIN.length - 1)] ?? PAUSE);
    this.tries += 1;
    this.o.onChange?.();
  }

  private later(ms: number | null) {
    if (this.back) clearTimeout(this.back);
    this.back = ms === null ? null : setTimeout(() => void this.enter(), ms);
  }

  /** The right to write is gone, or the room is another one: out of it. The text goes on in the ordinary editor. */
  end(why: Ended) {
    if (this.gone || this.is("closed")) return;
    if (this.is("open")) void this.o.post({ type: "room.leave", room: this.o.room });
    this.state = "closed";
    this.stamp += 1;
    this.ended = why;
    this.later(null);
    this.o.onChange?.();
  }

  /** The stream of the crystal opened anew: with the old one the server took this editor out of the room. */
  broken() {
    if (this.entering) this.stale = true;
    else void this.enter();
  }

  /** The room is open, or opens again within ms. */
  async opens(ms: number): Promise<boolean> {
    for (let past = 0; past < ms && !this.is("open") && !this.is("closed"); past += 100) await pause(100);
    return this.is("open");
  }

  /** This text has every change of the room up to that version, or gets them within ms. */
  async reaches(version: number, ms: number): Promise<void> {
    for (let past = 0; past < ms && this.is("open") && this.version < version; past += 50) await pause(50);
  }

  /** A message to the room this editor is in. The room or the connection lost: the text goes back by itself. */
  private async tell(body: Record<string, unknown>): Promise<RoomAnswer> {
    const room = this.o.room;
    let a = await this.o.post({ ...body, room });
    for (let n = 0; n < 3 && a.status === 429 && body.type !== "room.aware"; n++) {
      await pause(PAUSE);
      a = await this.o.post({ ...body, room });
    }
    if (!a.ok && a.status !== 429 && lost(a) && this.is("open") && room === this.o.room) {
      this.refusal = { status: a.status, code: a.code };
      this.offline();
    }
    return a;
  }

  /** The room went on with a revision this document lacks: its new document takes the place of this one. The text
   * sent is in it already, line by line; what was typed since goes in as own typing. false: that cannot go in, and
   * everything stays as it was. */
  private move(take: () => void): boolean {
    const { doc, text, awareness, undo, known, pending } = this;
    const old = { doc, text, awareness, undo, known, pending };
    const typed = text.toString();
    const at = this.o.here?.() ?? null;
    this.doc = new Y.Doc();
    this.doc.clientID = doc.clientID; // the room knows this editor by it
    this.text = this.doc.getText("body");
    this.awareness = new Awareness(this.doc);
    this.undo = new Y.UndoManager(this.text);
    this.known = new Y.Doc();
    this.pending = [];
    this.listen();
    take();
    const kept = !this.carry(this.sent ?? typed, typed);
    const rest = kept ? old : { doc: this.doc, awareness: this.awareness, known: this.known };
    if (!kept) Object.assign(this, old);
    else if (at) this.land(typed, at);
    rest.awareness.destroy();
    rest.doc.destroy();
    rest.known.destroy();
    return kept;
  }

  // --- what was typed before ---

  /** What was typed in the ordinary editor (base → typed) goes in as this person's own typing, over what the room
   * changed since. The word of a refusal, and nothing is changed, when a shared text cannot take it. */
  carry(base: string, typed: string): "private" | "id" | "too_long" | null {
    const [from, to, now] = [lines(base), lines(typed), this.text.toString()];
    if (from === to) return null;
    if (marks(to) > marks(from)) return "private";
    if (addedIds(from, to).length) return "id";
    // each text with one more line end: a word added to the last line and a line added after it stay apart
    const own = changesOf(`${from}\n`, `${to}\n`).map(changesOf(`${from}\n`, `${now}\n`));
    const room = Text.of([...now.split("\n"), ""]);
    const next = own.apply(room).toString().replace(/\n$/, "");
    if (new TextEncoder().encode(next).length > LONG) return "too_long";
    this.doc.transact(() => {
      changesOf(now, next).iterChanges((fromA, toA, at, _to, inserted) => {
        if (toA > fromA) this.text.delete(at, toA - fromA);
        if (inserted.length) this.text.insert(at, inserted.toString());
      });
    }, CARRIED);
    return null;
  }

  /** The cursor of the ordinary editor, at the same place of the shared text: after the letter typed last. */
  land(typed: string, at: Landing) {
    const change = changesOf(lines(typed), this.text.toString());
    const place = (pos: number) => change.mapPos(Math.min(pos, change.length), -1);
    this.landing = { ...at, anchor: place(at.anchor), head: place(at.head) };
  }

  /** Taken once, by the editor that takes over. */
  landed(): Landing | null {
    const at = this.landing;
    this.landing = null;
    return at;
  }

  // --- the copy of this computer ---

  /** The whole text as it is kept on this computer; null while nothing here is of this person. */
  kept(): Kept | null {
    if (!this.whole || !this.mine) return null;
    const synced = this.synced();
    const dirty = synced !== this.text.toString();
    return {
      ref: this.o.record,
      crystal: this.o.crystal,
      room: this.o.room,
      key: this.o.key,
      origin: this.origin,
      base: this.base,
      payload: this.roomPayload(),
      state: b64(Y.encodeStateAsUpdate(this.doc)),
      synced: dirty ? synced : null,
      slot: this.slot,
      version: this.version,
      dirty,
      left: this.left,
      at: new Date().toISOString(),
    };
  }

  /** The copy another tab of this browser kept of the same text: its letters come in here, and go to the server from
   * here, so writing over that copy loses none of them. */
  adopt(other: Kept) {
    if (this.gone || !this.whole || !this.origin || other.origin !== this.origin) return;
    try {
      Y.applyUpdate(this.doc, unb64(other.state), TAB);
    } catch {
      return; // a copy that cannot be read
    }
    // out of the room this tab heard nothing of a later revision: the copy that holds its letters knows it
    const there = other.version ?? -1;
    const later =
      other.room === this.o.room && there !== this.version
        ? there > this.version
        : (other.base?.n ?? -1) > (this.baseN ?? -1);
    if (this.is("open") || !later) return;
    const synced = other.dirty ? (other.synced ?? null) : slotText(other.payload, other.slot ?? this.slot);
    this.heard = { synced };
    this.o.room = other.room;
    this.slot = other.slot ?? this.slot;
    this.base = other.base ?? null;
    this.clean = null;
    this.version = other.version ?? 0;
    this.fields = withoutSlot(other.payload, this.slot);
  }

  /** Whether that copy says nothing this text does not. */
  holds(other: Kept): boolean {
    if ((other.origin ?? null) !== this.origin) return false;
    const both = new Y.Doc();
    try {
      Y.applyUpdate(both, Y.encodeStateAsUpdate(this.doc));
      Y.applyUpdate(both, unb64(other.state));
      return both.getText("body").toString() === this.text.toString();
    } catch {
      return true; // cannot be read: nothing to keep
    } finally {
      both.destroy();
    }
  }

  private rememberVariants(data: Record<string, unknown>, before = "") {
    this.variants = Number(data.variants ?? 0) || 0;
    this.firstVariant = null;
    if (!this.variants) return;
    const body = this.known.getText("body");
    const text = body.toString();
    let at = 0;
    if (typeof data.variant_line === "number") {
      const doc = Text.of(text.split("\n"));
      const n = data.variant_line;
      if (Number.isInteger(n) && n > 0 && n <= doc.lines) at = doc.line(n).from;
    } else {
      // a19 gives only the count: the first line changed by this revision, or the start on entry
      while (at < before.length && before[at] === text[at]) at++;
      at = at ? text.lastIndexOf("\n", at - 1) + 1 : 0;
    }
    this.firstVariant = Y.createRelativePositionFromTypeIndex(body, at);
  }

  variantAt(): number {
    if (!this.firstVariant) return 0;
    const here = Y.createAbsolutePositionFromRelativePosition(this.firstVariant, this.doc);
    return here?.type === this.text ? here.index : 0;
  }

  // --- the events of the stream ---

  receive(event: string, data: Record<string, unknown>) {
    if (this.gone) return;
    const take = () => {
      if (typeof data.update !== "string") return;
      const update = unb64(data.update);
      Y.applyUpdate(this.known, update);
      Y.applyUpdate(this.doc, update, REMOTE);
    };
    if (event === "room.open") {
      // of an earlier try: what was typed since is not in it. The last one brings everything
      if (typeof data.try === "number" && data.try !== this.turn) return;
      const origin = typeof data.origin === "string" ? data.origin : null;
      const was = this.origin;
      const other = this.whole && !!was && !!origin && origin !== was;
      if (other && data.moved !== true) return; // of another text of this record
      const all = !other || (this.o.others?.(was) ?? []).every((copy) => this.holds(copy));
      if (other && !this.move(take)) {
        void this.o.post({ type: "room.leave", room: data.room });
        this.end("not_together");
        return;
      }
      if (!other) take();
      this.heard = null;
      this.origin = origin ?? was;
      const room = typeof data.room === "string" ? data.room : this.o.room;
      // the room was made again, maybe from an older copy: what stood in the one of before, with the values set here
      const had = this.opened && this.wrote && room !== this.o.room ? this.fields : null;
      this.o.room = room;
      this.fields = (data.fields as Record<string, unknown> | undefined) ?? {};
      if (typeof data.slot === "string" && data.slot) this.slot = data.slot;
      const given = this.o.from?.();
      const from = given && asRoom(given, this.fields);
      if (!this.opened) {
        // the editor's own start, never moved by a room.open after a break
        this.start = from ? withoutSlot(structuredClone(from), this.slot) : structuredClone(this.fields);
      }
      const base = typeof data.base_id === "string" ? data.base_id : null;
      if (!base || base !== this.base?.id) this.clean = null;
      if (from && base && base === this.o.fromId?.()) this.clean = this.lined(from);
      [this.goes, this.past] = [null, false];
      this.moveBase(data.base, data.base_id);
      this.version = Number(data.version ?? 0);
      this.people = (data.people as RoomPerson[] | undefined) ?? [];
      this.held = (data.held as Record<string, number | null> | undefined) ?? {};
      this.left = (data.left as LeftOut[] | undefined) ?? [];
      this.you = typeof data.you === "number" ? data.you : null;
      this.rememberVariants(data);
      this.whole = true;
      this.opened = true;
      this.stamp += 1;
      this.echo.clear();
      this.ahead.clear();
      this.wroteAt = this.version;
      this.typedAt = this.version; // what came with the document
      // an own value sent before the break: it stands in the room, or it never went in and goes again
      const went = new Set<string>();
      for (const [key, set] of [...this.asked]) {
        if (this.settle(key)) went.add(key);
        else if (set.late) this.asked.delete(key);
        else [set.in, set.again] = [false, true];
      }
      if (went.size) this.wrote = true;
      // the server may have listed it for everyone already («Не вошло»): it is shown once
      const listed = (key: string) =>
        this.left.some((p) => p.field === key && "value" in p && same(p.value, had?.[key]));
      if (had) {
        for (const key of this.placed.keys())
          if (inRoom(key) && !went.has(key) && !listed(key) && !same(had[key], this.fields[key]))
            this.giveWay(key, had[key]);
      }
      // the hold of before went with the old connection, or stays there with nobody in the field
      this.holding = null;
      if (this.at || Object.values(this.held).includes(this.you)) void this.step(() => this.hold());
      if (!this.is("closed")) {
        this.state = "open";
        this.tries = 0;
        this.later(null);
        this.schedule(0); // what was typed during the break goes again
      }
      if (other) this.o.onMoved?.(was, all);
    } else if (typeof data.room === "string" && data.room !== this.o.room) {
      return; // of a room this text is not in, or not yet
    } else if (event === "room.change" || event === "room.revision") {
      const before =
        event === "room.revision" && data.variants && !data.variant_line
          ? this.known.getText("body").toString()
          : "";
      take();
      this.version = Number(data.version ?? this.version);
      if (event === "room.change" && (data.from === undefined || data.from === this.you))
        this.typedAt = this.version;
      if (event === "room.revision" || data.variants !== undefined) this.rememberVariants(data, before);
      if (event === "room.revision") {
        this.stamp += 1;
        const names = (data.left as string[] | undefined) ?? [];
        // an older server gives the names of this revision alone: what was left out before stays
        this.left = Array.isArray(data.places)
          ? (data.places as LeftOut[])
          : [
              ...this.left.filter((p) => !names.includes(p.field)),
              ...names.map((field) => ({ field, revision: data.revision as number })),
            ];
        if (data.fields && typeof data.fields === "object")
          this.fields = data.fields as Record<string, unknown>;
        for (const [key, value] of this.ahead) this.keep(key, value);
        this.moveBase(data.revision, data.base_id);
        [this.clean, this.past] = [null, false]; // merged in: what stands here may differ from it
      }
    } else if (event === "room.set") {
      const key = String(data.key ?? "");
      this.version = Number(data.version ?? this.version);
      this.left = this.left.filter((p) => p.field !== key);
      this.stamp += 1;
      const due = data.from === this.you ? (this.echo.get(key) ?? 0) : 0;
      if (due) {
        this.echo.set(key, due - 1);
        // the last one is back, and the room's order is known: also when it comes with another id of the same record
        if (due < 2 || same(this.ahead.get(key), data.value)) this.ahead.delete(key);
        this.wroteAt = this.version;
        if (!same(data.value, this.fields[key])) this.wrote = true;
      }
      // the own value coming back: a later one may stand here already
      if (due < 2) this.keep(key, data.value);
      if (data.from === this.you && this.settle(key, true) && !due) {
        this.wrote = true; // sent before the room opened again, and in it only now
        this.wroteAt = this.version;
      }
    } else if (event === "room.aware") {
      // the editor draws the cursors itself; a cursor that cannot be read is not drawn, and stops nothing
      try {
        if (typeof data.state === "string") applyAwarenessUpdate(this.awareness, unb64(data.state), REMOTE);
      } catch {}
      return;
    } else if (event === "room.people") {
      const was = this.free();
      this.people = (data.people as RoomPerson[] | undefined) ?? this.people;
      this.held = (data.held as Record<string, number | null> | undefined) ?? this.held;
      this.stamp += 1;
      // the field this person is in was another's, and is free now
      if (!was && this.free()) void this.step(() => this.hold());
    } else if (event === "room.saved") {
      // everything set and typed here stands in the text another wrote, unless it came after that one was frozen, or
      // is still on its way there or back
      const written = typeof data.written === "number" ? data.written : -1;
      const back = !this.asked.size && [...this.echo.values()].every((n) => !n);
      if (back && this.wroteAt <= written) this.wrote = false;
      if (this.level() && this.typedAt <= written) this.mine = false;
      // the own text by its version; another's is the one here only when nothing is on its way there or back
      const still = back && !this.ahead.size && !this.past && this.level() && written === this.version;
      const own = this.goes?.version === written ? this.goes.payload : null;
      const there = own ?? (still && data.version === written ? structuredClone(this.roomPayload()) : null);
      this.clean = typeof data.base_id === "string" ? there : null;
      this.saved = {
        revision: Number(data.revision),
        at: Date.now(),
        by: typeof data.by === "string" ? data.by : null,
      };
      this.moveBase(data.revision, data.base_id);
      this.left = [];
      this.variants = 0;
      this.firstVariant = null;
    } else return;
    this.o.onChange?.();
  }

  private moveBase(n: unknown, id: unknown) {
    if (typeof id === "string") this.base = { id, n: typeof n === "number" ? n : null };
  }

  // --- the changes of this person ---

  private schedule(delay = FLUSH) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delay);
  }

  /** Send what the server has not taken yet; kept on any failure (no letter is lost). true: all taken. */
  flush(): Promise<boolean> {
    if (this.sending) return this.sending;
    if (!this.pending.length) return Promise.resolve(true);
    if (!this.is("open")) return Promise.resolve(false);
    this.sending = this.send().finally(() => {
      this.sending = null;
    });
    return this.sending;
  }

  private async send(): Promise<boolean> {
    const batch = this.pending.slice();
    const update = Y.mergeUpdates(batch);
    if (update.length > LARGE) {
      await this.enter(); // too long for one change: with the whole document
      return !this.pending.length;
    }
    const a = await this.o.post({ type: "room.change", room: this.o.room, update: b64(update) });
    if (this.gone) return a.ok;
    if (a.ok) {
      this.pending = this.pending.filter((u) => !batch.includes(u));
      if (this.pending.length) this.schedule();
      else this.o.onChange?.(); // all taken: the text of the room is the text here
      return !this.pending.length;
    }
    if (a.code === "private_mark" || a.code === "too_large") {
      this.o.onRefused?.(a.code);
      if (this.pending.length > batch.length) this.schedule(); // typed meanwhile: it may have mended the text
    } else if (a.status === 429) this.schedule(PAUSE);
    else if (a.status === 400 && this.is("open"))
      this.offline(); // it goes with the whole document instead
    else this.fail(a);
    return false;
  }

  /** Unsent changes. */
  get dirty() {
    return this.pending.length > 0;
  }

  /** The text here is the one the server is known to have: nothing typed is on its way there, nor back. */
  private level(): boolean {
    if (this.pending.length || this.sending) return false;
    return this.known.getText("body").toString() === this.text.toString();
  }

  /** That payload with the live text as the room has it (lines). */
  private lined(payload: Fields): Fields {
    const [slot, body] = [this.slot, payload.body as Fields | null | undefined];
    const text = body?.[slot];
    if (typeof text !== "string") return structuredClone(payload);
    return structuredClone({ ...payload, body: { ...body, [slot]: lines(text) } });
  }

  /** The text stands in the record as it is here: there is nothing to write. false also when that is not known. */
  get nothing(): boolean {
    if (!this.clean || this.pending.length) return false;
    const now = this.roomPayload();
    return slotText(now, this.slot) === slotText(this.clean, this.slot) && same(now, this.clean);
  }

  /** Step 1 of saving: everything sent, then the version frozen on the server. */
  async freeze(): Promise<RoomAnswer> {
    for (let n = 0; n < 5 && this.pending.length && this.is("open"); n++) if (!(await this.flush())) break;
    if (!this.is("open")) return { ok: false, status: 0, json: null, code: "offline" };
    if (this.pending.length) return { ok: false, status: 0, json: null, code: "behind" };
    this.mark();
    return this.tell({ type: "room.freeze" });
  }

  /** The text as it is now is the one a save writes. */
  mark() {
    this.frozen = this.strokes;
    this.over.clear();
  }

  /** Step 2: the text of that version goes to be written; null: it was refused. */
  sends(text: { version: number; payload: Fields } | null) {
    if (!text && this.goes && this.clean === this.goes.payload) this.clean = null;
    this.goes = text && { ...text, payload: structuredClone(text.payload), base: this.base?.id };
  }

  /** That text is written, and this person stays in it. What was typed here since is not in it: only then
   * something of this person is unwritten still. unchanged: it was the text of the record already. */
  written(name: string | null, unchanged = false) {
    if (unchanged && this.goes && this.goes.base === this.base?.id) this.clean = this.goes.payload;
    if (this.strokes === this.frozen) this.mine = false;
    this.wrote = false;
    // written past the room, and its event may still be on its way: the next change is counted from there
    for (const [key, { was, value }] of this.over) {
      if (same(this.fields[key], was)) {
        this.keep(key, value);
        this.past = true;
      }
      if (same(this.fields[key], value)) this.start[key] = structuredClone(value);
    }
    this.over.clear();
    this.saved = { revision: this.baseN ?? 0, at: Date.now(), by: name };
    this.o.onChange?.();
  }

  // --- the fields: one person at a time (room.at), a value for everyone (room.set) ---

  private step<T>(run: () => Promise<T>): Promise<T> {
    const next = this.steps.then(run);
    this.steps = next.catch(() => undefined);
    return next;
  }

  private keep(key: string, value: unknown) {
    if (value == null) delete this.fields[key];
    else this.fields[key] = value;
  }

  /** The other person who is in that field now. One who left holds nothing, whatever the last list said. */
  holder(key: string): RoomPerson | null {
    const n = this.held[key];
    if (n == null || n === this.you) return null;
    return this.people.find((p) => p.n === n) ?? null;
  }

  /** This person is in that field (null: in none): the others see it and do not change it meanwhile. */
  into(key: string | null) {
    if (this.at === key || this.gone) return;
    this.at = key;
    void this.step(() => this.hold());
  }

  /** The field this person is in, unless another holds it: asked for with the rest, that one would refuse them all. */
  private free(): string | null {
    return this.at && !this.holder(this.at) ? this.at : null;
  }

  /** Holds the field this person is in and `more`; every other one is let go. false: another holds one of them. */
  private async hold(more: string[] = []): Promise<boolean> {
    if (this.gone || !this.is("open")) return false;
    const at = this.free();
    const keys = [...new Set([...(at ? [at] : []), ...more])];
    const wanted = keys.join(" ");
    if (wanted === this.holding) return true;
    const a = await this.tell({ type: "room.at", hold: keys });
    this.holding = a.ok ? wanted : null;
    // refused as a whole: a hold of before would stay with nobody in its field
    if (a.code === "held" && (await this.tell({ type: "room.at", hold: [] })).ok) this.holding = "";
    return a.ok;
  }

  /** One value for everyone in the room; the field is held already. moved: another's value stands there that has not
   * come to this screen yet (the answer to the hold is faster than the event). late: what the caller does after
   * "set", run by itself when the answer was lost and the room shows later that the value went in. */
  private async set(key: string, value: unknown, late: () => void): Promise<"set" | "moved" | "no"> {
    this.echo.set(key, (this.echo.get(key) ?? 0) + 1);
    const asked: Asked = { value: structuredClone(value), in: false, again: false, sure: false, late: null };
    this.asked.set(key, asked);
    const a = await this.tell({ type: "room.set", key, value, seen: this.version });
    if (!asked.in && (a.ok ? asked.again : a.status === 0 || a.status >= 500)) {
      // its event may still come; after a good answer it does, unless another's value took its place before
      asked.late = late;
      asked.sure = a.ok;
      return a.ok ? "moved" : "no";
    }
    this.asked.delete(key);
    if (!a.ok && !asked.in) {
      this.echo.set(key, Math.max(0, (this.echo.get(key) ?? 0) - 1));
      if (a.code === "private_mark" || a.code === "too_large") this.o.onRefused?.(a.code);
      return a.code === "field_moved" ? "moved" : "no";
    }
    if (!same(value, this.fields[key])) this.wrote = true;
    // no echo due: its event was here before the answer, and what stands in the field came with it or later
    if (this.echo.get(key)) {
      this.keep(key, value);
      this.ahead.set(key, value);
    }
    this.left = this.left.filter((p) => p.field !== key);
    this.stamp += 1;
    return "set";
  }

  /** An own set without an answer stands in the room: it went in. event: an own one of that field came. A reference
   * may come back with another id of the same record; without an answer such a value is not known again, and stays a
   * change of this person. */
  private settle(key: string, event = false): boolean {
    const asked = this.asked.get(key);
    if (!asked || !((event && asked.sure) || same(asked.value, this.fields[key]))) return false;
    asked.in = true;
    if (asked.late) {
      this.asked.delete(key);
      asked.late();
    }
    return true;
  }

  /** The own value went in: a later change of the same field here is counted from it, not from the opening one. */
  private place(key: string, own: unknown) {
    this.start[key] = structuredClone(own);
    this.sets += 1;
    this.placed.set(key, { value: this.start[key], n: this.sets });
  }

  /** «Не вошло» of that field is decided: the form takes what stands in the room. */
  private decided(key: string) {
    this.taken.set(key, this.aside[key] ?? null);
    delete this.aside[key];
    this.stamp += 1;
  }

  /** The fields the form stands on now, for a payload that is sent later. */
  counted(): Fields {
    const start = { ...this.start };
    this.counts.set(start, this.sets);
    return start;
  }

  /** The same with the own values that went in meanwhile: they are no change of another. */
  private since(start: Fields): Fields {
    const n = this.counts.get(start) ?? this.sets;
    const later = [...this.placed].filter(([, own]) => own.n > n).map(([key, own]) => [key, own.value]);
    return { ...start, ...Object.fromEntries(later) };
  }

  /** One field of the form into the room. The plan is made again right before each set, over what the room has then:
   * another may have set the field after the first look at it. A value both changed is left to the caller. */
  private async put(key: string, own: Fields, start: Fields): Promise<boolean> {
    this.going.add(key);
    try {
      return await this.putNow(key, own, start);
    } finally {
      this.going.delete(key);
      this.stamp += 1;
    }
  }

  private async putNow(key: string, own: Fields, start: Fields): Promise<boolean> {
    for (let tries = 0; tries < 5; tries++) {
      const plan = fieldPlan(own, this.since(start), this.fields);
      if (!(key in plan.set)) return true;
      const seen = this.version;
      const taken = () => {
        // the rest of it both changed: the caller finds that part again
        if (!plan.clash.includes(key)) this.place(key, own[key]);
      };
      const done = await this.set(key, plan.set[key], taken);
      if (done === "no") return false;
      if (done === "set") {
        taken();
        return true;
      }
      await this.reaches(seen + 1, ON_ITS_WAY);
    }
    return false;
  }

  /** The room keeps its value, and the own one waits in «Не вошло». own: the field as the form has it, when that is
   * not all of the value. */
  private giveWay(key: string, value: unknown, own = value) {
    this.aside[key] = structuredClone(value ?? null);
    this.before[key] = this.start[key];
    this.start[key] = structuredClone(this.fields[key]);
    this.gave[key] = this.start[key];
    this.taken.set(key, structuredClone(own ?? null));
    this.stamp += 1;
  }

  /** The own value that gave way, over what the others have changed since in the other places of the field: another
   * property, another value of the content, another language. */
  private mineNow(key: string, value: unknown): unknown {
    if (!same(value, this.aside[key])) return value;
    const { set, mine } = fieldPlan({ [key]: value }, { [key]: this.gave[key] }, this.fields);
    return mine[key] ?? set[key] ?? value;
  }

  /** An own value that gave way and still stands in the form: it goes in by a press alone. */
  private waits(key: string, value: unknown): boolean {
    return this.taken.has(key) && same(value ?? null, this.taken.get(key));
  }

  /** A press in «Не вошло»: that value stands for everyone, and the field leaves the list of each. The value the room
   * has («Сейчас») is set too when the others have the field in their list. false: it could not be set now, or «Сейчас»
   * is not what stood there at the press: the person looks again. */
  choose(key: string, value: unknown): Promise<boolean> {
    const seen = structuredClone(this.fields[key] ?? null);
    const stands = () => same(seen, this.fields[key] ?? null);
    return this.step(async () => {
      if (!stands()) return false;
      if (this.left.some((p) => p.field === key) || !same(value ?? null, seen)) {
        if (!canSet(key) || !(await this.hold([key]))) return false;
        const waits = structuredClone(this.aside[key] ?? null);
        const late = () => {
          if (same(this.aside[key] ?? null, waits)) this.decided(key);
        };
        const ok = stands() && (await this.set(key, this.mineNow(key, value) ?? null, late)) === "set";
        await this.hold();
        if (!ok) return false;
      }
      this.decided(key);
      this.o.onChange?.();
      return true;
    });
  }

  /** The fields changed here that go to the others by themselves; one another person is in waits. */
  unsent(own: Record<string, unknown>): string[] {
    const { set, clash } = fieldPlan(own, this.start, this.fields);
    const keys = new Set([...Object.keys(set), ...clash]);
    return [...keys].filter((key) => !this.waits(key, own[key]) && !this.holder(key));
  }

  /** Everything of this person that the room does not have: also what only an own save takes (the kind, the text in
   * another language). A value that waits in «Не вошло» is shown already. */
  missing(own: Record<string, unknown>): string[] {
    const all: Fields = { ...own };
    if (this.beside) all.body = { ...(own.body as Fields | undefined), [this.beside.slot]: this.beside.text };
    const { set, clash, plain } = fieldPlan(all, this.start, this.fields);
    const keys = new Set([...Object.keys(set), ...clash, ...plain]);
    return [...keys].filter((key) => !this.waits(key, all[key]));
  }

  /** Sends the fields this person changed into the room (held for the while). together: the save goes on together;
   * plain: a field the room never takes, or a refused set, so the save goes as a plain edit (alonePayload); moved: a
   * value changed here and by another meanwhile: the room keeps the other's, the own one waits in «Не вошло», nothing
   * is written and the person is told; lost: the room went meanwhile, the same again once it is open.
   * start: what the payload was counted from (counted), when that is not now. live: from the open form, not a save: a
   * field this person is in, or another holds, is left for later. */
  putFields(
    payload: Record<string, unknown>,
    { start = this.counted(), live = false }: { start?: Record<string, unknown>; live?: boolean } = {},
  ): Promise<"together" | "plain" | "moved" | "lost"> {
    const own = withoutSlot(payload, this.slot);
    return this.step(async () => {
      const { set } = fieldPlan(own, this.since(start), this.fields);
      const keys = Object.keys(set).filter(
        (key) => !(live && this.holder(key)) && !this.waits(key, own[key]),
      );
      let ok = true;
      if (keys.length) {
        if (!this.is("open")) return "lost";
        ok = await this.hold(keys);
        for (const key of keys) if (ok) ok = await this.put(key, own, start);
        if (!this.is("open")) return "lost";
        await this.hold();
      }
      const plan = fieldPlan(own, this.since(start), this.fields);
      const clash = plan.clash.filter((key) => !(live && key === this.at) && !this.waits(key, own[key]));
      for (const key of clash) this.giveWay(key, plan.mine[key], own[key] ?? null);
      if (clash.length) {
        this.o.onChange?.();
        return "moved";
      }
      return ok && !plan.plain.some((key) => !this.waits(key, own[key])) ? "together" : "plain";
    });
  }

  /** The payload of the room as the server freezes it: its fields with the live text in its slot. */
  roomPayload(fields: Record<string, unknown> = this.fields): Record<string, unknown> {
    const slot = this.slot;
    const out: Record<string, unknown> = { ...fields };
    const body = { ...((out.body as Record<string, unknown> | undefined) ?? {}) };
    const text = this.text.toString();
    if (text || slot in body) body[slot] = text;
    if (Object.keys(body).length) out.body = body;
    else delete out.body;
    return out;
  }

  /** A save that cannot go together (a field the room never takes, a refused set, the text moved twice): the room's
   * fields and text with only what this person changed laid over, so nothing another saved goes back. A value another
   * changed meanwhile stays, and the own one waits in «Не вошло». */
  alonePayload(payload: Record<string, unknown>, start = this.start): Record<string, unknown> {
    const own = withoutSlot(payload, this.slot);
    const plan = fieldPlan(own, this.since(start), this.fields);
    const fields = { ...this.fields };
    for (const [key, value] of Object.entries(plan.set)) if (!this.waits(key, own[key])) fields[key] = value;
    for (const key of plan.plain) {
      if (this.waits(key, own[key])) continue;
      this.over.set(key, { was: this.fields[key], value: own[key] });
      fields[key] = own[key];
    }
    for (const key of plan.clash)
      if (!this.waits(key, own[key])) this.giveWay(key, plan.mine[key], own[key] ?? null);
    for (const key of Object.keys(fields))
      if (fields[key] === undefined || fields[key] === null) delete fields[key];
    return this.roomPayload(fields);
  }

  /** Out of the room: the last letters go first. */
  leave() {
    if (this.gone) return;
    const room = this.o.room;
    const rest = this.is("open") && this.pending.length ? Y.mergeUpdates(this.pending) : null;
    if (this.is("open")) {
      const out = () => void this.o.post({ type: "room.leave", room });
      if (rest && rest.length <= LARGE)
        void this.o.post({ type: "room.change", room, update: b64(rest) }).then(out);
      else out();
    }
    this.gone = true;
    this.state = "closed";
    for (const timer of [this.timer, this.back, this.awareTimer]) if (timer) clearTimeout(timer);
    this.awareness.destroy();
    this.doc.destroy();
    this.known.destroy();
  }
}
