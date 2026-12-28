// The word of the Windows app (word.ts): a command goes without it until the app wants one, with it from then on, and
// takes another one after a new start of the service.
import { openLink, quitApp } from "../ui/desktop";
import { readDoor } from "./client";

/** The word the service gives and the app compares; none — one of them is from before the word. */
let word: string | undefined;
const asked = vi.fn(async (_url: string) => Response.json({ word }));
const invoke = vi.fn((_command: string, args?: { word?: string }) =>
  args?.word === word ? Promise.resolve("done") : Promise.reject("word"),
);

beforeEach(() => {
  word = undefined;
  asked.mockClear();
  invoke.mockClear();
  vi.stubGlobal("fetch", asked);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
});
afterEach(() => vi.unstubAllGlobals());

test("a command takes the word of this start of the service when the app wants it", async () => {
  await quitApp();
  expect(invoke.mock.calls).toEqual([["quit_app", {}]]);
  expect(asked).not.toHaveBeenCalled();

  word = "first";
  await quitApp();
  expect(invoke).toHaveBeenLastCalledWith("quit_app", { word: "first" });
  expect(asked.mock.calls[0]?.[0]).toBe(`${location.origin}/api/v1/desktop/word`);
  invoke.mockClear();
  await openLink("https://example.org/");
  expect(invoke.mock.calls).toEqual([["open_link", { url: "https://example.org/", word: "first" }]]);

  word = "second";
  await expect(readDoor()).resolves.toBe("done");
  expect(invoke).toHaveBeenLastCalledWith("key_door", { word: "second" });
  expect(asked).toHaveBeenCalledTimes(2);
});

test("another refusal is not about the word", async () => {
  invoke.mockRejectedValueOnce("unavailable");
  await expect(quitApp()).rejects.toBe("unavailable");
  expect(asked).not.toHaveBeenCalled();
});
