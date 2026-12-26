// keys-0: the key file request goes past the openapi client, so it must carry the door of the keys folder itself.
import { afterEach, expect, test, vi } from "vitest";
import { saveKeyFile } from "./api";

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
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
