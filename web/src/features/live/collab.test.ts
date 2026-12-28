// One text for two people in the browser (spec «Сейчас», «Общий текст», «Черновик и разрывы»): SharedTexts over a
// fake room that takes documents and passes changes on as the server does. Every letter goes in once, an erased one
// never comes back, after a break, a restart of the server or a closed tab; Ctrl+Z undoes only own changes.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { blockPreview, sharedSource } from "../write/blockPreview";
import { livePreview } from "../write/livePreview";
import { addedIds, endOf, type SharedOptions, SharedText } from "./collab";
import type { Kept } from "./kept";
import samples from "./liveSamples.json";
import type { RoomAnswer } from "./stream";

type Body = Record<string, unknown>;
const ok = (json: Body | null = null): RoomAnswer => ({ ok: true, status: 200, json });
const no = (status: number, code: string): RoomAnswer => ({ ok: false, status, json: null, code });
const b64 = (u: Uint8Array) => btoa(Array.from(u, (x) => String.fromCharCode(x)).join(""));
const unb64 = (s: unknown) => Uint8Array.from(atob(String(s)), (c) => c.charCodeAt(0));
/** The update of a new document that holds this text. */
const docOf = (text: string) => {
  const doc = new Y.Doc();
  if (text) doc.getText("body").insert(0, text);
  return b64(Y.encodeStateAsUpdate(doc));
};
const textOf = (state: unknown) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, unb64(state));
  return doc.getText("body").toString();
};

const made: SharedText[] = [];
afterEach(() => {
  for (const e of made.splice(0)) e.leave(); // no timer of a finished test goes on
});

function shared(over: Partial<SharedOptions> = {}): SharedText {
  const e = new SharedText({
    crystal: "c",
    record: "r",
    room: "room-1",
    key: "k",
    me: { name: "Анна", color: "#000", colorLight: "#0003" },
    slot: "ru",
    post: async () => ok(),
    ...over,
  });
  made.push(e);
  return e;
}

/** The room of the server, in short: one document; a change goes to everyone in the room, its sender too. */
class FakeRoom {
  doc = new Y.Doc();
  id = "room-1";
  origin = "origin-1";
  inside = new Set<SharedText>();
  down = new Set<SharedText>();
  refuse: string | null = null;
  version = 0;
  sent: Body[] = [];
  /** The room lives on without the documents of before: the text of one that comes → the text of its new document. */
  merge: ((came: string) => string) | null = null;

  constructor(start = "") {
    if (start) this.doc.getText("body").insert(0, start);
  }

  get text() {
    return this.doc.getText("body").toString();
  }

  add(over: Partial<SharedOptions> = {}): SharedText {
    const e: SharedText = shared({ post: (body) => this.post(e, body), ...over });
    return e;
  }

  /** The server starts again: the room lived in its memory only, the first who comes back makes it again. */
  restart() {
    this.doc = new Y.Doc();
    this.id = "room-2";
    this.version = 0;
    this.inside.clear();
  }

  private pass(update: unknown) {
    this.version += 1;
    for (const e of this.inside)
      if (!this.down.has(e)) e.receive("room.change", { room: this.id, update, version: this.version });
  }

  async post(from: SharedText, body: Body): Promise<RoomAnswer> {
    if (this.down.has(from)) return no(0, "offline");
    this.sent.push(body);
    if (body.type === "room.join" || body.type === "room.resume") {
      if (this.refuse) return no(422, this.refuse);
      const moved = body.type === "room.resume" && body.origin !== this.origin;
      if (moved && !this.merge) return no(409, "other_text");
      if (body.type === "room.resume") {
        const { state } = body.share as { state: string };
        if (this.merge) this.doc.getText("body").insert(0, this.merge(textOf(state)));
        else Y.applyUpdate(this.doc, unb64(state));
        this.merge = null;
        this.pass(state);
      }
      this.inside.add(from);
      from.receive("room.open", {
        room: this.id,
        origin: this.origin,
        update: b64(Y.encodeStateAsUpdate(this.doc)),
        version: this.version,
        base: 5,
        base_id: "rev5",
        slot: "ru",
        fields: {},
        you: 1,
        ...(moved ? { moved } : {}),
        ...(body.try === undefined ? {} : { try: body.try }),
      });
      return ok({ room: this.id });
    }
    if (!this.inside.has(from)) return no(409, "not_in_room");
    if (body.type === "room.change") {
      if (this.refuse) return no(422, this.refuse);
      Y.applyUpdate(this.doc, unb64(body.update));
      this.pass(body.update);
      return ok();
    }
    if (body.type === "room.freeze") return ok({ version: this.version });
    if (body.type === "room.leave") this.inside.delete(from);
    return ok();
  }
}

const type = (e: SharedText, at: number, text: string) => e.text.insert(at, text);

/** Two people in one room. */
async function two(start = "") {
  const room = new FakeRoom(start);
  const a = room.add();
  const b = room.add();
  await a.enter();
  await b.enter();
  return { room, a, b };
}

describe("SharedText", () => {
  it("two editors write one text, each sees the other's letters", async () => {
    const { room, a, b } = await two();
    type(a, 0, "Привет");
    await a.flush();
    type(b, b.text.length, ", мир");
    await b.flush();
    expect(a.text.toString()).toBe("Привет, мир");
    expect(b.text.toString()).toBe("Привет, мир");
    expect(room.text).toBe("Привет, мир");
  });

  it("the shared samples come out the same on both sides", async () => {
    for (const s of samples.samples as unknown as {
      name: string;
      start: string;
      edits: [number, number, string][];
    }[]) {
      const { a, b } = await two(s.start ?? "");
      for (const [i, [at, del, ins]] of (s.edits ?? []).entries()) {
        const e = i % 2 ? b : a;
        const len = e.text.length;
        const from = Math.min(at, len);
        if (del) e.text.delete(from, Math.min(del, len - from));
        if (ins) e.text.insert(from, ins);
        await e.flush();
      }
      expect(a.text.toString(), s.name).toBe(b.text.toString());
    }
  });

  it("the first entry brings nothing: the room gives its text", async () => {
    const { room, a } = await two("Мачта стоит.");
    expect(room.sent[0]).toEqual({
      type: "room.join",
      record: "r",
      room: "room-1",
      key: "k",
      client: a.doc.clientID,
    });
    expect(a.text.toString()).toBe("Мачта стоит.");
    expect(a.kept()).toBeNull(); // nothing of this person yet: no copy on this computer
  });

  it("a refused change stays on this screen and is reported", async () => {
    const { room, a } = await two();
    const seen: string[] = [];
    a.o.onRefused = (c) => seen.push(c);
    room.refuse = "too_large";
    type(a, 0, "длинно");
    expect(await a.flush()).toBe(false);
    expect(seen).toEqual(["too_large"]);
    expect(a.text.toString()).toBe("длинно");
    expect(a.dirty).toBe(true);
  });

  it("Ctrl+Z undoes only own changes", async () => {
    const { a, b } = await two();
    type(a, 0, "моё");
    await a.flush();
    a.undo.stopCapturing();
    type(b, b.text.length, " чужое");
    await b.flush();
    a.undo.undo();
    expect(a.text.toString()).toBe(" чужое");
  });

  it("freezing sends everything first, then gives the version of the room", async () => {
    const { room, a } = await two();
    type(a, 0, "текст");
    const f = await a.freeze();
    expect(f.ok).toBe(true);
    expect(f.json?.version).toBe(room.version);
    expect(room.text).toBe("текст");
  });

  it("freezing offline answers offline and keeps the text", async () => {
    const { room, a } = await two();
    room.down.add(a);
    type(a, 0, "текст");
    const f = await a.freeze();
    expect(f.ok).toBe(false);
    expect(a.text.toString()).toBe("текст");
  });

  it("the editor does not take a private mark into a shared text", () => {
    const a = shared();
    const seen: string[] = [];
    a.o.onRefused = (c) => seen.push(c);
    const state = EditorState.create({ doc: "", extensions: a.extension() });
    const put = (insert: string) => state.update({ changes: { from: 0, insert } }).state.doc.toString();
    expect(put("a < Private >b")).toBe("");
    expect(put("</ private>")).toBe("");
    expect(seen).toEqual(["private", "private"]);
    expect(put("privately")).toBe("privately");
  });
});

describe("back into the room (read-13 live-0, live-1)", () => {
  it("a break keeps every letter once, and an erased one does not come back", async () => {
    const { room, a, b } = await two("один два");
    room.down.add(a);
    type(a, a.text.length, " три");
    expect(await a.flush()).toBe(false);
    expect(a.state).toBe("offline");
    expect(a.dirty).toBe(true);
    b.text.delete(0, "один ".length);
    type(b, 0, "Б: ");
    await b.flush();
    room.down.delete(a);
    await a.enter();
    expect(a.state).toBe("open");
    expect(a.dirty).toBe(false);
    expect(room.text).toBe("Б: два три");
    expect(a.text.toString()).toBe(room.text);
    expect(b.text.toString()).toBe(room.text);
  });

  it("the server started again: each brings the whole document, no letter doubles", async () => {
    const { room, a, b } = await two("Мачта.");
    type(a, a.text.length, " Анна.");
    await a.flush();
    type(b, b.text.length, " Борис.");
    await b.flush();
    room.restart();
    type(a, a.text.length, " Ещё.");
    await a.enter();
    await b.enter();
    expect(a.o.room).toBe("room-2");
    expect(room.text).toBe("Мачта. Анна. Борис. Ещё.");
    expect(a.text.toString()).toBe(room.text);
    expect(b.text.toString()).toBe(room.text);
    const back = room.sent.filter((m) => m.type === "room.resume");
    expect(back).toHaveLength(2);
    expect(back[0]).toMatchObject({ key: "k", origin: "origin-1", share: { base: "rev5", slot: "ru" } });
  });

  it("a copy kept on this computer goes on, however old it is", async () => {
    const { room, a, b } = await two("Мачта.");
    type(a, a.text.length, " Раз.");
    await a.flush();
    const old = a.kept() as Kept;
    expect(old).toMatchObject({ ref: "r", room: "room-1", key: "k", origin: "origin-1", dirty: false });
    type(a, a.text.length, " Два.");
    await a.flush();
    a.leave();
    b.text.delete(0, "Мачта. ".length);
    await b.flush();
    const again = room.add({ kept: old });
    expect(again.text.toString()).toBe("Мачта. Раз.");
    await again.enter();
    expect(again.text.toString()).toBe("Раз. Два.");
    expect(room.text).toBe("Раз. Два.");
  });

  it("the copy says what is unsent, and what the server has", async () => {
    const { room, a } = await two("Мачта.");
    room.down.add(a);
    type(a, a.text.length, " Ещё.");
    const kept = a.kept() as Kept;
    expect(kept).toMatchObject({ dirty: true, synced: "Мачта.", payload: { body: { ru: "Мачта. Ещё." } } });
    expect(textOf(kept.state)).toBe("Мачта. Ещё.");
    room.down.delete(a);
    await a.enter();
    expect(a.kept()).toMatchObject({ dirty: false, synced: null });
  });

  it("a room of another text of the record is not taken in", async () => {
    const { a } = await two("Мачта.");
    a.receive("room.open", { room: "room-9", origin: "origin-9", update: docOf("Чужое."), version: 1 });
    expect(a.text.toString()).toBe("Мачта.");
    expect(a.o.room).toBe("room-1");
  });

  /** Anna and Boris wrote «один два»; the server started again, and Vera's revision is in no document of theirs. */
  const wentOn = async () => {
    const { room, a } = await two("один");
    type(a, a.text.length, " два");
    await a.flush();
    room.restart();
    room.origin = "origin-2";
    room.merge = (came) => `${came}\nот Веры`;
    return { room, a, before: [a.doc.guid, a.doc.clientID] as const };
  };
  /** Typed while the document is on its way to the server. */
  const typing = (room: FakeRoom, a: SharedText, text: string) => {
    a.o.post = async (body) => {
      if (body.type === "room.resume") type(a, a.text.length, text);
      return room.post(a, body);
    };
  };

  it("the room went on with another revision: its new document comes in, each letter once (read-16)", async () => {
    const { room, a, before } = await wentOn();
    const was: [string | null, boolean][] = [];
    a.o.onMoved = (origin, all) => was.push([origin, all]);
    a.o.here = () => ({ anchor: 4, head: 4, focused: true });
    typing(room, a, " три");
    await a.enter();
    expect(a.text.toString()).toBe("один два три\nот Веры");
    expect(a.landed()).toEqual({ anchor: 4, head: 4, focused: true });
    expect(await a.flush()).toBe(true);
    expect(room.text).toBe("один два три\nот Веры");
    expect(was).toEqual([["origin-1", true]]);
    expect(a.doc.guid).not.toBe(before[0]);
    expect(a.doc.clientID).toBe(before[1]); // the room knows the editor by it
    expect(a.kept()).toMatchObject({ origin: "origin-2", room: "room-2", dirty: false });
    // and it goes on as any other text of the room
    type(a, 0, "0 ");
    await a.flush();
    expect(room.text).toBe("0 один два три\nот Веры");
  });

  it("a copy of another tab with letters of its own is told of when the text moves (read-17 live-browser-0)", async () => {
    const copy = (state: string) => ({ origin: "origin-1", payload: {}, state }) as unknown as Kept;
    for (const [there, all] of [
      [(a: SharedText) => copy(b64(Y.encodeStateAsUpdate(a.doc))), true],
      [() => copy(docOf("из другой вкладки")), false],
    ] as [(a: SharedText) => Kept, boolean][]) {
      const { a } = await wentOn();
      const kept = there(a);
      const told: boolean[] = [];
      a.o.others = (origin) => (origin === "origin-1" ? [kept] : []);
      a.o.onMoved = (_was, whole) => told.push(whole);
      await a.enter();
      expect(told).toEqual([all]);
    }
  });

  it("the room.open of an earlier try is passed over: what was typed since stays (read-17 live-browser-1)", async () => {
    const { room, a } = await wentOn();
    let late: Body = {};
    const receive = a.receive.bind(a);
    // the first answer is on its way when the stream is made again
    a.receive = (event, data) => {
      if (event === "room.open") late = data as Body;
    };
    await a.enter();
    a.receive = receive;
    a.broken();
    type(a, a.text.length, " три");
    a.o.post = async (body) => {
      if (body.type === "room.resume") a.receive("room.open", late);
      return ok({ room: "room-2" });
    };
    await a.enter();
    expect(late.try).toBeDefined();
    expect(a.text.toString()).toBe("один два три");
    expect(a.kept()).toMatchObject({ origin: "origin-1", dirty: true });
    expect(room.text).toContain("от Веры");
  });

  it("a change of a room this text is not in is passed over", async () => {
    const { a } = await two("Мачта.");
    a.receive("room.change", { room: "room-9", update: docOf("Чужое."), version: 9 });
    expect(a.text.toString()).toBe("Мачта.");
  });

  it("what was typed meanwhile cannot go into the new document: all of it stays on the screen", async () => {
    const { room, a, before } = await wentOn();
    typing(room, a, " <private>тайна</private>");
    await a.enter();
    expect(a.ended).toBe("not_together");
    expect(a.doc.guid).toBe(before[0]);
    expect(a.text.toString()).toBe("один два <private>тайна</private>");
    expect(room.inside.has(a)).toBe(false);
    expect(room.text).toBe("один два\nот Веры");
  });

  it("a room that never opened is asked for again, with nothing to bring", async () => {
    const sent: Body[] = [];
    let up = false;
    const a = shared({
      post: async (body) => {
        sent.push(body);
        return up ? ok({ room: "room-1" }) : no(503, "live_off");
      },
    });
    await a.enter();
    expect(a.state).toBe("offline");
    expect(a.opened).toBe(false);
    expect(a.kept()).toBeNull();
    up = true;
    await a.enter();
    expect(sent.map((m) => m.type)).toEqual(["room.join", "room.join"]);
    expect(sent.some((m) => "share" in m)).toBe(false);
  });

  it("a new stream while it enters: it enters once more", async () => {
    const waiting: ((a: RoomAnswer) => void)[] = [];
    const a = shared({ post: () => new Promise((done) => waiting.push(done)) });
    void a.enter();
    a.broken();
    expect(waiting).toHaveLength(1);
    waiting[0]?.(ok());
    await new Promise((r) => setTimeout(r, 0));
    expect(waiting).toHaveLength(2);
  });

  it("a change too long for one message goes with the whole document", async () => {
    const { room, a } = await two();
    room.sent = [];
    type(a, 0, "x".repeat(210 * 1024));
    expect(await a.flush()).toBe(true);
    expect(room.sent.map((m) => m.type)).toEqual(["room.resume"]);
    expect(room.text).toHaveLength(210 * 1024);
  });

  it("the end of access names why, and the text stays", async () => {
    expect(endOf({ status: 403, code: "forbidden" })).toBe("read_only");
    expect(endOf({ status: 409, code: "base_unknown" })).toBe("record_closed");
    expect(endOf({ status: 401, code: "unauthorized" })).toBe("closed");
    expect(endOf({ status: 403, code: "bad_key" })).toBe("not_together");
    expect(endOf({ status: 409, code: "other_text" })).toBe("not_together");
    expect(endOf({ status: 409, code: "open_elsewhere" })).toBe("other_tab");
    const { a } = await two("Мачта.");
    type(a, a.text.length, " Моё.");
    a.o.post = async () => no(403, "bad_key");
    await a.enter();
    expect(a.state).toBe("closed");
    expect(a.ended).toBe("not_together");
    expect(a.text.toString()).toBe("Мачта. Моё.");
  });
});

describe("what was typed before (read-13 live-3)", () => {
  it("goes in as own typing over what the others changed, and reaches the room", async () => {
    const { room, a, b } = await two("Нагрузка 6 кПа.\nВторая строка.");
    expect(a.carry("Нагрузка 5 кПа.\nВторая строка.", "Нагрузка 5 кПа.\nВторая. Моё.")).toBeNull();
    await a.flush();
    expect(room.text).toBe("Нагрузка 6 кПа.\nВторая. Моё.");
    expect(b.text.toString()).toBe(room.text);
    expect(a.mine).toBe(true);
  });

  it("a word added to the last line stays in it when another added a line after it", async () => {
    const { a } = await two("строка\nчужое");
    a.carry("строка", "строка и ещё");
    const at = "строка и ещё".length;
    a.land("строка и ещё", { anchor: at, head: at, focused: false });
    expect(a.text.toString()).toBe("строка и ещё\nчужое");
    expect(a.landed()).toEqual({ anchor: at, head: at, focused: false });
  });

  it("nothing typed: nothing goes in; a text of Windows is the same text", async () => {
    const { room, a } = await two("один\nдва");
    room.sent = [];
    expect(a.carry("один\r\nдва", "один\nдва")).toBeNull();
    await a.flush();
    expect(a.mine).toBe(false);
    expect(room.sent).toEqual([]);
  });

  it("a private mark, an id of this computer or a text too long: a word, and nothing goes in", async () => {
    const { a } = await two("текст");
    const id = "atm:22222222-2222-7222-8222-222222222222";
    expect(a.carry("текст", "текст <private>тайна</private>")).toBe("private");
    expect(a.carry("текст", `текст ${id}`)).toBe("id");
    expect(a.carry("текст", `текст ${"x".repeat(513 * 1024)}`)).toBe("too_long");
    expect(a.text.toString()).toBe("текст");
    expect(a.mine).toBe(false);
  });

  it("the cursor stays at its word, and is taken once", async () => {
    const { a } = await two("Новое. один два");
    a.carry("один два", "один два три");
    const at = "один два три".length;
    a.land("один два три", { anchor: at, head: at, focused: true });
    expect(a.text.toString()).toBe("Новое. один два три");
    expect(a.landed()).toEqual({ anchor: a.text.length, head: a.text.length, focused: true });
    expect(a.landed()).toBeNull();
  });

  it("Ctrl+Z after it takes away what is typed in the shared text, not all of it", async () => {
    const { a } = await two("один");
    a.carry("один", "один два");
    type(a, a.text.length, " три");
    a.undo.undo();
    expect(a.text.toString()).toBe("один два");
  });
});

describe("ids in a shared text", () => {
  const SERVER = "atm:11111111-1111-7111-8111-111111111111";
  const MINE = "atm:22222222-2222-7222-8222-222222222222";

  it("an id typed or pasted here does not go in; the room's ids and [[links]] do, and nothing is rewritten", async () => {
    const { ySyncAnnotation } = await import("y-codemirror.next");
    const a = shared();
    const seen: string[] = [];
    a.o.onRefused = (c) => seen.push(c);
    const state = EditorState.create({ doc: `см. ${SERVER}`, extensions: a.extension() });
    const pasted = state.update({ changes: { from: state.doc.length, insert: ` и ${MINE}` } }).state;
    expect(pasted.doc.toString()).toBe(`см. ${SERVER}`);
    expect(seen).toEqual(["id"]);
    const linked = state.update({ changes: { from: 0, insert: "[[Мачта]] " } }).state;
    expect(linked.doc.toString()).toBe(`[[Мачта]] см. ${SERVER}`);
    const moved = state.update({ changes: { from: 0, to: 4, insert: "" } }).state; // the room's id itself is kept
    expect(moved.doc.toString()).toBe(SERVER);
    const remote = state.update({
      changes: { from: state.doc.length, insert: ` ${MINE}` },
      annotations: [ySyncAnnotation.of({} as never)],
    }).state;
    expect(remote.doc.toString()).toBe(`см. ${SERVER} ${MINE}`); // a change of the room: as it came
  });

  it("addedIds counts an id once more as added", () => {
    expect(addedIds(`${SERVER}`, `${SERVER} ${SERVER}`)).toEqual([SERVER]);
    expect(addedIds(`${SERVER} x`, `x ${SERVER}`)).toEqual([]);
  });
});

describe("two tabs, a lost right, a bad cursor (read-15)", () => {
  it("the copy of another tab comes in, and its letters go to the server from here (live-road-1)", async () => {
    const { room, a, b } = await two("строка");
    room.down.add(a);
    type(a, 0, "Из первой. ");
    const kept = a.kept() as Kept;
    expect(b.holds(kept)).toBe(false);
    b.adopt({ ...kept, origin: "another text", state: docOf("чужое") });
    expect(b.text.toString()).toBe("строка");
    b.adopt(kept);
    expect(b.text.toString()).toBe("Из первой. строка");
    expect(b.holds(kept)).toBe(true);
    expect(await b.flush()).toBe(true);
    expect(room.text).toBe("Из первой. строка");
  });

  it("out of the room, the later copy of another tab brings its revision and fields too (read-16 live-browser-1)", async () => {
    const { room, a, b } = await two("строка");
    type(a, 0, "А ");
    await a.flush();
    const older = a.kept() as Kept;
    room.down.add(b);
    type(b, b.text.length, " Б");
    expect(await b.flush()).toBe(false);
    // Vera's revision 6 reaches the first tab alone
    room.doc.getText("body").insert(0, "В ");
    a.receive("room.revision", {
      update: b64(Y.encodeStateAsUpdate(room.doc)),
      version: 5,
      revision: 6,
      base_id: "rev6",
      fields: { tags: ["от Веры"] },
    });
    b.adopt(a.kept() as Kept);
    b.adopt(older); // an earlier one takes nothing back
    expect(b.kept()).toMatchObject({
      base: { id: "rev6", n: 6 },
      version: 5,
      dirty: true,
      synced: "В А строка",
      payload: { tags: ["от Веры"], body: { ru: "В А строка Б" } },
    });
  });

  it("a copy that lacks only an erasure says nothing new, one with an erasure does", async () => {
    const { a, b } = await two("строка");
    b.text.insert(0, "Ещё ");
    const older = b.kept() as Kept;
    b.text.delete(0, 4);
    expect(b.holds(older)).toBe(true);
    expect(a.holds(b.kept() as Kept)).toBe(true);
    b.text.delete(0, 1);
    expect(a.holds(b.kept() as Kept)).toBe(false);
  });

  it("the right to write is gone: out of the room for good, the text stays here (live-editor-1)", async () => {
    const { room, a, b } = await two("строка");
    a.end("read_only");
    expect(a.state).toBe("closed");
    expect(a.ended).toBe("read_only");
    expect(room.inside.has(a)).toBe(false);
    type(b, 0, "Ещё ");
    await b.flush();
    await a.enter();
    expect(room.inside.has(a)).toBe(false);
    expect(a.text.toString()).toBe("строка");
  });

  it("a shared list stays open for either cursor and a selection across blocks", async () => {
    const doc = "Начало\n\n- Роща\n- Берег\n\n**Пристань**";
    const { a, b } = await two(doc);
    const view = new EditorView({
      parent: document.body,
      doc,
      extensions: [a.extension(), markdown({ base: markdownLanguage }), livePreview, blockPreview()],
    });
    const peer = (from: number, to = from) => {
      const anchor = Y.createRelativePositionFromTypeIndex(b.text, from);
      const head = Y.createRelativePositionFromTypeIndex(b.text, to);
      b.awareness.setLocalStateField("cursor", { anchor, head });
      const state = b64(encodeAwarenessUpdate(b.awareness, [b.doc.clientID]));
      a.receive("room.aware", { room: a.o.room, state });
    };
    const list = () => view.contentDOM.querySelector(".cm-block ul");
    const start = doc.indexOf("Роща");
    try {
      expect(list()).not.toBeNull();
      peer(start);
      expect(list()).toBeNull();
      expect(view.contentDOM.querySelector(".cm-ySelectionCaret")).toHaveTextContent("Анна");
      expect(view.contentDOM).toHaveTextContent("- Берег");
      const open = sharedSource(view.state);
      peer(doc.indexOf("Берег") + 2);
      expect(sharedSource(view.state)).toBe(open);
      peer(start, doc.indexOf("Пристань") + 2);
      expect(view.contentDOM.querySelector(".cm-block")).toBeNull();
      expect(view.contentDOM.querySelector(".cm-ySelection")).not.toBeNull();
      peer(0);
      expect(list()).not.toBeNull();
      expect(view.contentDOM.querySelector(".cm-block strong")).toHaveTextContent("Пристань");
      view.dispatch({ selection: { anchor: start } });
      expect(list()).toBeNull();
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      view.destroy();
    }
  });

  it("a cursor that cannot be read stops nothing (live-server-6)", async () => {
    const { a } = await two("строка");
    expect(() => a.receive("room.aware", { state: "%%%" })).not.toThrow();
    expect(() => a.receive("room.aware", { state: btoa("\x05\x01") })).not.toThrow();
    expect(a.state).toBe("open");
  });
});

describe("the fields of a shared text (read-3 together-send-2)", () => {
  const fields = { kind: "note", label: { ru: "Старое" }, about: ["atm:1"] };
  const open = { room: "R", origin: "O", update: docOf(""), version: 1, base: 5, base_id: "rev5" };
  const own = { kind: "note", label: { ru: "Новое" }, about: ["atm:1"], body: { ru: "текст" } };

  it("holds and sets the changed fields, then freezes the room's own payload", async () => {
    const sent: Body[] = [];
    const e = shared({
      post: async (body) => {
        sent.push(body);
        return ok({});
      },
    });
    e.receive("room.open", { ...open, fields: structuredClone(fields) });
    e.receive("room.set", { room: "R", key: "about", value: ["atm:2"], version: 2 });
    e.text.insert(0, "текст");
    expect(await e.putFields(own)).toBe("together");
    expect(sent.map((b) => b.type)).toEqual(["room.at", "room.set", "room.at"]);
    expect(sent[1]).toMatchObject({ key: "label", value: { ru: "Новое" } });
    expect(e.roomPayload()).toEqual({
      kind: "note",
      label: { ru: "Новое" },
      about: ["atm:2"], // the other one's value stays
      body: { ru: "текст" },
    });
    expect(e.baseN).toBe(5);
  });

  it("the room lost on the way: the save says so and nothing goes as a plain edit", async () => {
    const e = shared({ post: async () => no(0, "offline") });
    e.receive("room.open", { ...open, fields: structuredClone(fields) });
    expect(await e.putFields(own)).toBe("lost");
    expect(e.state).toBe("offline");
  });
});

describe("a field and its one person (spec-28 live-2, live-4)", () => {
  const people = [
    { uid: "a", name: "Анна", n: 1, color: 0 },
    { uid: "b", name: "Борис", n: 2, color: 1 },
  ];
  const start = { kind: "note", label: { ru: "Старое" }, about: ["atm:1"] };
  const own = { ...start, label: { ru: "Аннино" } };
  const turn = () => new Promise((r) => setTimeout(r, 0));
  /** A text open in the room R with Борис. answer: otherwise than ok. */
  type Answer = (body: Body, e: SharedText) => RoomAnswer | Promise<RoomAnswer> | undefined;
  const withBoris = (over: Body = {}, answer?: Answer) => {
    const sent: Body[] = [];
    const e: SharedText = shared({
      post: async (body) => {
        sent.push(body);
        return answer?.(body, e) ?? ok({});
      },
    });
    const open = { room: "R", origin: "O", update: docOf(""), version: 1, base: 5, base_id: "rev5" };
    const opens = (again: Body = {}) =>
      e.receive("room.open", { ...open, fields: structuredClone(start), you: 1, people, ...over, ...again });
    opens();
    const holds = () => sent.filter((b) => b.type === "room.at").map((b) => b.hold);
    const sets = () => sent.filter((b) => b.type === "room.set").map((b) => b.value);
    return { e, opens, holds, sets };
  };
  /** Борис sets the title. */
  const boris = (e: SharedText, value: unknown = { ru: "Борино" }) =>
    e.receive("room.set", { room: "R", key: "label", value, version: 2, from: 2 });

  it("a field is held while its person is in it, and again after a break", async () => {
    const { e, opens, holds } = withBoris();
    e.into("label");
    e.into("label");
    await turn();
    expect(holds()).toEqual([["label"]]);
    opens(); // the stream was new: the hold of before went with the old one
    await turn();
    expect(holds()).toEqual([["label"], ["label"]]);
    e.into(null);
    await turn();
    expect(holds().at(-1)).toEqual([]);
    e.into(null);
    await turn();
    expect(holds()).toHaveLength(3);
  });

  it("a field another holds is not taken, and the one of before is let go", async () => {
    const { e, holds } = withBoris({}, (body) =>
      (body.hold as string[] | undefined)?.includes("about") ? no(409, "held") : undefined,
    );
    e.into("label");
    await turn();
    e.into("about");
    await turn();
    expect(holds()).toEqual([["label"], ["about"], []]);
    expect(e.state).toBe("open");
  });

  it("names the other one in a field, never this person nor one who left", () => {
    const { e } = withBoris({ held: { label: 2, about: 1 } });
    expect(e.holder("label")?.name).toBe("Борис");
    expect(e.holder("about")).toBeNull();
    expect(e.holder("tags")).toBeNull();
    e.receive("room.people", { room: "R", people: people.slice(0, 1) });
    expect(e.holder("label")).toBeNull();
  });

  it("a field another holds waits for its turn; let go, it is there to send", async () => {
    const { e, holds, sets } = withBoris({ held: { label: 2 } });
    expect(e.unsent(own)).toEqual([]);
    expect(await e.putFields(own, { live: true })).toBe("together");
    expect([holds(), sets()]).toEqual([[], []]);
    e.receive("room.people", { room: "R", people, held: {} });
    expect(e.unsent(own)).toEqual(["label"]);
    expect(await e.putFields(own, { live: true })).toBe("together");
    expect(sets()).toEqual([{ ru: "Аннино" }]);
    expect(e.wrote).toBe(true);
  });

  it("an own value that comes back takes the place of no later one", async () => {
    const { e } = withBoris();
    await e.putFields(own);
    await e.putFields({ ...own, label: { ru: "Аннино новое" } });
    e.receive("room.set", { room: "R", key: "label", value: { ru: "Аннино" }, version: 2, from: 1 });
    expect(e.fields.label).toEqual({ ru: "Аннино новое" });
    e.receive("room.set", { room: "R", key: "label", value: { ru: "Аннино новое" }, version: 3, from: 1 });
    boris(e);
    expect(e.fields.label).toEqual({ ru: "Борино" });
  });

  it("the own value and a later one of another come before the answer: the later one stays (read-26)", async () => {
    const { e } = withBoris({}, (body, e) => {
      if (body.type !== "room.set") return undefined;
      e.receive("room.set", { room: "R", key: "label", value: own.label, version: 2, from: 1 });
      e.receive("room.set", { room: "R", key: "label", value: { ru: "Борино" }, version: 3, from: 2 });
      return undefined;
    });
    expect(await e.putFields(own)).toBe("together");
    expect([e.fields.label, e.wrote]).toEqual([{ ru: "Борино" }, true]);
  });

  it("a value both changed: the other's stays, the own one goes in by a press alone", async () => {
    const { e, sets } = withBoris();
    boris(e);
    expect(await e.putFields(own)).toBe("moved");
    expect(e.aside).toEqual({ label: { ru: "Аннино" } });
    // the form still holds the own value: no later save writes it over
    expect(await e.putFields(own)).toBe("together");
    expect(e.alonePayload(own)).toMatchObject({ label: { ru: "Борино" } });
    expect(sets()).toEqual([]);
    expect(await e.choose("label", { ru: "Аннино" })).toBe(true);
    expect(sets()).toEqual([{ ru: "Аннино" }]);
    expect(e.fields.label).toEqual({ ru: "Аннино" });
    expect(e.aside).toEqual({});
  });

  it("a value another set just before the hold is not written over: its event is on its way", async () => {
    let first = true;
    const { e, sets } = withBoris({}, (body, e) => {
      if (body.type !== "room.set" || !first) return undefined;
      first = false;
      setTimeout(() => boris(e), 20);
      return no(409, "field_moved");
    });
    expect(await e.putFields(own)).toBe("moved");
    expect(e.fields.label).toEqual({ ru: "Борино" });
    expect(e.aside).toEqual({ label: { ru: "Аннино" } });
    expect(sets()).toHaveLength(1);
  });

  /** Анна sends her title and the answer is lost; then she types on. */
  const unanswered = async (fail: (e: SharedText) => void = () => {}) => {
    let down = true;
    const all = withBoris({}, (body, e) => {
      if (body.type !== "room.set" || !down) return undefined;
      down = false;
      fail(e);
      return no(0, "offline");
    });
    expect(await all.e.putFields(own, { live: true })).toBe("lost");
    const later = { ...own, label: { ru: "Аннино новое" } };
    const opens = (label: unknown) => all.opens({ version: 2, fields: { ...start, label } });
    return { ...all, later, opens };
  };

  it("a set without an answer, and the room has its value: what was typed since goes in", async () => {
    const { e, opens, sets, later } = await unanswered();
    opens(own.label);
    expect(e.wrote).toBe(true); // it is in no record yet: the page keeps it
    expect(await e.putFields(later)).toBe("together");
    expect(sets()).toEqual([own.label, later.label]);
    expect(e.aside).toEqual({});
  });

  it("a set without an answer that never came to the room goes again", async () => {
    const { e, opens, sets } = await unanswered();
    opens(start.label);
    expect(e.wrote).toBe(false);
    expect(await e.putFields(own)).toBe("together");
    expect(sets()).toEqual([own.label, own.label]);
  });

  it("a set without an answer and another's value in the room: the own one waits", async () => {
    const { e, opens, sets, later } = await unanswered();
    opens({ ru: "Борино" });
    expect(await e.putFields(later)).toBe("moved");
    expect([e.fields.label, e.aside]).toEqual([{ ru: "Борино" }, { label: later.label }]);
    expect(sets()).toHaveLength(1);
  });

  it("the event of a set comes, its answer never does: the value is the own one", async () => {
    const event = (e: SharedText) =>
      e.receive("room.set", { room: "R", key: "label", value: own.label, version: 2, from: 1 });
    const { e, opens, sets, later } = await unanswered(event);
    opens(own.label);
    expect(await e.putFields(later)).toBe("together");
    expect(sets()).toEqual([own.label, later.label]);
    // the same when it comes after the lost answer
    const after = await unanswered();
    event(after.e);
    after.opens(own.label);
    expect(await after.e.putFields(after.later)).toBe("together");
    expect(after.e.aside).toEqual({});
  });

  it("the room opens again before the answer: only a value seen in it counts as set", async () => {
    const waiting: ((a: RoomAnswer) => void)[] = [];
    let slow = true;
    const { e, opens, sets } = withBoris({}, (body) =>
      body.type === "room.set" && slow ? new Promise<RoomAnswer>((done) => waiting.push(done)) : undefined,
    );
    const put = e.putFields(own, { live: true });
    await turn();
    slow = false;
    opens(); // the title is not in it
    waiting[0]?.(no(0, "offline"));
    await put;
    expect(e.start.label).toEqual(start.label); // a change of this person still: the form keeps it
    expect(e.unsent(own)).toEqual(["label"]);
    opens();
    expect(await e.putFields(own)).toBe("together");
    expect(sets()).toEqual([own.label, own.label]);
  });

  it("a good answer after the room opened again: the event is waited for, the value stays", async () => {
    const waiting: ((a: RoomAnswer) => void)[] = [];
    const { e, opens, sets } = withBoris({}, (body) =>
      body.type === "room.set" ? new Promise<RoomAnswer>((done) => waiting.push(done)) : undefined,
    );
    const put = e.putFields({ ...start, about: ["atm:own"] }, { live: true });
    await turn();
    opens();
    waiting[0]?.(ok({}));
    await turn();
    expect(e.start.about).toEqual(start.about);
    e.receive("room.set", { room: "R", key: "about", value: ["atm:cloud"], version: 2, from: 1 });
    expect(await put).toBe("together");
    expect([e.fields.about, e.start.about, e.wrote]).toEqual([["atm:cloud"], ["atm:own"], true]);
    expect(sets()).toHaveLength(1);
  });

  it("a tag sent without an answer and taken out again does not come back", async () => {
    let down = true;
    const { e, opens, sets } = withBoris({}, (body) => {
      if (body.type !== "room.set" || !down) return undefined;
      down = false;
      return no(503, "live_off");
    });
    await e.putFields({ ...start, about: ["atm:1", "atm:2"] }, { live: true });
    opens({ fields: { ...start, about: ["atm:1", "atm:2"] } });
    expect(await e.putFields(start)).toBe("together");
    expect(sets().at(-1)).toEqual(["atm:1"]);
  });

  it("«Моё» pressed without an answer: the line goes once the room has the value", async () => {
    let down = true;
    const { e, opens } = withBoris({}, (body) => {
      if (body.type !== "room.set" || !down) return undefined;
      down = false;
      return no(0, "offline");
    });
    boris(e);
    await e.putFields(own);
    expect(await e.choose("label", own.label)).toBe(false);
    expect(e.aside).toEqual({ label: own.label });
    opens({ fields: structuredClone(own) });
    expect(e.aside).toEqual({});
  });

  it("a list another changed just before the hold gets the own items on top of theirs", async () => {
    let first = true;
    const { e, sets } = withBoris({}, (body, e) => {
      if (body.type !== "room.set" || !first) return undefined;
      first = false;
      e.receive("room.set", { room: "R", key: "about", value: ["atm:1", "atm:2"], version: 2, from: 2 });
      return no(409, "field_moved");
    });
    expect(await e.putFields({ ...start, about: ["atm:1", "atm:9"] })).toBe("together");
    expect(sets().at(-1)).toEqual(["atm:1", "atm:2", "atm:9"]);
  });

  it("a save made while an own value was on its way takes it for no change of another", async () => {
    const { e, sets } = withBoris();
    const first = e.putFields(own, { live: true });
    const later = e.putFields({ ...own, label: { ru: "Аннино новое" } }, { start: e.counted() });
    expect([await first, await later]).toEqual(["together", "together"]);
    expect(sets()).toEqual([{ ru: "Аннино" }, { ru: "Аннино новое" }]);
    expect(e.aside).toEqual({});
  });

  it("a press is for the values on the screen: another «Сейчас» meanwhile, and it sets nothing", async () => {
    const { e, sets } = withBoris();
    boris(e);
    await e.putFields(own);
    const press = e.choose("label", { ru: "Аннино" });
    boris(e, { ru: "Борино новое" });
    expect(await press).toBe(false);
    expect(sets()).toEqual([]);
    expect(e.aside).toEqual({ label: { ru: "Аннино" } });
  });

  it("the kind both changed: «Сейчас» closes the line, though no press can set a kind", async () => {
    const { e, sets } = withBoris();
    const fields = { ...start, kind: "fact" };
    e.receive("room.revision", { room: "R", version: 2, revision: 6, base_id: "rev6", places: [], fields });
    expect(await e.putFields({ ...start, kind: "lesson" })).toBe("moved");
    expect(e.aside).toEqual({ kind: "lesson" });
    expect(await e.choose("kind", "lesson")).toBe(false);
    expect(await e.choose("kind", "fact")).toBe(true);
    expect([e.aside, sets()]).toEqual([{}, []]);
  });

  it("a room made again from an older copy: the own value of the one before waits (read-24)", async () => {
    const { e, opens } = withBoris();
    await e.putFields(own);
    opens({ room: "R2" });
    expect(e.fields.label).toEqual(start.label);
    expect(e.aside).toEqual({ label: { ru: "Аннино" } });
    opens({ room: "R3" });
    expect(e.aside).toEqual({ label: { ru: "Аннино" } });
  });

  it("the own value the server listed for everyone is shown once, and still asked about", async () => {
    const { e, opens } = withBoris();
    await e.putFields(own);
    const place = { field: "label", revision: null, by: null, name: null, value: own.label };
    opens({ room: "R2", fields: { ...start, label: { ru: "Верино" } }, left: [place] });
    expect([e.left, e.aside, e.wrote]).toEqual([[place], {}, true]);
  });

  it("a revision of before the own value comes after the answer: the value stays (read-24)", async () => {
    const { e } = withBoris();
    const revision = (version: number, label: unknown) =>
      e.receive("room.revision", { room: "R", version, revision: version + 4, fields: { ...start, label } });
    await e.putFields(own);
    revision(2, start.label);
    expect(e.fields.label).toEqual(own.label);
    e.receive("room.set", { room: "R", key: "label", value: own.label, version: 3, from: 1 });
    expect([e.fields.label, e.wrote]).toEqual([own.label, true]);
    revision(4, { ru: "Верино" });
    expect(e.fields.label).toEqual({ ru: "Верино" });
  });

  it("an own value that comes back with another id of the same record holds nothing up (read-25)", async () => {
    const { e } = withBoris();
    const about = (version: number, from: number, ref: string) =>
      e.receive("room.set", { room: "R", key: "about", value: [ref], version, from });
    await e.putFields({ ...start, about: ["atm:own"] });
    about(2, 1, "atm:cloud");
    about(3, 2, "atm:other");
    const fields = { ...start, about: ["atm:other"] };
    e.receive("room.revision", { room: "R", version: 4, revision: 8, fields });
    expect(e.fields.about).toEqual(["atm:other"]);
  });

  it("a kind written alone is what the next change of it is counted from (read-24)", async () => {
    const { e } = withBoris();
    const lesson = { ...start, kind: "lesson" };
    expect(await e.putFields(lesson)).toBe("plain");
    expect([e.missing(lesson), e.unsent(lesson)]).toEqual([["kind"], []]); // it goes with an own save alone
    e.mark();
    expect(e.alonePayload(lesson)).toMatchObject({ kind: "lesson" });
    e.written("Анна");
    expect(e.missing(lesson)).toEqual([]);
    expect(await e.putFields(start)).toBe("plain"); // and back again
  });

  it("the text typed before in another language is something nobody else has (read-24)", () => {
    const { e } = withBoris();
    expect(e.missing(start)).toEqual([]);
    e.beside = { slot: "en", text: "The mast" };
    expect([e.missing(start), e.unsent(start)]).toEqual([["body"], []]);
  });

  it("one property both changed: the rest goes in, and «Моё» keeps what came since (read-24)", async () => {
    const q = (property: string, value_text: string) => ({ property, value_text });
    const { e, sets } = withBoris({ fields: { ...start, qualifiers: [q("status", "новая")] } });
    const theirs = (version: number, ...value: unknown[]) =>
      e.receive("room.set", { room: "R", key: "qualifiers", value, version, from: 2 });
    theirs(2, q("status", "готово"));
    const mine = [q("status", "в работе"), q("colour", "синий")];
    expect(await e.putFields({ ...start, qualifiers: mine })).toBe("moved");
    expect(sets()).toEqual([[q("status", "готово"), q("colour", "синий")]]);
    expect(e.aside).toEqual({ qualifiers: mine });
    theirs(3, q("status", "готово"), q("colour", "синий"), q("height", "12 м"));
    expect(await e.choose("qualifiers", e.aside.qualifiers)).toBe(true);
    expect(sets().at(-1)).toEqual([...mine, q("height", "12 м")]);
  });

  it("one value of the content both changed: the rest goes in, «Моё» keeps what came since", async () => {
    const v = (property: string, amount: number) => ({ property, amount });
    const was = { values: [v("strength", 5), v("thickness", 4)] };
    const { e, sets } = withBoris({ fields: { ...start, content: was } });
    const theirs = (version: number, ...values: unknown[]) =>
      e.receive("room.set", { room: "R", key: "content", value: { values }, version, from: 2 });
    theirs(2, v("strength", 7), v("thickness", 4));
    const mine = { values: [v("strength", 6), v("thickness", 3)] };
    expect(await e.putFields({ ...start, content: mine })).toBe("moved");
    expect(sets()).toEqual([{ values: [v("strength", 7), v("thickness", 3)] }]);
    expect(e.aside).toEqual({ content: mine });
    theirs(3, v("strength", 7), v("thickness", 2));
    expect(await e.choose("content", e.aside.content)).toBe(true);
    expect(sets().at(-1)).toEqual({ values: [v("strength", 6), v("thickness", 2)] });
  });

  it("a field another is in stops no other one, and is asked for again when they leave it", async () => {
    const { e, holds, sets } = withBoris({ held: { label: 2 } });
    e.into("label");
    expect(await e.putFields({ ...start, about: ["atm:2"] })).toBe("together");
    expect(sets()).toEqual([["atm:2"]]);
    expect(holds()).toEqual([[], ["about"], []]);
    e.receive("room.people", { room: "R", people, held: {} });
    await turn();
    expect(holds().at(-1)).toEqual(["label"]);
    e.receive("room.people", { room: "R", people, held: { label: 1 } });
    await turn();
    expect(holds()).toHaveLength(4);
  });

  it("another's save holds what was set here before it was frozen, never what came later", async () => {
    const { e } = withBoris();
    const saved = (written: number) =>
      e.receive("room.saved", { room: "R", revision: 6, base_id: "rev6", version: 9, written });
    await e.putFields(own);
    saved(5);
    expect(e.wrote).toBe(true); // the step of the own value is not known yet
    e.receive("room.set", { room: "R", key: "label", value: own.label, version: 6, from: 1 });
    saved(5);
    expect(e.wrote).toBe(true);
    saved(6);
    expect(e.wrote).toBe(false);
  });

  it("another's save holds the letters typed before it was frozen, never those on their way", async () => {
    const changes: Body[] = [];
    const { e } = withBoris({}, (body) => {
      if (body.type === "room.change") changes.push(body);
      return undefined;
    });
    const saved = (written?: number) => {
      e.receive("room.saved", { room: "R", revision: 6, base_id: "rev6", version: 9, written });
      return !e.mine;
    };
    const back = (n: number, version: number) =>
      e.receive("room.change", { room: "R", update: changes[n]?.update, version, from: 1 });
    type(e, 0, "а");
    expect(saved(4)).toBe(false); // not sent yet
    await e.flush();
    expect(saved(4)).toBe(false); // taken, its step is not known
    back(0, 5);
    expect([saved(4), saved()]).toEqual([false, false]);
    expect(saved(5)).toBe(true);
    // the other editor of the same person: its change says nothing of the letters typed here
    type(e, 0, "б");
    await e.flush();
    const other = new Y.Doc();
    Y.applyUpdate(other, unb64(changes[0]?.update));
    other.getText("body").insert(0, "в");
    const update = b64(Y.encodeStateAsUpdate(other));
    e.receive("room.change", { room: "R", update, version: 6, from: 1 });
    expect(saved(6)).toBe(false);
    back(1, 7);
    expect([saved(6), saved(7)]).toEqual([false, true]);
  });

  it("«Сейчас» in place of the own value: nothing has to be sent", async () => {
    const { e, sets } = withBoris();
    boris(e);
    await e.putFields(own);
    expect(await e.choose("label", { ru: "Борино" })).toBe(true);
    expect(sets()).toEqual([]);
    expect(e.aside).toEqual({});
  });

  it("a choice while another is in the field waits: both values are still there", async () => {
    const { e, sets } = withBoris({}, (body) =>
      (body.hold as string[] | undefined)?.length ? no(409, "held") : undefined,
    );
    boris(e);
    await e.putFields(own);
    expect(await e.choose("label", { ru: "Аннино" })).toBe(false);
    expect(sets()).toEqual([]);
    expect(e.aside).toEqual({ label: { ru: "Аннино" } });
  });

  it("a save alone never lays the own value over the one of another", () => {
    const { e } = withBoris();
    boris(e);
    expect(e.alonePayload(own)).toEqual({ ...start, label: { ru: "Борино" } });
    expect(e.aside).toEqual({ label: { ru: "Аннино" } });
  });

  it("«Не вошло» of a revision from outside: its values, whose they are, and a press for everyone", async () => {
    const { e, sets } = withBoris();
    const place = { field: "label", revision: 6, by: "v", name: "Вера", value: { ru: "Верино" } };
    const edit = { room: "R", version: 2, revision: 6, base_id: "rev6", left: ["label"] };
    const by = { uid: "v", name: "Вера" };
    e.receive("room.revision", { ...edit, places: [place], by });
    expect(e.left).toEqual([place]);
    expect(e.news).toEqual({ name: "Вера" });
    // «Сейчас» is said to the others too: the field leaves the list of each
    expect(await e.choose("label", { ru: "Старое" })).toBe(true);
    expect(sets()).toEqual([{ ru: "Старое" }]);
    expect(e.left).toEqual([]);
    e.receive("room.revision", { ...edit, places: [place], by });
    boris(e);
    expect(e.left).toEqual([]);
    e.receive("room.revision", { ...edit, places: [place], by });
    e.receive("room.saved", { room: "R", revision: 7, base_id: "rev7", version: 3 });
    expect([e.left, e.news]).toEqual([[], null]);
  });

  it("an older server names the fields alone: those of before stay in the list", () => {
    const { e } = withBoris();
    e.receive("room.revision", { room: "R", version: 2, revision: 6, base_id: "rev6", left: ["label"] });
    e.receive("room.revision", { room: "R", version: 3, revision: 7, base_id: "rev7", left: ["about"] });
    expect(e.left).toEqual([
      { field: "label", revision: 6 },
      { field: "about", revision: 7 },
    ]);
  });

  it("the own save that could not go together is no news", () => {
    const { e } = withBoris();
    const by = { uid: "a", name: "Анна" };
    e.receive("room.revision", { room: "R", version: 2, revision: 6, base_id: "rev6", places: [], by });
    expect(e.news).toBeNull();
  });

  it("«Своя версия» holds everything changed here, also what gave way", async () => {
    const { e } = withBoris();
    e.text.insert(0, "текст");
    boris(e);
    await e.putFields(own);
    expect(e.ownPayload({ ...own, confidence: "low", body: { ru: "старый" } })).toEqual({
      ...own,
      confidence: "low",
      body: { ru: "текст" },
    });
  });

  it("written: only what was typed after the frozen version is unwritten", async () => {
    const { e } = withBoris();
    e.text.insert(0, "а");
    await e.freeze();
    e.written("Анна");
    expect(e.mine).toBe(false);
    e.text.insert(0, "б");
    await e.freeze();
    e.text.insert(0, "в");
    e.written("Анна");
    expect(e.mine).toBe(true);
    expect(e.saved).toMatchObject({ revision: 5, by: "Анна" });
  });
});

describe("a shared text with nothing to write («Записать» is inactive)", () => {
  const rev5 = { kind: "note", label: { ru: "Мачта" }, body: { ru: "Отвес\r\nцел", en: "Plumb" } };
  /** A text open over that revision, opened by the editor with the one of this id. */
  const opened = (over: Body = {}, id = "rev5") => {
    const changes: Body[] = [];
    const e = shared({
      from: () => rev5,
      fromId: () => id,
      post: async (body) => {
        if (body.type === "room.change") changes.push(body);
        return ok({});
      },
    });
    const update = docOf("Отвес\nцел");
    const room = { room: "R", origin: "O", update, version: 1, base: 5, base_id: "rev5", slot: "ru", you: 1 };
    const fields = { kind: "note", label: { ru: "Мачта" }, body: { en: "Plumb" } };
    const opens = () => e.receive("room.open", { ...room, fields: { ...fields }, ...over });
    opens();
    /** The event of the n-th own change of the text. */
    const back = (n: number, version: number) =>
      e.receive("room.change", { room: "R", update: changes[n]?.update, version, from: 1 });
    const set = (value: string, version: number) =>
      e.receive("room.set", { room: "R", key: "label", value: { ru: value }, version, from: 2 });
    const saved = (written: number, version = written) =>
      e.receive("room.saved", { room: "R", revision: 6, base_id: "rev6", version, written });
    return { e, opens, back, set, saved };
  };

  it("a letter or a field of anyone is something to write; taken back, it is not", async () => {
    const { e, set } = opened();
    expect(e.nothing).toBe(true); // the line ends of the record are no change
    type(e, 0, "а");
    expect(e.nothing).toBe(false);
    await e.flush();
    expect(e.nothing).toBe(false);
    e.text.delete(0, 1);
    await e.flush();
    expect(e.nothing).toBe(true);
    set("Борино", 2);
    expect(e.nothing).toBe(false);
    set("Мачта", 3);
    expect(e.nothing).toBe(true);
  });

  it("over a revision this editor does not know there may be something to write", () => {
    expect(opened({ base: 6, base_id: "rev6" }).e.nothing).toBe(false);
    expect(opened({ base_id: undefined }).e.nothing).toBe(false);
    const { e, opens } = opened();
    e.receive("room.revision", { room: "R", version: 2, revision: 6, base_id: "rev6", left: ["label"] });
    expect(e.nothing).toBe(false);
    opens();
    expect(e.nothing).toBe(true); // back on the known one
  });

  it("the own text once written is nothing to write, until the next letter", async () => {
    const { e, saved } = opened();
    type(e, 0, "а");
    await e.flush();
    e.sends({ version: 2, payload: e.roomPayload() });
    expect(e.nothing).toBe(false);
    saved(2); // before the answer
    e.written("Анна");
    expect(e.nothing).toBe(true);
    type(e, 0, "б");
    await e.flush();
    e.sends({ version: 3, payload: e.roomPayload() });
    e.sends(null); // refused
    expect(e.nothing).toBe(false);
    e.sends({ version: 3, payload: e.roomPayload() });
    e.written("Анна", true); // the record had it already
    expect(e.nothing).toBe(true);
  });

  it("another's save holds what is here only when nothing of this person is on its way", async () => {
    const { e, back, set, saved } = opened();
    set("Борино", 2);
    saved(2);
    expect(e.nothing).toBe(true);
    type(e, 0, "а");
    await e.flush();
    saved(2); // taken by the room, and its event has not come
    expect(e.nothing).toBe(false);
    back(0, 3);
    saved(2, 3);
    expect(e.nothing).toBe(false); // frozen before that letter
    saved(3);
    expect(e.nothing).toBe(true);
    await e.putFields({ ...rev5, tags: ["ветер"] });
    saved(3);
    expect(e.nothing).toBe(false); // the own tag is set, and its event has not come
    e.receive("room.set", { room: "R", key: "tags", value: ["ветер"], version: 4, from: 1 });
    saved(4);
    expect(e.nothing).toBe(true);
  });
});

it("a room made again after another's save starts from that save, with the room's fields and slot (read-8 live-witness-1, read-9 live-screens-1)", async () => {
  const sent: Body[] = [];
  const e = shared({
    slot: "en", // an English screen
    post: async (body) => {
      sent.push(body);
      return ok({ room: "R2" });
    },
  });
  e.receive("room.open", {
    room: "R",
    origin: "O",
    update: docOf("старый"),
    version: 1,
    base: 5,
    base_id: "rev5",
    slot: "ru",
    fields: { kind: "note", label: "Старое", body: { en: "old" } },
  });
  e.receive("room.set", { key: "label", value: "Аннино", version: 2 });
  e.receive("room.saved", { revision: 6, base_id: "rev6", version: 2 });
  e.text.insert(e.text.length, " и новое");
  await e.enter(); // the server started again: no room
  const share = sent.find((b) => b.type === "room.resume")?.share as Body;
  expect(share).toMatchObject({
    base: "rev6",
    slot: "ru",
    room: "R",
    version: 2,
    synced: "старый",
    fields: { kind: "note", label: "Аннино", body: { en: "old" } },
  });
  expect(textOf(share.state)).toBe("старый и новое");
  expect(e.baseN).toBe(6);
});
