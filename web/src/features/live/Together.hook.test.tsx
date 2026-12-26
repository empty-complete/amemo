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
afterEach(() => vi.restoreAllMocks());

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
  await expect(result.current.save({ body: { ru: "текст" } })).resolves.toBe("saved");
  expect(bodies.map((p) => !!p.together)).toEqual([true, true, false]);
  expect(bodies[2]).toMatchObject({ room: "R", base_revision: 5, payload: { body: { ru: "текст" } } });
});
