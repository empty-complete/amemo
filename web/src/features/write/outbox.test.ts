import { QueryClient } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { problem } from "../../mocks/documents";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { drainOutbox, noteBatch } from "./outbox";
import { captureScope, newQuickDraft, readQuickDrafts, storeQuickDraft } from "./quickDrafts";

const scope = captureScope(session);
const outbox = { crystal: "0193b7c2-0000-7000-8000-00000000c001", folder: "Наблюдения", markKind: "person" };
const queued = {
  ...newQuickDraft(null, "en"),
  text: "A note",
  delivery: "queued" as const,
  homeScope: scope,
  outbox,
};

afterEach(() => localStorage.clear());

test("a queued public copy keeps its destination and never takes private text or files", async () => {
  const posts: unknown[] = [];
  const moves: unknown[] = [];
  const text = "Wind <private>hidden [[secret]]</private>at noon";
  const file = { id: "local", name: "local.txt", size: 1, type: "text/plain", role: "attachment" as const };
  const hidden = { ...queued, text: "...<private>hidden</private>", files: [file] };
  expect(JSON.stringify(noteBatch(hidden, { tags: [], about: [], links: [] }))).not.toContain(file.name);
  storeQuickDraft({ ...queued, text, files: [file] });
  storeQuickDraft({ ...newQuickDraft(null), text: "Still typing", homeScope: scope });
  server.use(
    http.post("/api/v1/submit", async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json({
        changeset_id: "c",
        complete: true,
        records: [{ ref: "atm:new" }],
        queued: [],
        report: {},
      });
    }),
    http.post("/api/v1/records/move", async ({ request }) => {
      moves.push(await request.json());
      return HttpResponse.json({ moved: [], count: 0 });
    }),
  );
  const client = new QueryClient();
  await drainOutbox(client, scope);
  await drainOutbox(client, scope);
  expect(posts).toMatchObject([
    { crystal: outbox.crystal, proposals: [{ payload: { body: { en: "Wind at noon" } } }] },
  ]);
  expect(JSON.stringify(posts)).not.toMatch(/hidden|secret|local.txt/);
  expect(moves).toEqual([{ refs: ["atm:new"], folder: outbox.folder, create: false }]);
  const kept = expect.objectContaining({ text, files: [file], delivery: "published" });
  expect(readQuickDrafts()).toContainEqual(kept);
});

test("another page holding the outbox lock keeps this page from sending", async () => {
  storeQuickDraft(queued);
  const old = Object.getOwnPropertyDescriptor(navigator, "locks");
  const request = vi.fn((_name: string, _options: unknown, visit: (lock: null) => Promise<void>) =>
    visit(null),
  );
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
  try {
    await drainOutbox(new QueryClient(), scope);
    expect(request).toHaveBeenCalledWith("amemo.outbox", { ifAvailable: true }, expect.any(Function));
    expect(readQuickDrafts()[0]?.delivery).toBe("queued");
  } finally {
    if (old) Object.defineProperty(navigator, "locks", old);
    else Reflect.deleteProperty(navigator, "locks");
  }
});

test("a changed login sends nothing, a refusal returns the thought to drafts only once", async () => {
  storeQuickDraft(queued);
  const client = new QueryClient();
  let attempts = 0;
  server.use(
    http.get("/api/v1/session", () => HttpResponse.json({ ...session, agent: "person:other" }), {
      once: true,
    }),
    http.post("/api/v1/submit", () => {
      attempts++;
      return HttpResponse.json(
        { type: "about:blank", title: "Rejected", code: "check_rejected", status: 422 },
        { status: 422, headers: { "content-type": "application/problem+json" } },
      );
    }),
  );
  await drainOutbox(client, scope);
  expect(attempts).toBe(0);
  expect(readQuickDrafts()[0]?.delivery).toBe("queued");
  await drainOutbox(client, scope);
  await drainOutbox(client, scope);
  expect(attempts).toBe(1);
  expect(readQuickDrafts()[0]).toMatchObject({ text: queued.text, refused: true });
  expect(readQuickDrafts()[0]?.delivery).toBeUndefined();
});

test("a window out of date keeps the thought in the queue: it goes after a new load", async () => {
  storeQuickDraft(queued);
  server.use(http.post("/api/v1/submit", () => problem(403, "session_old")));
  await drainOutbox(new QueryClient(), scope);
  expect(readQuickDrafts()[0]).toMatchObject({ text: queued.text, delivery: "queued" });
  expect(readQuickDrafts()[0]?.refused).toBeUndefined();
});
