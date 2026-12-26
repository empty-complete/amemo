import { liveStream } from "./stream";

test("the pencil sends the id of the record and on, never its text", async () => {
  const sent: string[] = [];
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") sent.push(String(init.body));
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal("fetch", fetch);
  // a hello with live true, as the service sends it for a cloud crystal
  (liveStream as unknown as { handle: (e: string, d: string) => void }).handle(
    "hello",
    JSON.stringify({ crystal: "c1", live: true, open: true, editing: [] }),
  );
  liveStream.mark("c1", "r1", true);
  liveStream.mark("c1", "r1", true); // a second press does not send again
  liveStream.mark("c1", "r1", false);
  await Promise.resolve();
  expect(sent.map((s) => JSON.parse(s))).toEqual([
    { crystal: "c1", tab: null, type: "editing", record: "r1", on: true },
    { crystal: "c1", tab: null, type: "editing", record: "r1", on: false },
  ]);
  vi.unstubAllGlobals();
});

test("a crystal whose server has no channel gets no mark at all", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  (liveStream as unknown as { handle: (e: string, d: string) => void }).handle(
    "hello",
    JSON.stringify({ crystal: "brief", live: false }),
  );
  liveStream.mark("brief", "r1", true);
  liveStream.mark("brief", "r1", false);
  await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

test("the server page beats every 30 s while its stream is open", async () => {
  vi.useFakeTimers();
  const sent: string[] = [];
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") sent.push(String(init.body));
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal("fetch", fetch);
  (liveStream as unknown as { handle: (e: string, d: string) => void }).handle(
    "hello",
    JSON.stringify({ format: "amem.live/1", conn: "s1", live: true, open: true, editing: [] }),
  );
  await vi.advanceTimersByTimeAsync(30_000);
  expect(sent.map((s) => JSON.parse(s))).toContainEqual({ conn: "s1", type: "beat" });
  (liveStream as unknown as { stopBeat: () => void }).stopBeat();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
