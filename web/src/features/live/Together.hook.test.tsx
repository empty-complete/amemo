// useTogether with three people (read-3 together-send-5): a yes from one already in the room lets the third in and
// keeps the open shared text; another member's late yes (409 no_question) does not throw her out.
import { act, renderHook, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { server } from "../../mocks/node";
import { liveStream, type RoomListener } from "./stream";
import { useTogether } from "./Together";

beforeEach(() =>
  server.use(
    http.get("*/api/v1/live/drafts/:ref", () =>
      HttpResponse.json(
        { type: "about:blank", title: "x", status: 404, code: "not_found" },
        { status: 404, headers: { "content-type": "application/problem+json" } },
      ),
    ),
    http.put("*/api/v1/live/drafts/:ref", () => HttpResponse.json({ ref: "atm:r", saved: "device" })),
  ),
);
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

it("a yes inside the room keeps the open text and sends no share", async () => {
  let listener: RoomListener = () => {};
  vi.spyOn(liveStream, "onRoom").mockImplementation((l) => {
    listener = l;
    return () => {};
  });
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  const sent: Record<string, unknown>[] = [];
  vi.spyOn(liveStream, "room").mockImplementation(async (_c, body) => {
    sent.push(body);
    if (body.type === "answer" && body.share) return { ok: true, status: 200, json: { room: "R", key: "K" } };
    if (body.type === "answer") return { ok: false, status: 409, json: null, code: "no_question" };
    return { ok: true, status: 204, json: null };
  });
  const { result } = renderHook(() =>
    useTogether({
      crystal: "c",
      record: "atm:r",
      base: { id: "b", n: 1 },
      slot: "ru",
      enabled: true,
      draft: () => ({ body: { ru: "текст" } }),
    }),
  );
  act(() => listener("ask", { record: "r", conn: "boris", from: { name: "Борис" } }));
  act(() => result.current.answer(true));
  await waitFor(() => expect(result.current.shared?.o.room).toBe("R"));
  const first = result.current.shared;
  act(() => listener("ask", { record: "r", conn: "vera", from: { name: "Вера" } }));
  act(() => result.current.answer(true));
  await waitFor(() => expect(sent.filter((b) => b.type === "answer")).toHaveLength(2));
  await new Promise((r) => setTimeout(r, 20));
  expect(result.current.shared).toBe(first);
  const second = sent.filter((b) => b.type === "answer")[1];
  expect(second).toMatchObject({ to: "vera", yes: true });
  expect(second?.share).toBeUndefined();
});

it("a refused save answers «not saved» and never throws", async () => {
  server.use(
    http.post("*/api/v1/submit", () =>
      HttpResponse.json(
        { type: "about:blank", title: "x", status: 409, code: "revision_stale" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  let listener: RoomListener = () => {};
  vi.spyOn(liveStream, "onRoom").mockImplementation((l) => {
    listener = l;
    return () => {};
  });
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  vi.spyOn(liveStream, "room").mockImplementation(async (_c, body) =>
    body.type === "room.freeze"
      ? { ok: true, status: 200, json: { version: 1 } }
      : { ok: true, status: 200, json: { room: "R", key: "K" } },
  );
  const { result } = renderHook(() =>
    useTogether({
      crystal: "c",
      record: "atm:r",
      base: { id: "b", n: 1 },
      slot: "ru",
      enabled: true,
      draft: () => ({ body: { ru: "текст" } }),
    }),
  );
  act(() => listener("ask", { record: "r", conn: "boris", from: { name: "Борис" } }));
  act(() => result.current.answer(true));
  await waitFor(() => expect(result.current.shared?.o.room).toBe("R"));
  act(() => result.current.shared?.receive("room.open", { room: "R", version: 1 }));
  await expect(result.current.save({ body: { ru: "текст" } })).resolves.toBe("moved");
});

it("a text begun on an older revision neither asks nor takes «Вместе» until the merge (read-3 together-send-1)", async () => {
  let listener: RoomListener = () => {};
  vi.spyOn(liveStream, "onRoom").mockImplementation((l) => {
    listener = l;
    return () => {};
  });
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  const room = vi
    .spyOn(liveStream, "room")
    .mockResolvedValue({ ok: true, status: 200, json: { room: "R", key: "K" } });
  const input = {
    crystal: "c",
    record: "atm:r",
    base: { id: "rev6", n: 6 },
    slot: "ru",
    enabled: true,
    fresh: false,
    draft: () => ({ body: { ru: "набрано на пятой" } }),
  };
  const { result, rerender } = renderHook((p) => useTogether(p), { initialProps: input });
  expect(result.current.ask).toBeNull();
  act(() => listener("ask", { record: "r", conn: "boris", from: { name: "Борис" } }));
  expect(result.current.question).toBeNull();
  act(() => result.current.answer(true));
  await new Promise((r) => setTimeout(r, 20));
  expect(room).not.toHaveBeenCalled();
  rerender({ ...input, fresh: true }); // the merge is taken
  expect(result.current.ask).not.toBeNull();
});

it("a save whose text moved twice goes as a plain edit from the room's base (read-3 together-send-2)", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      const body = (await request.json()) as { proposals: Record<string, unknown>[] };
      bodies.push(body.proposals[0] ?? {});
      if (body.proposals[0]?.together)
        return HttpResponse.json(
          { type: "about:blank", title: "x", status: 409, code: "room_text" },
          { status: 409, headers: { "content-type": "application/problem+json" } },
        );
      return HttpResponse.json({
        changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
        complete: true,
        records: [{ ref: "atm:r", record_id: "r" }],
        queued: [],
        report: {},
      });
    }),
  );
  let listener: RoomListener = () => {};
  vi.spyOn(liveStream, "onRoom").mockImplementation((l) => {
    listener = l;
    return () => {};
  });
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  vi.spyOn(liveStream, "room").mockImplementation(async (_c, body) =>
    body.type === "room.freeze"
      ? { ok: true, status: 200, json: { version: 1 } }
      : { ok: true, status: 200, json: { room: "R", key: "K" } },
  );
  const { result } = renderHook(() =>
    useTogether({
      crystal: "c",
      record: "atm:r",
      base: { id: "b", n: 5 },
      slot: "ru",
      enabled: true,
      draft: () => ({ body: { ru: "текст" } }),
    }),
  );
  act(() => listener("ask", { record: "r", conn: "boris", from: { name: "Борис" } }));
  act(() => result.current.answer(true));
  await waitFor(() => expect(result.current.shared?.o.room).toBe("R"));
  act(() => result.current.shared?.receive("room.open", { room: "R", version: 1, base: 5, fields: {} }));
  act(() => result.current.shared?.text.insert(0, "текст"));
  await expect(result.current.save({ body: { ru: "текст" } })).resolves.toBe("saved");
  expect(bodies.map((p) => !!p.together)).toEqual([true, true, false]);
  expect(bodies[2]).toMatchObject({ room: "R", base_revision: 5, payload: { body: { ru: "текст" } } });
});

const saved = () =>
  HttpResponse.json({
    changeset_id: "01a2a2af-ae78-7294-96cc-f3458fa7c64b",
    complete: true,
    records: [{ ref: "atm:r", record_id: "r" }],
    queued: [],
    report: {},
  });

it("a save after another's save keeps his title and tags and adds own tag (read-6 live-moved-0)", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      const body = (await request.json()) as { proposals: Record<string, unknown>[] };
      bodies.push(body.proposals[0] ?? {});
      return saved();
    }),
  );
  let listener: RoomListener = () => {};
  vi.spyOn(liveStream, "onRoom").mockImplementation((l) => {
    listener = l;
    return () => {};
  });
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  const sent: Record<string, unknown>[] = [];
  vi.spyOn(liveStream, "room").mockImplementation(async (_c, body) => {
    sent.push(body);
    return body.type === "room.freeze"
      ? { ok: true, status: 200, json: { version: 3 } }
      : { ok: true, status: 200, json: { room: "R", key: "K" } };
  });
  // revision 5 as the editor opened it; the room keeps the source as jsonb gives it
  const rev5 = {
    kind: "note",
    label: { ru: "Старое" },
    tags: ["a"],
    sources: [{ quote: "q", object: "obj:1" }],
    body: { ru: "" },
  };
  const { result } = renderHook(() =>
    useTogether({
      crystal: "c",
      record: "atm:r",
      base: { id: "rev5", n: 5, payload: rev5 },
      slot: "ru",
      enabled: true,
      draft: () => rev5,
    }),
  );
  act(() => listener("ask", { record: "r", conn: "boris", from: { name: "Борис" } }));
  act(() => result.current.answer(true));
  await waitFor(() => expect(result.current.shared?.o.room).toBe("R"));
  const { body: _b, ...fields } = rev5;
  act(() => result.current.shared?.receive("room.open", { room: "R", version: 1, base: 5, fields }));
  // Boris changes the title and the tags and saves: revision 6
  act(() =>
    result.current.shared?.receive("room.set", { key: "label", value: { ru: "Борино" }, version: 2 }),
  );
  act(() => result.current.shared?.receive("room.set", { key: "tags", value: ["a", "b"], version: 3 }));
  act(() => result.current.shared?.receive("room.saved", { revision: 6, version: 3 }));
  act(() => result.current.shared?.text.insert(0, "текст #new"));
  // Anna's editor still holds revision 5, with the source built in the editor's key order, and her new tag
  const own = {
    ...rev5,
    tags: ["a", "new"],
    sources: [{ selectors: [], object: "obj:1", quote: "q" }],
    body: { ru: "текст #new" },
  };
  await expect(result.current.save(own)).resolves.toBe("saved");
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
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      const body = (await request.json()) as { proposals: Record<string, unknown>[] };
      bodies.push(body.proposals[0] ?? {});
      return saved();
    }),
  );
  let listener: RoomListener = () => {};
  vi.spyOn(liveStream, "onRoom").mockImplementation((l) => {
    listener = l;
    return () => {};
  });
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  vi.spyOn(liveStream, "room").mockImplementation(async (_c, body) =>
    body.type === "room.freeze"
      ? { ok: true, status: 200, json: { version: 3 } }
      : { ok: true, status: 200, json: { room: "R", key: "K" } },
  );
  const rev5 = { kind: "note", label: { ru: "Старое" } };
  const { result } = renderHook(() =>
    useTogether({
      crystal: "c",
      record: "atm:r",
      base: { id: "rev5", n: 5, payload: rev5 },
      slot: "ru",
      enabled: true,
      draft: () => rev5,
    }),
  );
  act(() => listener("ask", { record: "r", conn: "boris", from: { name: "Борис" } }));
  act(() => result.current.answer(true));
  await waitFor(() => expect(result.current.shared?.o.room).toBe("R"));
  act(() => result.current.shared?.receive("room.open", { room: "R", version: 1, base: 5, fields: rev5 }));
  act(() =>
    result.current.shared?.receive("room.set", { key: "label", value: { ru: "Борино" }, version: 2 }),
  );
  act(() => result.current.shared?.receive("room.saved", { revision: 6, version: 2 }));
  const own = { ...rev5, label: { ru: "Аннино" } };
  await expect(result.current.save(own)).resolves.toBe("moved");
  expect(bodies).toHaveLength(0);
  await expect(result.current.save(own)).resolves.toBe("saved");
  expect(bodies[0]).toMatchObject({ together: { room: "R" }, payload: { label: { ru: "Аннино" } } });
});

it("a yes that comes while the text is not fresh enters only after the merge, from its base (read-6 live-moved-2)", async () => {
  let listener: RoomListener = () => {};
  vi.spyOn(liveStream, "onRoom").mockImplementation((l) => {
    listener = l;
    return () => {};
  });
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  const sent: Record<string, unknown>[] = [];
  vi.spyOn(liveStream, "room").mockImplementation(async (_c, body) => {
    sent.push(body);
    return { ok: true, status: 200, json: { room: "R", key: "K" } };
  });
  const rev5 = { kind: "note", body: { ru: "строка" } };
  const input = {
    crystal: "c",
    record: "atm:r",
    base: { id: "rev5", n: 5, payload: rev5 },
    slot: "ru",
    enabled: true,
    fresh: true,
    draft: () => ({ ...rev5, body: { ru: "строка\nнабрано" } }),
  };
  const { result, rerender } = renderHook((p) => useTogether(p), { initialProps: input });
  act(() => result.current.ask?.());
  rerender({ ...input, fresh: false }); // another saved meanwhile, the merge not taken yet
  act(() => listener("answer", { record: "r", yes: true, room: "R", key: "K", from: { name: "Борис" } }));
  await new Promise((r) => setTimeout(r, 20));
  expect(sent.some((b) => b.type === "room.resume")).toBe(false);
  rerender({ ...input, base: { id: "rev6", n: 6, payload: rev5 } }); // the merge is taken: the text is of 6 now
  await waitFor(() => expect(sent.some((b) => b.type === "room.resume")).toBe(true));
  expect(sent.find((b) => b.type === "room.resume")).toMatchObject({
    key: "K",
    share: { base: "rev6", payload: { body: { ru: "строка\nнабрано" } } },
  });
});

it("a shared text once saved is not kept again as unsaved (read-6 live-moved-3)", async () => {
  const kept: unknown[] = [];
  let deleted = 0;
  server.use(
    http.post("*/api/v1/submit", () => saved()),
    http.put("*/api/v1/live/drafts/:ref", async ({ request }) => {
      kept.push(await request.json());
      return HttpResponse.json({ ref: "atm:r", saved: "device" });
    }),
    http.delete("*/api/v1/live/drafts/:ref", () => {
      deleted += 1;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  let listener: RoomListener = () => {};
  vi.spyOn(liveStream, "onRoom").mockImplementation((l) => {
    listener = l;
    return () => {};
  });
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  vi.spyOn(liveStream, "room").mockImplementation(async (_c, body) =>
    body.type === "room.freeze"
      ? { ok: true, status: 200, json: { version: 2 } }
      : { ok: true, status: 200, json: { room: "R", key: "K" } },
  );
  const { result } = renderHook(() =>
    useTogether({
      crystal: "c",
      record: "atm:r",
      base: { id: "b", n: 5 },
      slot: "ru",
      enabled: true,
      draft: () => ({ body: { ru: "" } }),
    }),
  );
  act(() => listener("ask", { record: "r", conn: "boris", from: { name: "Борис" } }));
  act(() => result.current.answer(true));
  await waitFor(() => expect(result.current.shared?.o.room).toBe("R"));
  act(() => listener("room.open", { room: "R", record: "r", version: 1, base: 5, fields: {} }));
  await act(async () => {
    await expect(result.current.save({ body: { ru: "" } })).resolves.toBe("saved");
  });
  await waitFor(() => expect(deleted).toBe(1));
  // the room says it was saved, and Boris goes on typing
  act(() => listener("room.saved", { room: "R", record: "r", revision: 6, version: 2 }));
  act(() => listener("room.change", { room: "R", record: "r", version: 3 }));
  await new Promise((r) => setTimeout(r, 1300));
  expect(kept).toEqual([]);
  expect(result.current.shared).toBeNull();
});

it("a saver whose screen is in another language writes the room's slot and keeps the other (read-8 live-witness-0)", async () => {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.post("*/api/v1/submit", async ({ request }) => {
      const body = (await request.json()) as { proposals: Record<string, unknown>[] };
      bodies.push(body.proposals[0] ?? {});
      return saved();
    }),
  );
  let listener: RoomListener = () => {};
  vi.spyOn(liveStream, "onRoom").mockImplementation((l) => {
    listener = l;
    return () => {};
  });
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  const sent: Record<string, unknown>[] = [];
  vi.spyOn(liveStream, "room").mockImplementation(async (_c, body) => {
    sent.push(body);
    return body.type === "room.freeze"
      ? { ok: true, status: 200, json: { version: 2 } }
      : { ok: true, status: 200, json: { room: "R", key: "K" } };
  });
  // Boris reads in English; the room was made by Anna in Russian
  const rev5 = { kind: "note", body: { ru: "строка", en: "line" } };
  const { result } = renderHook(() =>
    useTogether({
      crystal: "c",
      record: "atm:r",
      base: { id: "rev5", n: 5, payload: rev5 },
      slot: "en",
      enabled: true,
      draft: () => rev5,
    }),
  );
  act(() => listener("ask", { record: "r", conn: "anna", from: { name: "Анна" } }));
  act(() => result.current.answer(true));
  await waitFor(() => expect(result.current.shared?.o.room).toBe("R"));
  act(() =>
    result.current.shared?.receive("room.open", {
      room: "R",
      version: 1,
      base: 5,
      slot: "ru",
      fields: { kind: "note", body: { en: "line" } },
    }),
  );
  act(() => result.current.shared?.text.insert(0, "строка и ещё"));
  // his editor put the live text into body.en
  await expect(
    result.current.save({ kind: "note", body: { ru: "строка", en: "строка и ещё" } }),
  ).resolves.toBe("saved");
  expect(sent.some((b) => b.type === "room.set")).toBe(false);
  expect(bodies[0]).toMatchObject({
    together: { room: "R" },
    payload: { body: { ru: "строка и ещё", en: "line" } },
  });
});

/** A kept draft offered by the own service, and the messages «Продолжить» sends. */
async function goOnWith(
  draft: Record<string, unknown>,
  answer?: (body: Record<string, unknown>) => unknown,
  ordinary = { text: "строка" }, // the text of the ordinary editor in the browser
) {
  server.use(http.get("*/api/v1/live/drafts/:ref", () => HttpResponse.json(draft)));
  vi.spyOn(liveStream, "onRoom").mockImplementation(() => () => {});
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  const sent: Record<string, unknown>[] = [];
  vi.spyOn(liveStream, "room").mockImplementation(async (_c, body) => {
    sent.push(body);
    return (answer?.(body) as never) ?? { ok: true, status: 200, json: { room: "R", key: "K" } };
  });
  const hook = renderHook(() =>
    useTogether({
      crystal: "c",
      record: "atm:r",
      base: { id: "rev5", n: 5 },
      slot: "ru",
      enabled: true,
      draft: () => ({ body: { ru: ordinary.text } }),
    }),
  );
  await waitFor(() => expect(hook.result.current.unsaved).not.toBeNull());
  act(() => hook.result.current.goOn());
  await waitFor(() => expect(sent.length).toBeGreaterThan(0));
  return { ...hook, sent };
}

const kept = (dirty: boolean) => ({
  ref: "r",
  room: "R",
  key: "K",
  base: { id: "rev5", n: 5 },
  payload: { body: { ru: "строка" } },
  slot: "ru",
  dirty,
});

it("«Продолжить» with nothing unsent joins the live room, never merges its old copy in (read-10 live-asks-keys-0)", async () => {
  const { sent } = await goOnWith(kept(false));
  expect(sent[0]).toMatchObject({ type: "room.join", room: "R", key: "K", record: "r" });
  expect(sent.some((b) => b.type === "room.resume" || "share" in b)).toBe(false);
});

it("«Продолжить» with unsent letters brings them by room.resume (read-10 live-asks-keys-0)", async () => {
  const { sent } = await goOnWith(kept(true));
  expect(sent[0]).toMatchObject({
    type: "room.resume",
    key: "K",
    share: { payload: { body: { ru: "строка" } } },
  });
});

it("a refused «Продолжить» brings back the ordinary editor and the draft with the reason (read-10 live-asks-keys-2)", async () => {
  // another tab holds the room
  const elsewhere = await goOnWith(kept(false), () => ({
    ok: false,
    status: 409,
    json: null,
    code: "open_elsewhere",
  }));
  await waitFor(() => expect(elsewhere.result.current.failed).toBe("other_tab"));
  expect(elsewhere.result.current.shared).toBeNull();
  await waitFor(() => expect(elsewhere.result.current.unsaved?.payload).toEqual({ body: { ru: "строка" } }));
  elsewhere.unmount();
  vi.restoreAllMocks();
  // the room was made again by others, with another key
  const other = await goOnWith(kept(true), () => ({ ok: false, status: 403, json: null, code: "bad_key" }));
  await waitFor(() => expect(other.result.current.failed).toBe("failed"));
  expect(other.result.current.shared).toBeNull();
  await waitFor(() => expect(other.result.current.unsaved).not.toBeNull());
});

it("an old refusal of «Вместе» goes once a shared text opens (read-10 live-asks-keys-1)", async () => {
  let listener: RoomListener = () => {};
  vi.spyOn(liveStream, "onRoom").mockImplementation((l) => {
    listener = l;
    return () => {};
  });
  vi.spyOn(liveStream, "together").mockReturnValue(true);
  vi.spyOn(liveStream, "room").mockImplementation(async (_c, body) =>
    body.type === "ask"
      ? { ok: false, status: 409, json: null, code: "nobody" }
      : { ok: true, status: 200, json: { room: "R", key: "K" } },
  );
  const { result } = renderHook(() =>
    useTogether({
      crystal: "c",
      record: "atm:r",
      base: { id: "b", n: 1 },
      slot: "ru",
      enabled: true,
      draft: () => ({ body: { ru: "текст" } }),
    }),
  );
  act(() => result.current.ask?.());
  await waitFor(() => expect(result.current.failed).toBe("failed"));
  act(() => listener("ask", { record: "r", conn: "boris", from: { name: "Борис" } }));
  act(() => result.current.answer(true));
  await waitFor(() => expect(result.current.shared?.o.room).toBe("R"));
  expect(result.current.failed).toBeNull();
});

it("the ordinary editor stays until the room opened; nothing typed, the shared text comes with no share (read-11 live-documents-2)", async () => {
  const { result, sent } = await goOnWith(kept(false));
  await waitFor(() => expect(result.current.shared?.entering).toBe(false));
  expect(result.current.showing).toBe(false);
  act(() => result.current.shared?.receive("room.open", { room: "R", version: 1, base: 5, base_id: "rev5" }));
  expect(result.current.showing).toBe(true);
  expect(sent.some((b) => "share" in b)).toBe(false);
});

it("text typed after a refused «Продолжить» goes into the room before the shared text shows (read-11 live-documents-0)", async () => {
  const ordinary = { text: "строка" };
  let off = true;
  const { result, sent } = await goOnWith(
    kept(false),
    () => (off ? { ok: false, status: 503, json: null, code: "live_off" } : undefined),
    ordinary,
  );
  await waitFor(() => expect(result.current.failed).toBe("offline"));
  await waitFor(() => expect(result.current.unsaved).not.toBeNull());
  ordinary.text = "строка и ещё"; // typed in the ordinary editor that came back
  off = false;
  sent.length = 0;
  act(() => result.current.goOn());
  await waitFor(() => expect(result.current.shared?.entering).toBe(false));
  act(() => result.current.shared?.receive("room.open", { room: "R", version: 1, base: 5, base_id: "rev5" }));
  await waitFor(() => expect(result.current.showing).toBe(true));
  expect(sent.map((b) => b.type)).toEqual(["room.join", "room.resume"]);
  expect(sent[1]).toMatchObject({
    key: "K",
    share: { base: "rev5", slot: "ru", payload: { body: { ru: "строка и ещё" } } },
  });
});
