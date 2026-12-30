// The word of the Windows app (word.ts): a command goes without it until the app wants one, with it from then on, and
// takes another one after a new start of the service.
import { openLink, quitApp, updateNow } from "../ui/desktop";
import { readDoor } from "./client";

/** The word the service gives and the app compares; none — one of them is from before the word. Quitting wants none
 * (tests/test_run.py reads it in main.rs). */
let word: string | undefined;
const asked = vi.fn(async (_url: string) => Response.json({ word }));
const invoke = vi.fn((command: string, args?: { word?: string }) =>
  command === "quit_app" || args?.word === word ? Promise.resolve("done") : Promise.reject("word"),
);

beforeEach(() => {
  word = undefined;
  asked.mockClear();
  invoke.mockClear();
  vi.stubGlobal("fetch", asked);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a command takes the word of this start of the service when the app wants it", async () => {
  await updateNow();
  expect(invoke.mock.calls).toEqual([["update_now", {}]]);
  expect(asked).not.toHaveBeenCalled();

  word = "first";
  await updateNow();
  expect(invoke).toHaveBeenLastCalledWith("update_now", { word: "first" });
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
  await expect(updateNow()).rejects.toBe("unavailable");
  expect(asked).not.toHaveBeenCalled();
});

test("a silent or a stopped service holds no press, and quitting does not ask it", async () => {
  word = "third";
  asked.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await expect(updateNow()).rejects.toBe("word");

  vi.useFakeTimers();
  asked.mockImplementationOnce(() => new Promise(() => {}));
  const refused = expect(openLink("https://example.org/")).rejects.toBe("word");
  await vi.advanceTimersByTimeAsync(3000);
  await refused;

  asked.mockClear();
  await quitApp();
  expect(invoke.mock.lastCall?.[0]).toBe("quit_app");
  expect(asked).not.toHaveBeenCalled();
});
