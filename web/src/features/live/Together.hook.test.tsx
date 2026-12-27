// useTogether: from «Вместе?» to the saved text. Nothing typed goes out before the room opened; then it goes in once
// as this person's typing, and the ordinary draft keeps the body it was opened with. A closed or lost text is kept
// on this computer and offered again.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { server } from "../../mocks/node";
import type { Kept } from "./kept";
import { liveStream, type RoomAnswer, type RoomListener } from "./stream";
import { type TogetherInput, useTogether } from "./Together";

type Body = Record<string, unknown>;
const ok = (json: Body | null = null): RoomAnswer => ({ ok: true, status: 200, json });
const no = (status: number, code: string): RoomAnswer => ({ ok: false, status, json: null, code });
const problem = (status: number, code: string) =>
  HttpResponse.json(
    { type: "about:blank", title: "x", status, code },
    { status, headers: { "content-type": "application/problem+json" } },
  );
const saved = () =>
  HttpResponse.json({
    changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
    complete: true,
    records: [{ ref: "atm:r", record_id: "r" }],
    queued: [],
    report: {},
  });

/** A Yjs document with this text, as the messages carry it. */
const docOf = (text: string) => {
  const doc = new Y.Doc();
  if (text) doc.getText("body").insert(0, text);
  return btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)));
};
const textOf = (state: unknown) => {
  const doc = new Y.Doc();
  const update = Uint8Array.from(atob(String(state)), (c) => c.charCodeAt(0));
  Y.applyUpdate(doc, update);
  return doc.getText("body").toString();
};

let kept: Kept[] = []; // what the own service was given to keep
let deleted: (string | null)[] = [];
beforeEach(() => {
  kept = [];
  deleted = [];
  server.use(
    http.get("*/api/v1/live/drafts/:ref", () => problem(404, "not_found")),
    http.put("*/api/v1/live/drafts/:ref", async ({ request }) => {
      kept.push((await request.json()) as Kept);
      return HttpResponse.json({ ref: "atm:r", saved: "device" });
    }),
    http.delete("*/api/v1/live/drafts/:ref", ({ request }) => {
      deleted.push(new URL(request.url).searchParams.get("origin"));
      return new HttpResponse(null, { status: 204 });
    }),
  );
});
afterEach(async () => {
  cleanup(); // the closed editor hands its copy over now, not in the middle of the next test
  await new Promise((r) => setTimeout(r, 50));
  vi.restoreAllMocks();
  window.localStorage.clear();
});

/** The hook in an open editor, with a server that answers every message (answer: otherwise than usual). */
function mount(over: Partial<TogetherInput> = {}, answer?: (body: Body) => RoomAnswer | undefined) {
  let listener: RoomListener = () => {};
  vi.spyOn(liveStream, "onRoom").mockImplementation((l) => {
    listener = l;
    return () => {};
  });
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  const sent: Body[] = [];
  vi.spyOn(liveStream, "room").mockImplementation(async (_c, body) => {
    sent.push(body);
    const other = answer?.(body);
    if (other) return other;
    if (body.type === "answer") return ok({ room: "R", key: "K" });
    if (body.type === "room.freeze") return ok({ version: 3 });
    return ok({ room: "R" });
  });
  const input: TogetherInput = {
    crystal: "c",
    record: "atm:r",
    base: { id: "rev5", n: 5 },
    slot: "ru",
    enabled: true,
    draft: () => ({ body: { ru: "текст" } }),
    ...over,
  };
  const hook = renderHook((p: TogetherInput) => useTogether(p), { initialProps: input });
  const emit = (event: string, data: Body = {}) => act(() => listener(event, { record: "r", ...data }));
  /** «Борис: вместе?» · «Вместе», up to the entry; the room is not open yet. */
  const agree = async () => {
    emit("ask", { conn: "boris", from: { name: "Борис" } });
    act(() => hook.result.current.answer(true));
    await waitFor(() => expect(sent.some((b) => b.type === "room.join")).toBe(true));
  };
  const open = (text = "", more: Body = {}) =>
    emit("room.open", {
      room: "R",
      origin: "O",
      update: docOf(text),
      version: 1,
      base: 5,
      base_id: "rev5",
      slot: "ru",
      fields: {},
      ...more,
    });
  return { ...hook, input, sent, emit, agree, open };
}

/** What the saves wrote: the proposals. */
function submits(answer: (proposal: Body) => Response = saved) {
  const bodies: Body[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      const body = (await request.json()) as { proposals: Body[] };
      bodies.push(body.proposals[0] ?? {});
      return answer(body.proposals[0] ?? {});
    }),
  );
  return bodies;
}

it("«Вместе» sends no text: the typed one goes in once the room is open, as own typing (read-13 live-3)", async () => {
  const payload = { body: { ru: "строка" } };
  const keepBody = vi.fn();
  const { result, sent, agree, open } = mount({
    base: { id: "rev5", n: 5, payload },
    draft: () => ({ body: { ru: "строка и ещё" } }),
    keepBody,
  });
  await agree();
  expect(sent.map((b) => b.type)).toEqual(["answer", "room.join"]);
  expect(sent[0]).toEqual({ type: "answer", record: "r", to: "boris", yes: true, slot: "ru" });
  expect(sent[1]).toMatchObject({ room: "R", key: "K" });
  expect(sent.some((b) => "share" in b)).toBe(false);
  expect(result.current.showing).toBe(false); // the ordinary editor stays until the room opened
  expect(result.current.shared?.state).toBe("joining");
  open("строка\nчужое");
  expect(result.current.showing).toBe(true);
  expect(result.current.shared?.text.toString()).toBe("строка и ещё\nчужое");
  // the ordinary draft holds the body of before, so these letters never go in twice
  expect(result.current.body).toBe("строка");
  expect(keepBody).toHaveBeenCalledWith("строка");
  await waitFor(() => expect(kept).toHaveLength(1));
  expect(textOf(kept[0]?.state)).toBe("строка и ещё\nчужое");
  await waitFor(() => expect(sent.some((b) => b.type === "room.change")).toBe(true));
});

it("a private mark in the typed text: a word, the ordinary editor stays, the room is left", async () => {
  const { result, sent, agree, open } = mount({
    base: { id: "rev5", n: 5, payload: { body: { ru: "строка" } } },
    draft: () => ({ body: { ru: "строка <private>тайна</private>" } }),
  });
  await agree();
  open("строка");
  await waitFor(() => expect(result.current.failed).toBe("private"));
  expect(result.current.shared).toBeNull();
  expect(result.current.showing).toBe(false);
  expect(sent.at(-1)).toMatchObject({ type: "room.leave", room: "R" });
  expect(JSON.stringify(sent)).not.toContain("тайна");
  expect(kept).toEqual([]);
});

it("a yes inside the room keeps the open text and enters nothing anew (read-3 together-send-5)", async () => {
  const { result, sent, emit, agree, open } = mount({}, (body) =>
    body.type === "answer" && body.to === "vera" ? no(409, "no_question") : undefined,
  );
  await agree();
  open();
  const first = result.current.shared;
  emit("ask", { conn: "vera", from: { name: "Вера" } });
  act(() => result.current.answer(true));
  await waitFor(() => expect(sent.filter((b) => b.type === "answer")).toHaveLength(2));
  await new Promise((r) => setTimeout(r, 20));
  expect(result.current.shared).toBe(first);
  expect(result.current.failed).toBeNull();
  expect(sent.filter((b) => b.type === "room.join")).toHaveLength(1);
});

it("a refused save answers «not saved» and never throws", async () => {
  submits(() => problem(409, "revision_stale"));
  const { result, agree, open } = mount();
  await agree();
  open();
  await act(async () => {
    await expect(result.current.save({ body: { ru: "текст" } })).resolves.toBe("moved");
  });
  expect(result.current.shared).not.toBeNull();
});

it("a text begun on an older revision neither asks nor takes «Вместе» until the merge (read-3 together-send-1)", async () => {
  const { result, rerender, input, sent, emit } = mount({ fresh: false });
  expect(result.current.ask).toBeNull();
  emit("ask", { conn: "boris", from: { name: "Борис" } });
  expect(result.current.question).toBeNull();
  act(() => result.current.answer(true));
  await new Promise((r) => setTimeout(r, 20));
  expect(sent).toEqual([]);
  rerender({ ...input, fresh: true }); // the merge is taken
  expect(result.current.ask).not.toBeNull();
});

it("a yes that comes while the text is not fresh enters only after the merge, from its base (read-6 live-moved-2)", async () => {
  const rev5 = { kind: "note", body: { ru: "строка" } };
  const rev6 = { kind: "note", body: { ru: "строка\nшестая" } };
  const start = {
    base: { id: "rev5", n: 5, payload: rev5 },
    draft: () => ({ ...rev5, body: { ru: "строка\nнабрано" } }),
  };
  const { result, rerender, input, sent, emit, open } = mount({ ...start, fresh: true });
  act(() => result.current.ask?.());
  rerender({ ...input, fresh: false }); // another saved meanwhile, the merge not taken yet
  emit("answer", { yes: true, room: "R", key: "K", from: { name: "Борис" } });
  await new Promise((r) => setTimeout(r, 20));
  expect(sent.map((b) => b.type)).toEqual(["ask"]);
  // the merge is taken: the text is of revision 6 now
  rerender({
    ...input,
    base: { id: "rev6", n: 6, payload: rev6 },
    draft: () => ({ ...rev6, body: { ru: "строка\nшестая\nнабрано" } }),
  });
  await waitFor(() => expect(sent.some((b) => b.type === "room.join")).toBe(true));
  open("строка\nшестая", { base: 6, base_id: "rev6" });
  expect(result.current.shared?.text.toString()).toBe("строка\nшестая\nнабрано");
});

it("a save whose text moved twice goes as a plain edit from the room's base (read-3 together-send-2)", async () => {
  const bodies = submits((p) => (p.together ? problem(409, "room_text") : saved()));
  const { result, agree, open } = mount();
  await agree();
  open();
  await act(async () => {
    await expect(result.current.save({ body: { ru: "текст" } })).resolves.toBe("saved");
  });
  expect(bodies.map((p) => !!p.together)).toEqual([true, true, false]);
  expect(bodies[2]).toMatchObject({ room: "R", base_revision: 5, payload: { body: { ru: "текст" } } });
});

it("a save after another's save keeps the other's title and tags and adds the own tag (read-6 live-moved-0)", async () => {
  const bodies = submits();
  // revision 5 as the editor opened it; the room keeps the source as jsonb gives it
  const rev5 = {
    kind: "note",
    label: { ru: "Старое" },
    tags: ["a"],
    sources: [{ quote: "q", object: "obj:1" }],
    body: { ru: "" },
  };
  const { result, sent, emit, agree, open } = mount({
    base: { id: "rev5", n: 5, payload: rev5 },
    draft: () => rev5,
  });
  await agree();
  const { body: _b, ...fields } = rev5;
  open("", { fields });
  // Boris changes the title and the tags and saves: revision 6
  emit("room.set", { key: "label", value: { ru: "Борино" }, version: 2 });
  emit("room.set", { key: "tags", value: ["a", "b"], version: 3 });
  emit("room.saved", { revision: 6, base_id: "rev6", version: 3 });
  act(() => result.current.shared?.text.insert(0, "текст #new"));
  // Anna's editor still holds revision 5, with the source built in the editor's key order, and her new tag
  const own = {
    ...rev5,
    tags: ["a", "new"],
    sources: [{ selectors: [], object: "obj:1", quote: "q" }],
    body: { ru: "текст #new" },
  };
  await act(async () => {
    await expect(result.current.save(own)).resolves.toBe("saved");
  });
  expect(sent.filter((b) => b.type === "room.set")).toEqual([
    expect.objectContaining({ key: "tags", value: ["a", "b", "new"] }),
  ]);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    together: { room: "R", version: 3 },
    payload: { label: { ru: "Борино" }, tags: ["a", "b", "new"], body: { ru: "текст #new" } },
  });
});

it("a title changed by both: nothing is written, the person is told and saves again over it (read-6 live-moved-0)", async () => {
  const bodies = submits();
  const rev5 = { kind: "note", label: { ru: "Старое" } };
  const { result, emit, agree, open } = mount({
    base: { id: "rev5", n: 5, payload: rev5 },
    draft: () => rev5,
  });
  await agree();
  open("", { fields: rev5 });
  emit("room.set", { key: "label", value: { ru: "Борино" }, version: 2 });
  emit("room.saved", { revision: 6, base_id: "rev6", version: 2 });
  const own = { ...rev5, label: { ru: "Аннино" } };
  await act(async () => {
    await expect(result.current.save(own)).resolves.toBe("moved");
  });
  expect(bodies).toHaveLength(0);
  await act(async () => {
    await expect(result.current.save(own)).resolves.toBe("saved");
  });
  expect(bodies[0]).toMatchObject({ together: { room: "R" }, payload: { label: { ru: "Аннино" } } });
});

it("a shared text once saved is not kept again as unsaved (read-6 live-moved-3)", async () => {
  submits();
  const { result, emit, agree, open } = mount({ draft: () => ({ body: { ru: "" } }) });
  await agree();
  open();
  await act(async () => {
    await expect(result.current.save({ body: { ru: "" } })).resolves.toBe("saved");
  });
  await waitFor(() => expect(deleted).toEqual(["O"]));
  // the room says it was saved, and Boris goes on typing
  emit("room.saved", { room: "R", revision: 6, version: 2 });
  emit("room.change", { room: "R", version: 3 });
  await new Promise((r) => setTimeout(r, 1300));
  expect(kept).toEqual([]);
  expect(window.localStorage.getItem("amemo.live.kept:r")).toBeNull();
  expect(result.current.shared).toBeNull();
});

it("a screen in another language writes the room's slot and keeps the own one (read-8 live-witness-0)", async () => {
  const bodies = submits();
  // Boris reads in English and typed a word there; the room was made by Anna in Russian
  const rev5 = { kind: "note", body: { ru: "строка", en: "line" } };
  const { result, sent, agree, open } = mount({
    slot: "en",
    base: { id: "rev5", n: 5, payload: rev5 },
    draft: () => ({ ...rev5, body: { ru: "строка", en: "line two" } }),
  });
  await agree();
  open("строка", { fields: { kind: "note", body: { en: "line" } } });
  expect(result.current.showing).toBe(true);
  expect(result.current.shared?.text.toString()).toBe("строка"); // the English text is not the live one
  expect(result.current.body).toBe("line two");
  act(() => result.current.shared?.text.insert("строка".length, " и ещё"));
  // the editor put the live text into body.en
  await act(async () => {
    await expect(
      result.current.save({ kind: "note", body: { ru: "строка", en: "строка и ещё" } }),
    ).resolves.toBe("saved");
  });
  expect(sent.find((b) => b.type === "room.set")).toMatchObject({ key: "body", value: { en: "line two" } });
  expect(bodies[0]).toMatchObject({
    together: { room: "R" },
    payload: { body: { ru: "строка и ещё", en: "line two" } },
  });
});

it("the editor closed with unsent letters: they are kept, the room is left, and the text is offered again", async () => {
  const { result, rerender, input, sent, agree, open } = mount({ service: false });
  await agree();
  open();
  act(() => result.current.shared?.text.insert(0, "Ещё "));
  rerender({ ...input, enabled: false });
  expect(result.current.shared).toBeNull();
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ type: "room.leave", room: "R" }));
  rerender(input);
  await waitFor(() => expect(result.current.unsaved).not.toBeNull());
  expect(textOf(result.current.unsaved?.state)).toBe("Ещё текст");
  expect(result.current.unsaved?.payload).toEqual({ body: { ru: "Ещё текст" } });
});

/** The stream of the crystal opens (anew). */
const hello = () =>
  act(() =>
    (liveStream as unknown as { handle: (e: string, d: string) => void }).handle(
      "hello",
      JSON.stringify({ crystal: "c", live: true, open: true, editing: [], features: ["together"] }),
    ),
  );

it("a new stream: the editor goes back into its room with the whole document (read-13 live-1)", async () => {
  hello();
  const { result, sent, agree, open } = mount();
  await agree();
  open();
  hello();
  await waitFor(() => expect(sent.some((b) => b.type === "room.resume")).toBe(true));
  const back = sent.find((b) => b.type === "room.resume");
  expect(back).toMatchObject({ key: "K", origin: "O" });
  expect(textOf((back?.share as Body | undefined)?.state)).toBe("текст");
  expect(result.current.showing).toBe(true); // the shared text stays on the screen
});

it("the room went on with another revision: the text stays on the screen in its new document (read-16)", async () => {
  hello();
  const { result, sent, emit, agree, open } = mount();
  await agree();
  open();
  await waitFor(() => expect(kept).toHaveLength(1));
  const [shared, doc] = [result.current.shared, result.current.shared?.doc.guid];
  hello();
  await waitFor(() => expect(sent.some((b) => b.type === "room.resume")).toBe(true));
  const next = { room: "R2", origin: "O2", moved: true, base: 6, base_id: "rev6", slot: "ru", fields: {} };
  emit("room.open", { ...next, version: 0, update: docOf("текст\nот Веры") });
  expect(result.current.shared).toBe(shared);
  expect(result.current.showing).toBe(true);
  expect(shared?.doc.guid).not.toBe(doc);
  expect(shared?.text.toString()).toBe("текст\nот Веры");
  // the copy of the old document goes, the one of the new comes in its place
  await waitFor(() => expect(kept.at(-1)).toMatchObject({ origin: "O2", room: "R2" }));
  expect(deleted).toEqual(["O"]);
});

/** A copy offered by the own service, and «Продолжить». */
async function goOnWith(over: Partial<TogetherInput> = {}, answer?: (body: Body) => RoomAnswer | undefined) {
  const draft: Kept = {
    ref: "r",
    room: "R",
    key: "K",
    origin: "O",
    base: { id: "rev5", n: 5 },
    payload: { body: { ru: "строка общая" } },
    state: docOf("строка общая"),
    slot: "ru",
    dirty: false,
  };
  server.use(http.get("*/api/v1/live/drafts/:ref", () => HttpResponse.json(draft)));
  const payload = { body: { ru: "строка" } };
  const h = mount({ base: { id: "rev5", n: 5, payload }, draft: () => payload, ...over }, answer);
  await waitFor(() => expect(h.result.current.unsaved).not.toBeNull());
  act(() => h.result.current.goOn());
  await waitFor(() => expect(h.sent.length).toBeGreaterThan(0));
  return { ...h, draft };
}

it("«Продолжить» brings the whole document of the copy into its room (read-10 live-asks-keys-0)", async () => {
  const { result, sent, open, draft } = await goOnWith();
  expect(sent[0]).toMatchObject({
    type: "room.resume",
    key: "K",
    origin: "O",
    share: { base: "rev5", slot: "ru", room: "R" },
  });
  expect(textOf((sent[0]?.share as Body | undefined)?.state)).toBe("строка общая");
  expect(result.current.showing).toBe(false);
  open("", { update: draft.state });
  expect(result.current.showing).toBe(true);
  expect(result.current.shared?.text.toString()).toBe("строка общая"); // each letter once
});

it("no service: a copy that went on in a new document is not offered again (read-17 live-browser-0)", async () => {
  submits();
  const KEY = "amemo.live.kept:r";
  const payload = { body: { ru: "строка" } };
  const base = { id: "rev5", n: 5, payload };
  const text = { payload: { body: { ru: "строка моя" } }, state: docOf("строка моя") };
  const copy = { ref: "r", room: "R", key: "K", origin: "O", base, slot: "ru", ...text };
  window.localStorage.setItem(KEY, JSON.stringify(copy));
  const { result, sent, emit } = mount({ service: false, base, draft: () => payload });
  await waitFor(() => expect(result.current.unsaved).not.toBeNull());
  act(() => result.current.goOn());
  await waitFor(() => expect(sent.map((b) => b.type)).toEqual(["room.resume"]));
  const next = { room: "R2", origin: "O2", moved: true, base: 6, base_id: "rev6", slot: "ru", fields: {} };
  emit("room.open", { ...next, version: 0, update: docOf("строка моя\nот Веры"), try: sent[0]?.try });
  expect(result.current.shared?.text.toString()).toBe("строка моя\nот Веры");
  const left = () => Object.keys(window.localStorage).filter((k) => k.startsWith("amemo.live.kept:"));
  expect(left()).toEqual([KEY]); // the copy of the new document; the old one is not laid aside
  expect(JSON.parse(window.localStorage.getItem(KEY) ?? "null")).toMatchObject({ origin: "O2" });
  await act(async () => {
    await expect(result.current.save({ body: { ru: "" } })).resolves.toBe("saved");
  });
  expect(left()).toEqual([]);
});

it("a refused «Продолжить» brings back the ordinary editor and the copy with the reason (read-10 live-asks-keys-2)", async () => {
  // another tab holds the room
  const elsewhere = await goOnWith({}, () => no(409, "open_elsewhere"));
  await waitFor(() => expect(elsewhere.result.current.failed).toBe("other_tab"));
  expect(elsewhere.result.current.shared).toBeNull();
  await waitFor(() => expect(elsewhere.result.current.unsaved).toEqual(elsewhere.draft));
  elsewhere.unmount();
  vi.restoreAllMocks();
  // the room was made again by others, with another key
  const other = await goOnWith({}, () => no(403, "bad_key"));
  await waitFor(() => expect(other.result.current.failed).toBe("failed"));
  expect(other.result.current.shared).toBeNull();
  await waitFor(() => expect(other.result.current.unsaved).not.toBeNull());
});

it("text typed after a refused «Продолжить» goes in with the copy, each letter once (read-11 live-documents-0)", async () => {
  let typed = "строка";
  let off = true;
  const answer = () => (off ? no(503, "live_off") : undefined);
  const ordinary = { draft: () => ({ body: { ru: typed } }) };
  const { result, sent, open, draft } = await goOnWith(ordinary, answer);
  await waitFor(() => expect(result.current.failed).toBe("offline"));
  await waitFor(() => expect(result.current.unsaved).not.toBeNull());
  typed = "строка и ещё"; // in the ordinary editor that came back
  off = false;
  sent.length = 0;
  act(() => result.current.goOn());
  await waitFor(() => expect(sent.map((b) => b.type)).toEqual(["room.resume"]));
  open("", { update: draft.state });
  await waitFor(() => expect(result.current.showing).toBe(true));
  expect(result.current.shared?.text.toString()).toBe("строка общая и ещё");
});

it("an old refusal of «Вместе» goes once a shared text opens (read-10 live-asks-keys-1)", async () => {
  const { result, agree, open } = mount({}, (body) => (body.type === "ask" ? no(409, "nobody") : undefined));
  act(() => result.current.ask?.());
  await waitFor(() => expect(result.current.failed).toBe("failed"));
  await agree();
  open();
  expect(result.current.failed).toBeNull();
  expect(result.current.showing).toBe(true);
});

it("the language of the screen changed meanwhile: the other text of the body stays (read-15 live-editor-0)", async () => {
  const bodies = submits();
  const rev5 = { kind: "note", body: { ru: "строка", en: "line" } };
  const { result, rerender, input, agree, open } = mount({
    base: { id: "rev5", n: 5, payload: rev5 },
    draft: () => rev5,
  });
  await agree();
  open("строка", { fields: { kind: "note", body: { en: "line" } } });
  rerender({ ...input, slot: "en" });
  act(() => result.current.shared?.text.insert("строка".length, " и ещё"));
  await act(async () => {
    const own = { ...rev5, body: { ru: "строка и ещё", en: "line" } };
    await expect(result.current.save(own)).resolves.toBe("saved");
  });
  expect(bodies[0]).toMatchObject({ payload: { body: { ru: "строка и ещё", en: "line" } } });
});

it("a record without a text has one, whatever language the room gave it (read-15 live-editor-4)", async () => {
  const bodies = submits();
  const rev5 = { kind: "note", label: { ru: "Мачта" } };
  const { result, agree, open } = mount({
    base: { id: "rev5", n: 5, payload: rev5 },
    draft: () => ({ ...rev5, body: { ru: "абзац" } }),
  });
  await agree();
  open("", { slot: "en", fields: rev5 }); // Boris reads in English, and his yes made the room
  expect(result.current.shared?.text.toString()).toBe("абзац");
  expect(result.current.body).toBe("");
  await act(async () => {
    await expect(result.current.save({ ...rev5, body: { ru: "абзац" } })).resolves.toBe("saved");
  });
  expect((bodies[0]?.payload as Body | undefined)?.body).toEqual({ en: "абзац" });
});

it("the right to write goes and comes back: the text stays on the screen, then it is offered (read-15 live-editor-1)", async () => {
  const { result, rerender, input, sent, agree, open } = mount({ open: true, service: false });
  await agree();
  open();
  act(() => result.current.shared?.text.insert(0, "Ещё "));
  rerender({ ...input, enabled: false });
  expect(result.current.showing).toBe(true);
  expect(result.current.shared?.ended).toBe("read_only");
  expect(result.current.shared?.text.toString()).toBe("Ещё текст");
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ type: "room.leave", room: "R" }));
  rerender(input);
  expect(result.current.shared).toBeNull();
  await waitFor(() => expect(result.current.unsaved).not.toBeNull());
  expect(textOf(result.current.unsaved?.state)).toBe("Ещё текст");
});

it("the access was closed, and another sign-in opened the stream: the text is offered (read-15 live-editor-3)", async () => {
  hello();
  const closed: RoomAnswer = { ok: false, status: 401, json: null };
  const answer = (body: Body) => (body.type === "room.change" ? closed : undefined);
  const { result, agree, open } = mount({ service: false }, answer);
  await agree();
  open();
  await waitFor(() => expect(result.current.shared?.ended).toBe("closed"));
  hello();
  await waitFor(() => expect(result.current.unsaved).not.toBeNull());
  expect(result.current.shared).toBeNull();
});

it("an ended text of which no copy can be kept stays on the screen, to copy (read-16 live-browser-0)", async () => {
  hello();
  const closed: RoomAnswer = { ok: false, status: 401, json: null };
  const answer = (body: Body) => (body.type === "room.change" ? closed : undefined);
  const { result, agree, open } = mount({ service: false }, answer);
  await agree();
  open();
  await waitFor(() => expect(result.current.shared?.ended).toBe("closed"));
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  hello();
  await new Promise((r) => setTimeout(r, 20));
  expect(full).toHaveBeenCalled();
  expect(result.current.shared?.text.toString()).toBe("текст");
  expect(result.current.showing).toBe(true);
});

it("two tabs of one browser: neither writes over the letters of the other (read-15 live-road-1)", async () => {
  submits();
  const KEY = "amemo.live.kept:r";
  const there = () => JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Kept;
  /** The other tab types into the copy it has, and keeps it. */
  const other = (text: string) => {
    const copy = there();
    const doc = new Y.Doc();
    const update = Uint8Array.from(atob(copy.state), (c) => c.charCodeAt(0));
    Y.applyUpdate(doc, update);
    doc.getText("body").insert(0, text);
    const state = btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)));
    window.localStorage.setItem(KEY, JSON.stringify({ ...copy, state }));
  };
  const { result, agree, open } = mount({ service: false });
  await agree();
  open();
  other("Из другой. ");
  act(() => result.current.shared?.text.insert("текст".length, " отсюда"));
  await waitFor(() => expect(textOf(there().state)).toBe("Из другой. текст отсюда"), { timeout: 3000 });
  expect(result.current.shared?.text.toString()).toBe("Из другой. текст отсюда");
  // the other tab typed once more just before the save here: its copy stays
  other("И ещё. ");
  await act(async () => {
    await expect(result.current.save({ body: { ru: "" } })).resolves.toBe("saved");
  });
  expect(textOf(there().state)).toBe("И ещё. Из другой. текст отсюда");
});
