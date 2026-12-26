// One text for two people in the browser (spec «Сейчас», «Общий текст», «Черновик и разрывы»): two SharedText over a
// fake room that passes changes on as the server does; a break keeps every letter; Ctrl+Z undoes only own changes.
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { addedIds, endOf, fieldPlan, PRIVATE, SharedText } from "./collab";
import samples from "./liveSamples.json";
import type { RoomAnswer } from "./stream";

const ok = (json: Record<string, unknown> | null = null): RoomAnswer => ({ ok: true, status: 200, json });
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));

/** The room of the server, in short: one Y.Doc; a change is applied and passed on to the others. */
class FakeRoom {
  doc = new Y.Doc();
  editors: SharedText[] = [];
  down = new Set<SharedText>();
  refuse: string | null = null;
  version = 0;

  add(): SharedText {
    const e: SharedText = new SharedText({
      crystal: "c",
      record: "r",
      room: "room-1",
      key: "k",
      me: { name: "Анна", color: "#000", colorLight: "#0003" },
      share: () => ({ base: "b", payload: { body: { ru: "" } }, slot: "ru" }),
      post: async (body) => this.post(e, body),
    });
    this.editors.push(e);
    return e;
  }

  async post(from: SharedText, body: Record<string, unknown>): Promise<RoomAnswer> {
    if (this.down.has(from)) return { ok: false, status: 0, json: null, code: "offline" };
    if (body.type === "room.join") {
      from.receive("room.open", {
        update: b64(Y.encodeStateAsUpdate(this.doc)),
        version: this.version,
        you: 1,
      });
      return ok();
    }
    if (body.type === "room.change") {
      if (this.refuse) return { ok: false, status: 422, json: null, code: this.refuse };
      const update = Uint8Array.from(atob(String(body.update)), (c) => c.charCodeAt(0));
      Y.applyUpdate(this.doc, update);
      this.version += 1;
      for (const e of this.editors)
        if (e !== from && !this.down.has(e))
          e.receive("room.change", { update: body.update, version: this.version });
      return ok();
    }
    if (body.type === "room.freeze") return ok({ version: this.version });
    return ok();
  }
}

const type = (e: SharedText, at: number, text: string) => e.text.insert(at, text);

describe("SharedText", () => {
  it("two editors write one text, each sees the other's letters", async () => {
    const room = new FakeRoom();
    const a = room.add();
    const b = room.add();
    await a.enter("join");
    await b.enter("join");
    type(a, 0, "Привет");
    await a.flush();
    type(b, b.text.length, ", мир");
    await b.flush();
    expect(a.text.toString()).toBe("Привет, мир");
    expect(b.text.toString()).toBe("Привет, мир");
    expect(room.doc.getText("body").toString()).toBe("Привет, мир");
  });

  it("the shared samples come out the same on both sides", async () => {
    for (const s of samples.samples as unknown as {
      name: string;
      start: string;
      edits: [number, number, string][];
    }[]) {
      const room = new FakeRoom();
      room.doc.getText("body").insert(0, s.start ?? "");
      const a = room.add();
      const b = room.add();
      await a.enter("join");
      await b.enter("join");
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

  it("a break keeps every letter: what was typed offline goes after the room opens again", async () => {
    const room = new FakeRoom();
    const a = room.add();
    const b = room.add();
    await a.enter("join");
    await b.enter("join");
    room.down.add(a);
    type(a, 0, "буквы без связи");
    expect(await a.flush()).toBe(false);
    expect(a.state).toBe("offline");
    expect(a.dirty).toBe(true);
    type(b, 0, "Б: ");
    await b.flush();
    room.down.delete(a);
    await a.enter("join");
    await new Promise((r) => setTimeout(r, 10));
    await a.flush();
    expect(a.dirty).toBe(false);
    expect(b.text.toString()).toBe(a.text.toString());
    expect(a.text.toString()).toContain("буквы без связи");
    expect(a.text.toString()).toContain("Б: ");
  });

  it("a refused change stays on this screen and is reported", async () => {
    const room = new FakeRoom();
    const a = room.add();
    const seen: string[] = [];
    a.o.onRefused = (c) => seen.push(c);
    await a.enter("join");
    room.refuse = "too_large";
    type(a, 0, "длинно");
    expect(await a.flush()).toBe(false);
    expect(seen).toEqual(["too_large"]);
    expect(a.text.toString()).toBe("длинно");
    expect(a.dirty).toBe(true);
  });

  it("Ctrl+Z undoes only own changes", async () => {
    const room = new FakeRoom();
    const a = room.add();
    const b = room.add();
    await a.enter("join");
    await b.enter("join");
    type(a, 0, "моё");
    await a.flush();
    a.undo.stopCapturing();
    type(b, b.text.length, " чужое");
    await b.flush();
    a.undo.undo();
    expect(a.text.toString()).toBe(" чужое");
  });

  it("freezing sends everything first, then gives the version of the room", async () => {
    const room = new FakeRoom();
    const a = room.add();
    await a.enter("join");
    type(a, 0, "текст");
    const f = await a.freeze();
    expect(f.ok).toBe(true);
    expect(f.json?.version).toBe(room.version);
    expect(room.doc.getText("body").toString()).toBe("текст");
  });

  it("freezing offline answers offline and keeps the text", async () => {
    const room = new FakeRoom();
    const a = room.add();
    await a.enter("join");
    room.down.add(a);
    type(a, 0, "текст");
    const f = await a.freeze();
    expect(f.ok).toBe(false);
    expect(a.text.toString()).toBe("текст");
  });

  it("the editor does not take a private mark into a shared text", () => {
    const room = new FakeRoom();
    const a = room.add();
    const seen: string[] = [];
    a.o.onRefused = (c) => seen.push(c);
    const state = EditorState.create({ doc: "", extensions: a.extension() });
    const after = state.update({ changes: { from: 0, insert: "a < Private >b" } }).state;
    expect(after.doc.toString()).toBe("");
    expect(seen).toEqual(["private"]);
    expect(PRIVATE.test("</ private>")).toBe(true);
    expect(PRIVATE.test("privately")).toBe(false);
  });

  it("back with a draft: the text of the draft goes to room.resume, the document waits for the room", async () => {
    const sent: Record<string, unknown>[] = [];
    const e = new SharedText({
      crystal: "c",
      record: "r",
      room: "room-1",
      key: "k",
      me: { name: "Анна", color: "#000", colorLight: "#0003" },
      share: () => ({ base: "b", payload: { body: { ru: "черновик" } }, slot: "ru" }),
      post: async (body) => {
        sent.push(body);
        return ok();
      },
    });
    await e.enter("resume");
    const share = sent[0]?.share as { payload: { body: { ru: string } } };
    expect(sent[0]?.type).toBe("room.resume");
    expect(share.payload.body.ru).toBe("черновик");
    expect(e.text.toString()).toBe("");
  });

  it("the room gone after a break: own letters resume and the editor is built again", async () => {
    const sent: Record<string, unknown>[] = [];
    let rebuilt = 0;
    const e = new SharedText({
      crystal: "c",
      record: "r",
      room: "room-1",
      key: "k",
      me: { name: "Анна", color: "#000", colorLight: "#0003" },
      share: () => ({ base: "b", payload: { body: { ru: "старое" } }, slot: "ru" }),
      post: async (body) => {
        sent.push(body);
        return body.type === "room.join" ? { ok: false, status: 404, json: null, code: "no_room" } : ok();
      },
      onRebuild: () => {
        rebuilt += 1;
      },
    });
    e.receive("room.open", { room: "room-1", update: b64(Y.encodeStateAsUpdate(new Y.Doc())), version: 0 });
    e.text.insert(0, "набрано"); // the room was open before the break: these are its letters
    await e.enter("join");
    const share = sent[1]?.share as { payload: { body: { ru: string } } };
    expect(sent.map((b) => b.type)).toEqual(["room.join", "room.resume"]);
    expect(share.payload.body.ru).toBe("набрано");
    expect(rebuilt).toBe(1);
  });

  it("the end of access names why, and the text stays", () => {
    expect(endOf({ status: 403, code: "forbidden" })).toBe("read_only");
    expect(endOf({ status: 409, code: "base_unknown" })).toBe("record_closed");
    expect(endOf({ status: 401, code: "unauthorized" })).toBe("closed");
    expect(endOf({ status: 403, code: "bad_key" })).toBe("closed");
  });
});

describe("ids in a shared text", () => {
  const SERVER = "atm:11111111-1111-7111-8111-111111111111";
  const MINE = "atm:22222222-2222-7222-8222-222222222222";

  it("an id typed or pasted here does not go in; the room's ids and [[links]] do, and nothing is rewritten", async () => {
    const { ySyncAnnotation } = await import("y-codemirror.next");
    const room = new FakeRoom();
    const a = room.add();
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

describe("a room made again (read-3 together-send-0)", () => {
  it("takes the new id of the room and never sends an unopened document as the text", async () => {
    const sent: Record<string, unknown>[] = [];
    let rebuiltWith: string | null = null;
    const e = new SharedText({
      crystal: "c",
      record: "r",
      room: "old-room",
      key: "k",
      me: { name: "Анна", color: "#000", colorLight: "#0003" },
      share: () => ({ base: "b", payload: { body: { ru: "текст черновика" } }, slot: "ru" }),
      post: async (body) => {
        sent.push(body);
        if (body.type === "room.join") return { ok: false, status: 404, json: null, code: "no_room" };
        return ok({ room: "new-room", left: [] });
      },
      onRebuild: (room) => {
        rebuiltWith = room;
      },
    });
    await e.enter("join"); // never opened: the server restarted before room.open came
    const share = sent[1]?.share as { payload: { body: { ru: string } } };
    expect(share.payload.body.ru).toBe("текст черновика");
    expect(e.o.room).toBe("new-room");
    expect(rebuiltWith).toBe("new-room");
  });

  it("room.open of a room made again gives its id", () => {
    const room = new FakeRoom();
    const a = room.add();
    a.receive("room.open", { room: "room-2", update: b64(Y.encodeStateAsUpdate(new Y.Doc())), version: 0 });
    expect(a.o.room).toBe("room-2");
  });
});

describe("a refused entry (read-3 together-send-3)", () => {
  it("keeps the draft and brings it again: no empty text goes into the draft, the retry resumes", async () => {
    const sent: Record<string, unknown>[] = [];
    let up = false;
    const e = new SharedText({
      crystal: "c",
      record: "r",
      room: "room-1",
      key: "k",
      me: { name: "Анна", color: "#000", colorLight: "#0003" },
      share: () => ({ base: "b", payload: { body: { ru: "только в черновике" } }, slot: "ru" }),
      post: async (body) => {
        sent.push(body);
        return up
          ? ok({ room: "room-1", left: [] })
          : { ok: false, status: 503, json: null, code: "live_off" };
      },
    });
    await e.enter("resume");
    expect(e.state).toBe("offline");
    expect(e.keepable()).toBe(false); // the draft is not overwritten with the empty document
    expect(e.retryMode()).toBe("resume");
    up = true;
    await e.enter(e.retryMode());
    const share = sent[1]?.share as { payload: { body: { ru: string } } };
    expect(sent[1]?.type).toBe("room.resume");
    expect(share.payload.body.ru).toBe("только в черновике");
    e.receive("room.open", { room: "room-1", update: b64(Y.encodeStateAsUpdate(new Y.Doc())), version: 0 });
    expect(e.keepable()).toBe(true);
    expect(e.retryMode()).toBe("join");
  });
});

describe("fields of a shared text (read-3 together-send-2)", () => {
  const start = { kind: "note", ref: "x", label: { ru: "Старое" }, tags: ["a"] };

  it("sends what this person changed; an edit without ref changes nothing; both changed: a plain edit", () => {
    expect(fieldPlan({ kind: "note", label: { ru: "Новое" }, tags: ["a"] }, start, start)).toEqual({
      set: { label: { ru: "Новое" } },
      clash: [],
      plain: [],
    });
    const room = { ...start, label: { ru: "Аннино" } };
    expect(fieldPlan({ kind: "note", label: { ru: "Старое" }, tags: ["a"] }, start, room)).toEqual({
      set: {},
      clash: [],
      plain: [],
    }); // unchanged here: the room's title stays
    expect(fieldPlan({ kind: "note", label: { ru: "Борино" }, tags: ["a"] }, start, room).clash).toEqual([
      "label",
    ]);
    expect(fieldPlan({ ...start, kind: "task" }, start, start).plain).toEqual(["kind"]);
  });

  it("compares by value: a source in another key order is no change; lists changed on both sides keep both (read-6 live-moved-0)", () => {
    const was = { ...start, sources: [{ quote: "q", object: "obj:1", role: "cites" }] };
    const typed = { ...was, sources: [{ role: "cites", selectors: [], object: "obj:1", quote: "q" }] };
    expect(fieldPlan(typed, was, was)).toEqual({ set: {}, clash: [], plain: [] });
    const room = { ...was, tags: ["a", "b"] };
    expect(fieldPlan({ ...typed, tags: ["a", "new"] }, was, room)).toEqual({
      set: { tags: ["a", "b", "new"] },
      clash: [],
      plain: [],
    });
  });

  it("holds and sets the changed fields, then freezes the room's own payload", async () => {
    const sent: Record<string, unknown>[] = [];
    const e = new SharedText({
      crystal: "c",
      record: "r",
      room: "R",
      key: "k",
      me: { name: "Анна", color: "#000", colorLight: "#0003" },
      share: () => ({ base: "b", payload: {}, slot: "ru" }),
      post: async (body) => {
        sent.push(body);
        return ok({});
      },
    });
    e.receive("room.open", {
      room: "R",
      update: b64(Y.encodeStateAsUpdate(new Y.Doc())),
      version: 1,
      base: 5,
      fields: { kind: "note", label: { ru: "Старое" }, about: ["atm:1"] },
    });
    e.receive("room.set", { room: "R", key: "about", value: ["atm:2"], version: 2 });
    e.text.insert(0, "текст");
    const payload = { kind: "note", label: { ru: "Новое" }, about: ["atm:1"], body: { ru: "текст" } };
    expect(await e.putFields(payload)).toBe("together");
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
});

it("a room made again after another's save starts from that save, with the room's text (read-8 live-witness-1)", async () => {
  const sent: Record<string, unknown>[] = [];
  const e = new SharedText({
    crystal: "c",
    record: "r",
    room: "R",
    key: "k",
    me: { name: "Борис", color: "#000", colorLight: "#0003" },
    // the editor opened revision 5
    share: () => ({
      base: "rev5",
      payload: { kind: "note", label: "Старое", body: { ru: "C old" } },
      slot: "ru",
    }),
    post: async (body) => {
      sent.push(body);
      if (body.type === "room.join") return { ok: false, status: 404, json: null, code: "no_room" };
      return ok({ room: "R2" });
    },
  });
  e.receive("room.open", {
    room: "R",
    update: b64(Y.encodeStateAsUpdate(new Y.Doc())),
    version: 1,
    base: 5,
    base_id: "rev5",
    slot: "ru",
    fields: { kind: "note", label: "Старое" },
  });
  e.receive("room.set", { key: "label", value: "Аннино", version: 2 });
  e.receive("room.saved", { revision: 6, base_id: "rev6", version: 2 });
  e.text.insert(0, "C changed and more");
  await e.enter("join"); // the server restarted: no room
  const resume = sent.find((b) => b.type === "room.resume") as { share: Record<string, unknown> };
  expect(resume.share).toMatchObject({
    base: "rev6",
    payload: { kind: "note", label: "Аннино", body: { ru: "C changed and more" } },
  });
  expect(e.baseN).toBe(6);
});

it("a room made again keeps the room's slot, not the one of this screen (read-9 live-screens-1)", async () => {
  const sent: Record<string, unknown>[] = [];
  const e = new SharedText({
    crystal: "c",
    record: "r",
    room: "R",
    key: "k",
    me: { name: "Boris", color: "#000", colorLight: "#0003" },
    // an English screen: its own slot is en
    share: () => ({ base: "rev5", payload: { body: { ru: "старый", en: "old" } }, slot: "en" }),
    post: async (body) => {
      sent.push(body);
      if (body.type === "room.join") return { ok: false, status: 404, json: null, code: "no_room" };
      return ok({ room: "R2" });
    },
  });
  e.receive("room.open", {
    room: "R",
    update: b64(Y.encodeStateAsUpdate(new Y.Doc())),
    version: 1,
    base: 5,
    base_id: "rev5",
    slot: "ru",
    fields: { body: { en: "old" } },
  });
  e.text.insert(0, "общий текст");
  await e.enter("join"); // the server restarted: no room
  const resume = sent.find((b) => b.type === "room.resume") as { share: Record<string, unknown> };
  expect(resume.share).toMatchObject({ slot: "ru", payload: { body: { ru: "общий текст", en: "old" } } });
});
