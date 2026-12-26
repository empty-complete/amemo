// useTogether: a refused call of the service answers in words and never throws out of the hook.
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

it("a refused save answers «not saved» and never throws", async () => {
  server.use(
    http.post("*/api/v1/submit", () =>
      HttpResponse.json(
        { type: "about:blank", title: "x", status: 409, code: "room_text" },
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
