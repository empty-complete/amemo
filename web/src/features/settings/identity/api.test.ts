// keys-0: the key file request goes past the openapi client, so it must carry the door of the keys folder itself.
import { afterEach, expect, test, vi } from "vitest";
import { api, setDoorCode } from "../../../api/client";
import { saveKeyFile } from "./api";

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  setDoorCode(null); // the door that was read is forgotten
});

test("POST /identity/save carries X-Amemo-Door in the desktop app", async () => {
  const invoke = vi.fn(async () => "door-value");
  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ code: "door" }), { status: 403 }));
  await expect(saveKeyFile("w1", "K7QFABCD", "a long password")).rejects.toBeTruthy();
  const init = fetch.mock.calls[0]?.[1] as RequestInit;
  expect((init.headers as Record<string, string>)["X-Amemo-Door"]).toBe("door-value");
  expect(invoke).toHaveBeenCalledWith("key_door");
});

test("the client carries X-Amemo-Door to each address that wants it, and to no other", async () => {
  const invoke = vi.fn(async () => "door-value");
  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}"));
  const path = { id: "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b" };
  await api.POST("/identity/window", { body: { for: "card" } });
  await api.POST("/people/me/sign", { body: { window: "w1" } });
  await api.POST("/crystals/{id}/about/moved", {
    params: { path },
    body: { url: "https://new.example.org", window: "w1" },
  });
  await api.POST("/crystals/{id}/about/owner", {
    params: { path },
    body: { uid: path.id, to: "K", window: "w1" },
  });
  await api.GET("/crystals/{id}/about/owner", { params: { path, query: { uid: path.id } } });
  await api.GET("/crystals/{id}/about", { params: { path } });
  await api.POST("/people/me/show", { body: {} });
  const doors = fetch.mock.calls.map(([request]) => (request as Request).headers.get("X-Amemo-Door"));
  expect(doors).toEqual([...Array(5).fill("door-value"), null, null]);
});
