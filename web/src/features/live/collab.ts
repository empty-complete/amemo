// One text for two people in the browser (spec «Сейчас», «Общий текст», «Общий редактор»): the text of the record
// is a Yjs document bound to the CodeMirror editor by y-codemirror.next; the changes go to the room through the
// channel (POST /api/v1/live, room.change), the others' come back through its stream. Loaded only when a shared text
// opens (a lazy chunk).
//
// No letter is lost: a change stays in `pending` until the server took it; after a break the whole room state comes
// with room.open and the pending changes go again (Yjs takes a change twice without harm). The room gone (404),
// the text goes to room.resume and is merged on the server, never put in place of the room's.
import { EditorState, type Extension } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from "y-codemirror.next";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import type { RoomAnswer } from "./stream";

/** The private mark, as amemo/private.py marks it: any case, spaces inside the brackets. */
export const PRIVATE = /<\s*\/?\s*private\s*>/i;

/** An id of a record or a file written as text. In a shared text only the server's ids stand (those the room
 * brought); one typed or pasted here is an id of this computer, which leads nowhere for the others. */
const ID = /\b(?:atm|ent|obj):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** Ids the new text has more often than the old one: added by this change. */
/** Fields the room never takes by room.set: a change of one is saved as a plain edit. */
const NOT_SET = new Set(["kind", "scope", "ref", "key", "provenance", "confidence"]);
/** A value as it means, not as it is spelled: keys in order, empty values (null, "", []) as absent. The editor
 * builds a source with its keys in another order and with selectors: [] (proposal.ts); the room keeps the jsonb. */
function plain(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const x = plain((v as Record<string, unknown>)[k]);
      if (x == null || x === "" || (Array.isArray(x) && !x.length)) continue;
      out[k] = x;
    }
    return out;
  }
  return v === "" || (Array.isArray(v) && !v.length) ? null : v;
}
const canon = (v: unknown) => JSON.stringify(plain(v) ?? null);
export const same = (a: unknown, b: unknown) => canon(a) === canon(b);
const list = (v: unknown): unknown[] | null => (v == null ? [] : Array.isArray(v) ? v : null);

/** A list changed here and in the room: the room's items, without those removed here, with those added here. */
function mergeList(own: unknown[], start: unknown[], room: unknown[]): unknown[] {
  const keys = (l: unknown[]) => new Set(l.map(canon));
  const was = keys(start);
  const now = keys(own);
  const removed = new Set([...was].filter((k) => !now.has(k)));
  const kept = room.filter((x) => !removed.has(canon(x)));
  const there = keys(kept);
  return [...kept, ...own.filter((x) => !was.has(canon(x)) && !there.has(canon(x)))];
}

/** The payload without the live text: what the room holds as its fields. */
export function withoutSlot(payload: Record<string, unknown>, slot: string): Record<string, unknown> {
  const out = { ...payload };
  const body = { ...((out.body as Record<string, unknown> | undefined) ?? {}) };
  delete body[slot];
  if (Object.keys(body).length) out.body = body;
  else delete out.body;
  return out;
}

/** What a save sends into the room before the freeze (together-send-2): the fields this person changed since the
 * editor opened (start), compared by value. A list changed here and in the room is merged (tags, sources: both
 * stay). clash: a single value changed here and, otherwise, in the room meanwhile; the save stops and says so.
 * plain: a field the room never takes, changed here only; such a save goes as a plain edit. */
export function fieldPlan(
  own: Record<string, unknown>,
  start: Record<string, unknown>,
  room: Record<string, unknown>,
): { set: Record<string, unknown>; clash: string[]; plain: string[] } {
  const set: Record<string, unknown> = {};
  const clash: string[] = [];
  const plainKeys: string[] = [];
  for (const key of new Set([...Object.keys(own), ...Object.keys(start)])) {
    if (same(own[key], start[key]) || same(own[key], room[key])) continue;
    if (NOT_SET.has(key) && own[key] === undefined) continue; // an edit leaves ref out: not a change
    if (same(room[key], start[key])) {
      if (NOT_SET.has(key)) plainKeys.push(key);
      else set[key] = own[key] ?? null;
      continue;
    }
    const [o, s, r] = [list(own[key]), list(start[key]), list(room[key])];
    if (!NOT_SET.has(key) && o && s && r) {
      const merged = mergeList(o, s, r);
      if (!same(merged, r)) set[key] = merged;
    } else clash.push(key);
  }
  return { set, clash, plain: plainKeys };
}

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
const FLUSH = 60; // ms: typing goes in small batches
const AWARE = 100; // ms between two cursor messages

export type SharedState = "joining" | "open" | "offline" | "closed";
export type Ended = "closed" | "read_only" | "record_closed";

/** The refusal that ended a shared text, in the words of the screen: a reader now, the record gone, or no access. */
export function endOf(a: { status: number; code?: string }): Ended {
  if (a.status === 403 && a.code === "forbidden") return "read_only";
  if (a.code === "base_unknown" || a.code === "not_found" || a.code === "gone") return "record_closed";
  return "closed";
}

export interface RoomPerson {
  uid: string;
  name: string | null;
  n: number;
  color: number;
}

export interface SharedOptions {
  crystal: string;
  record: string;
  room: string;
  key: string;
  me: { name: string; color: string; colorLight: string };
  /** The message to the server (liveStream.room). */
  post: (body: Record<string, unknown>) => Promise<RoomAnswer>;
  /** The draft to merge when the room is gone: its body and base. */
  share: () => { base: string; payload: Record<string, unknown>; slot: string };
  /** The payload the editor opened with (the revision its text began from): the fields this person changed are
   * counted from it. Absent: from the room's fields when it first opened. */
  from?: () => Record<string, unknown> | null | undefined;
  onChange?: () => void;
  /** A change refused for a private mark or the length: the text stays on this screen. */
  onRefused?: (code: string) => void;
  /** The room was made again from this text: build the editor again from the room (join). */
  onRebuild?: (room: string) => void;
  /** A room.resume was taken: the live text it brought (the room holds it now, merged). */
  onGiven?: (text: string) => void;
}

const b64 = (u: Uint8Array) => {
  let s = "";
  for (const c of u) s += String.fromCharCode(c);
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export class SharedText {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText("body");
  readonly awareness = new Awareness(this.doc);
  readonly undo = new Y.UndoManager(this.text);
  state: SharedState = "joining";
  version = 0;
  people: RoomPerson[] = [];
  held: Record<string, number | null> = {};
  left: { field: string; revision?: number | null; by?: string | null }[] = [];
  you: number | null = null;
  saved: { revision: number; at: number; by: string | null } | null = null;
  /** «Два варианта: N» after the last merge into the room (a text that came back, a revision from outside). */
  variants = 0;
  /** Why the shared text ended for this person (spec «Доступ кончился»); the text stays on this screen. */
  ended: Ended | null = null;
  private pending: Uint8Array[] = [];
  private rebuild = false;
  /** The room opened for this editor once (room.open): only then its document holds the text. */
  opened = false;
  /** The fields of the room (all but the live text) now, and those this person's editor began from (see from). */
  fields: Record<string, unknown> = {};
  start: Record<string, unknown> = {};
  /** The revision the room's text is based on, the one value every later step counts from (read-8 live-witness-1):
   * set by room.open, room.saved (own or another's) and room.revision. A room made again, the kept draft and a save
   * alone read it; until the room opens, the editor's own start is the base. id is null from an older server. */
  base: { id: string | null; n: number } | null = null;
  get baseN(): number | null {
    return this.base?.n ?? null;
  }
  /** The base and the text a room made again, or the kept draft, start from: the room's base with the room's text;
   * never an older draft with a newer base, or its old title and tags would count as changes. null: an older server
   * gives no id of the base. */
  roomShare(): { base: string; payload: Record<string, unknown> } | null {
    return this.opened && this.base?.id ? { base: this.base.id, payload: this.roomPayload() } : null;
  }
  private moveBase(n: unknown, id: unknown) {
    if (typeof n === "number") this.base = { n, id: typeof id === "string" ? id : null };
  }
  /** The body slot of the live text: the room's (room.open), whatever the language of this screen; until the room
   * opens, the one this draft gives (read-8 live-witness-0). */
  slot: string;
  private flushing = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private awareTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly o: SharedOptions) {
    this.slot = o.share().slot;
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === REMOTE) return;
      this.pending.push(update);
      this.schedule();
      o.onChange?.();
    });
    this.awareness.setLocalStateField("user", o.me);
    this.awareness.on("update", (_: unknown, origin: unknown) => {
      if (origin === REMOTE || this.awareTimer) return;
      this.awareTimer = setTimeout(() => {
        this.awareTimer = null;
        if (this.state !== "open") return;
        const state = b64(encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
        void o.post({ type: "room.aware", room: o.room, state });
      }, AWARE);
    });
  }

  /** The editor's extension: the shared text, the others' cursors, Ctrl+Z of own changes only, no private mark. */
  extension(): Extension {
    return [
      yCollab(this.text, this.awareness, { undoManager: this.undo }),
      keymap.of(yUndoManagerKeymap),
      EditorState.transactionFilter.of((tr) => {
        if (!tr.docChanged) return tr;
        if (PRIVATE.test(tr.newDoc.toString())) {
          this.o.onRefused?.("private");
          return [];
        }
        // the room's own changes bring the server's ids and go in as they are: nothing is rewritten, so no cursor
        // moves and no letter becomes the reader's; an id typed or pasted by this person does not go in
        if (
          !tr.annotation(ySyncAnnotation) &&
          addedIds(tr.startState.doc.toString(), tr.newDoc.toString()).length
        ) {
          this.o.onRefused?.("id");
          return [];
        }
        return tr;
      }),
    ];
  }

  /** Into the room. A new editor (a fresh document) resumes: its text is merged on the server, or makes the room
   * again with the same key. The same editor back after a short break joins: the room sends its whole state and the
   * unsent changes go again. The room gone meanwhile: the text resumes and the editor is built again from the room
   * (onRebuild, «Текст собран заново») — a document with letters the room never saw cannot take the room's state. */
  async enter(mode: "join" | "resume"): Promise<void> {
    this.entering = true;
    try {
      await this.enterOnce(mode);
    } finally {
      this.entering = false;
      this.o.onChange?.();
    }
  }

  /** An entry is on its way: a room.open that came meanwhile is not the end of it (the answer may still bring the
   * room's new id or the text it took). */
  entering = false;

  private async enterOnce(mode: "join" | "resume"): Promise<void> {
    this.state = "joining";
    this.o.onChange?.();
    if (mode === "join") {
      const join = await this.o.post({
        type: "room.join",
        // first entry («Продолжить», a room made again): with the record, so the own service holds the room to this
        // tab (open_elsewhere), as for room.resume; a return after a break joins as before, so a stream not yet seen
        // closed never refuses its own tab
        ...(this.opened ? {} : { record: this.o.record }),
        room: this.o.room,
        key: this.o.key,
        client: this.doc.clientID,
      });
      if (join.ok) return;
      if (join.code !== "no_room" && join.status !== 404) return this.fail(join);
      this.rebuild = true;
    }
    // a fresh editor brings the text of its draft; one whose room is gone brings its own letters
    const given = this.o.share();
    const share = {
      ...given,
      // a document the room never opened is empty: its text is the draft's, never ""
      payload: this.rebuild && this.opened ? this.payload(given) : given.payload,
      // one the room opened brings the room's text from the room's base, also after another's save
      ...(this.rebuild ? (this.roomShare() ?? {}) : {}),
      // and in the room's slot, not the one of this screen's language (read-9 live-screens-1)
      ...(this.rebuild && this.opened ? { slot: this.slot } : {}),
      client: this.doc.clientID,
    };
    const back = await this.o.post({ type: "room.resume", record: this.o.record, key: this.o.key, share });
    if (!back.ok) return this.fail(back);
    const text = (share.payload.body as Record<string, unknown> | undefined)?.[share.slot];
    this.o.onGiven?.(typeof text === "string" ? text : "");
    // a room made again has a new id: the next messages and the save go to it
    if (typeof back.json?.room === "string") this.o.room = back.json.room;
    if (this.rebuild) {
      this.pending = [];
      this.state = "closed";
      this.o.onRebuild?.(this.o.room);
    }
  }

  /** The last refusal of the server, for the words of the bar. */
  refusal: { status: number; code?: string } | null = null;

  private fail(a: RoomAnswer) {
    this.refusal = { status: a.status, code: a.code };
    this.state = a.status === 0 || a.status >= 500 ? "offline" : "closed";
    if (this.state === "closed") this.ended = endOf(a);
    this.o.onChange?.();
  }

  /** Again after a refused entry: a document the room never opened brings its draft again (resume); one that was
   * open joins and gets the whole room. */
  retryMode(): "join" | "resume" {
    return this.opened ? "join" : "resume";
  }

  /** Its text may go into the draft of this computer: only a document the room has opened holds the text; an
   * empty one waiting for the room would overwrite the draft with "". */
  keepable() {
    return this.opened && this.state !== "joining";
  }

  /** The body of the draft with the live text in the room's slot. */
  payload(share: { payload: Record<string, unknown> }) {
    const body = { ...((share.payload.body as Record<string, string> | undefined) ?? {}) };
    body[this.slot] = this.text.toString();
    return { ...share.payload, body };
  }

  /** An event of the stream for this room. */
  receive(event: string, data: Record<string, unknown>) {
    if (this.rebuild) return; // this editor is built again from the room
    if (event === "room.open") {
      if (typeof data.update === "string") Y.applyUpdate(this.doc, unb64(data.update), REMOTE);
      if (typeof data.room === "string") this.o.room = data.room;
      this.fields = (data.fields as Record<string, unknown> | undefined) ?? {};
      if (typeof data.slot === "string" && data.slot) this.slot = data.slot;
      if (!this.opened) {
        // the editor's own start, never moved by a room.open after a break
        const from = this.o.from?.();
        this.start = from ? withoutSlot(structuredClone(from), this.slot) : structuredClone(this.fields);
      }
      this.moveBase(data.base, data.base_id);
      this.opened = true;
      this.state = "open";
      this.version = Number(data.version ?? 0);
      this.people = (data.people as RoomPerson[] | undefined) ?? [];
      this.held = (data.held as Record<string, number | null> | undefined) ?? {};
      this.left = (data.left as SharedText["left"] | undefined) ?? [];
      this.you = typeof data.you === "number" ? data.you : null;
      this.variants = Number(data.variants ?? 0) || 0;
      this.schedule(0); // what was typed during the break goes again
    } else if (event === "room.change" || event === "room.revision") {
      if (typeof data.update === "string") Y.applyUpdate(this.doc, unb64(data.update), REMOTE);
      this.version = Number(data.version ?? this.version);
      if (event === "room.revision") {
        this.variants = Number(data.variants ?? 0) || 0;
        this.left = ((data.left as string[] | undefined) ?? []).map((field) => ({
          field,
          revision: data.revision as number,
        }));
        if (data.fields && typeof data.fields === "object")
          this.fields = data.fields as Record<string, unknown>;
        this.moveBase(data.revision, data.base_id);
      }
    } else if (event === "room.set") {
      const key = String(data.key ?? "");
      if (data.value == null) delete this.fields[key];
      else this.fields[key] = data.value;
      this.version = Number(data.version ?? this.version);
    } else if (event === "room.aware") {
      if (typeof data.state === "string") applyAwarenessUpdate(this.awareness, unb64(data.state), REMOTE);
    } else if (event === "room.people") {
      this.people = (data.people as RoomPerson[] | undefined) ?? this.people;
      this.held = (data.held as Record<string, number | null> | undefined) ?? this.held;
    } else if (event === "room.saved") {
      this.saved = {
        revision: Number(data.revision),
        at: Date.now(),
        by: typeof data.by === "string" ? data.by : null,
      };
      this.moveBase(Number(data.revision), data.base_id);
      this.left = [];
    } else return;
    this.o.onChange?.();
  }

  private schedule(delay = FLUSH) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, delay);
  }

  /** Send what the server has not taken yet; kept on any failure (no letter is lost). */
  async flush(): Promise<boolean> {
    if (this.flushing || !this.pending.length || this.state !== "open") return !this.pending.length;
    this.flushing = true;
    const batch = this.pending.slice();
    const update = Y.mergeUpdates(batch);
    try {
      const a = await this.o.post({ type: "room.change", room: this.o.room, update: b64(update) });
      if (a.ok) {
        this.pending.splice(0, batch.length);
        if (!this.pending.length) this.o.onChange?.(); // all taken: the text of the room is the text here
        return true;
      }
      if (a.code === "private_mark" || a.code === "too_large") this.o.onRefused?.(a.code);
      else if (a.status === 401 || a.status === 403) this.fail(a);
      else if (a.status === 0 || a.status >= 500 || a.code === "not_in_room" || a.status === 404) {
        this.state = "offline";
        this.o.onChange?.();
      }
      return false;
    } finally {
      this.flushing = false;
      if (this.pending.length > batch.length && this.state === "open") this.schedule();
    }
  }

  /** Unsent changes: the draft keeps them as «dirty». */
  get dirty() {
    return this.pending.length > 0;
  }

  /** Step 1 of saving: everything sent, then the version frozen on the server. */
  async freeze(): Promise<RoomAnswer> {
    await this.flush();
    if (this.pending.length)
      return { ok: false, status: 0, json: null, code: this.state === "open" ? "behind" : "offline" };
    return this.o.post({ type: "room.freeze", room: this.o.room });
  }

  /** Sends the fields this person changed into the room (held for the while). together: the save goes on together;
   * plain: a field the room never takes, or a refused set, so the save goes as a plain edit (alonePayload); moved: a
   * value changed here and by another meanwhile, nothing written: the person is told and saves again, now over it. */
  async putFields(payload: Record<string, unknown>): Promise<"together" | "plain" | "moved"> {
    const own = withoutSlot(payload, this.slot);
    const plan = fieldPlan(own, this.start, this.fields);
    if (plan.clash.length) {
      for (const key of plan.clash) this.start[key] = structuredClone(this.fields[key]);
      return "moved";
    }
    if (plan.plain.length) return "plain";
    const keys = Object.keys(plan.set);
    if (!keys.length) return "together";
    const room = this.o.room;
    let ok = (await this.o.post({ type: "room.at", room, hold: keys })).ok;
    for (const key of keys) {
      if (!ok) break;
      ok = (await this.o.post({ type: "room.set", room, key, value: plan.set[key] })).ok;
      if (ok) {
        if (plan.set[key] == null) delete this.fields[key];
        else this.fields[key] = plan.set[key];
        // taken: a later change of the same field here is counted from this value, not from the opening one
        this.start[key] = structuredClone(own[key]);
      }
    }
    await this.o.post({ type: "room.at", room, hold: [] });
    return ok ? "together" : "plain";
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
   * fields and text with only what this person changed laid over, so nothing another saved goes back. */
  alonePayload(payload: Record<string, unknown>): Record<string, unknown> {
    const own = withoutSlot(payload, this.slot);
    const plan = fieldPlan(own, this.start, this.fields);
    const fields = { ...this.fields, ...plan.set };
    for (const key of [...plan.plain, ...plan.clash]) fields[key] = own[key];
    for (const key of Object.keys(fields))
      if (fields[key] === undefined || fields[key] === null) delete fields[key];
    return this.roomPayload(fields);
  }

  /** The whole document, for the draft of this computer. */
  stateB64() {
    return b64(Y.encodeStateAsUpdate(this.doc));
  }

  leave() {
    if (this.state === "open") void this.o.post({ type: "room.leave", room: this.o.room });
    this.state = "closed";
    if (this.timer) clearTimeout(this.timer);
    if (this.awareTimer) clearTimeout(this.awareTimer);
    this.awareness.destroy();
    this.doc.destroy();
  }
}
