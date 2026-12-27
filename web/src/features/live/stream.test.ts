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

const hello = (data: Record<string, unknown>) =>
  (liveStream as unknown as { handle: (e: string, d: string) => void }).handle("hello", JSON.stringify(data));

test("each stream that opened is counted: with a new one a shared text goes back into its room", () => {
  hello({ crystal: "again", live: true, open: true, editing: [] });
  hello({ crystal: "again", live: true, open: false, editing: [] }); // the server of the crystal is away
  expect(liveStream.get("again")?.hellos).toBe(1);
  hello({ crystal: "again", live: true, open: true, editing: [] });
  expect(liveStream.get("again")?.hellos).toBe(2);
});

/** The stream of a fresh module: its own state, wanted for one crystal. */
async function fresh(answer: (url: string, init?: RequestInit) => Response) {
  vi.resetModules();
  const { liveStream: stream } = await import("./stream");
  vi.useFakeTimers();
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      return answer(url, init);
    }),
  );
  const done = stream.want("c1");
  await vi.advanceTimersByTimeAsync(250);
  return {
    stream,
    asked,
    end: async () => {
      done();
      await vi.advanceTimersByTimeAsync(250); // it closes
      vi.useRealTimers();
      vi.unstubAllGlobals();
    },
  };
}

test("a proxy whose server starts (502) is asked again; a refusal (404) is not", async () => {
  let status = 502;
  const { asked, end } = await fresh(() => new Response(null, { status }));
  expect(asked).toHaveLength(1);
  status = 404;
  await vi.advanceTimersByTimeAsync(1100);
  expect(asked).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asked).toHaveLength(2);
  await end();
});

test("a stream refused for the count of tabs (503): the list is read, and the stream is asked for again", async () => {
  const { asked, end } = await fresh((url) =>
    url.includes("/live/editing") ? Response.json({ editing: [] }) : new Response(null, { status: 503 }),
  );
  await vi.advanceTimersByTimeAsync(31_000);
  expect(asked.filter((a) => a === "GET /api/v1/live")).toHaveLength(2);
  expect(asked.filter((a) => a === "GET /api/v1/live/editing").length).toBeGreaterThan(2);
  await end();
});

test("the server page without its stream sends nothing: the message waits for the next one", async () => {
  const first = { format: "amem.live/1", conn: "s1", live: true, open: true, editing: [] };
  const body = `event: hello\ndata: ${JSON.stringify(first)}\n\n`;
  const { stream, asked, end } = await fresh((_url, init) =>
    init?.method === "POST" ? new Response(null, { status: 204 }) : new Response(body, { status: 200 }),
  );
  // the stream ended at once: the server has let this tab go
  await vi.waitFor(() => expect(stream.get("c1")).toMatchObject({ hellos: 1, open: false }));
  expect(await stream.room("c1", { type: "room.join" })).toMatchObject({ ok: false, code: "offline" });
  expect(asked.filter((a) => a.startsWith("POST"))).toEqual([]);
  await end();
});

/** The stream of the server page that says hello and stays open. */
const opened = () => {
  const first = {
    format: "amem.live/1",
    conn: "s1",
    live: true,
    open: true,
    editing: [],
    features: ["together"],
  };
  const text = new TextEncoder().encode(`event: hello\ndata: ${JSON.stringify(first)}\n\n`);
  return new Response(new ReadableStream({ start: (c) => c.enqueue(text) }), { status: 200 });
};

test("too many streams (429): asked for again, the old ones of this person end by themselves (read-15 live-road-5)", async () => {
  let full = true;
  const { stream, end } = await fresh((_url, init) =>
    init?.method === "POST" || !full ? opened() : new Response(null, { status: 429 }),
  );
  expect(stream.get("c1")).toBeUndefined();
  full = false;
  await vi.advanceTimersByTimeAsync(1100);
  await vi.waitFor(() => expect(stream.get("c1")).toMatchObject({ open: true }));
  await end();
});

test("the server page: the stream that opens after a 503 is the one that counts (read-15 live-road-4)", async () => {
  let full = true;
  const { stream, end } = await fresh((url) => {
    if (url.includes("/live/editing")) return Response.json({ editing: [{ record: "r1", people: [] }] });
    return full ? new Response(null, { status: 503 }) : opened();
  });
  await vi.waitFor(() => expect(stream.get("c1")).toMatchObject({ open: false }));
  expect(stream.together("c1")).toBe(false);
  full = false;
  await vi.advanceTimersByTimeAsync(31_000);
  await vi.waitFor(() => expect(stream.together("c1")).toBe(true));
  expect(stream.get("c1")).toMatchObject({ open: true, hellos: 1, editing: {} });
  await end();
});

test("the server page: a closed access is said as it is, and another sign-in opens the stream (read-15 live-editor-3)", async () => {
  const first = { format: "amem.live/1", conn: "s1", live: true, open: true, editing: [] };
  const once = `event: hello\ndata: ${JSON.stringify(first)}\n\n`;
  let answer = () => new Response(once, { status: 200 }); // the server ends the stream after the hello
  const { stream, asked, end } = await fresh(() => answer());
  const { auth } = await import("../../api/auth");
  await vi.waitFor(() => expect(stream.get("c1")).toMatchObject({ hellos: 1, open: false }));
  answer = () => new Response(null, { status: 401 });
  await vi.advanceTimersByTimeAsync(1100);
  expect(await stream.room("c1", { type: "room.resume" })).toEqual({ ok: false, status: 401, json: null });
  const before = asked.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asked).toHaveLength(before); // nothing to ask again
  answer = opened;
  auth.set("another", false);
  await vi.waitFor(() => expect(stream.get("c1")).toMatchObject({ hellos: 2, open: true }));
  await end();
  auth.clear();
});
