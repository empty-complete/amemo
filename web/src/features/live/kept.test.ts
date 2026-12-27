// The unsent shared text on this computer (kept.ts): in the browser at once, then on the own service; a copy goes only
// with its own text, and the one of the browser stays while nobody else has it.
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { server } from "../../mocks/node";
import { findKept, Keeper, type Kept, localKept } from "./kept";

const kept = (over: Partial<Kept> = {}): Kept => ({
  ref: "r",
  room: "R",
  key: "K",
  origin: "O",
  payload: { body: { ru: "строка" } },
  state: "AAA=",
  slot: "ru",
  ...over,
});
const problem = (status: number, code: string) =>
  HttpResponse.json(
    { type: "about:blank", title: "x", status, code },
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** The service: what it was given, and what it answers. */
function service(answer: { put?: () => Response; get?: () => Response } = {}) {
  const put: Kept[] = [];
  const deleted: (string | null)[] = [];
  server.use(
    http.put("*/api/v1/live/drafts/:ref", async ({ request }) => {
      put.push((await request.json()) as Kept);
      return answer.put?.() ?? HttpResponse.json({ ref: "atm:r", saved: "device" });
    }),
    http.get("*/api/v1/live/drafts/:ref", () => answer.get?.() ?? problem(404, "not_found")),
    http.delete("*/api/v1/live/drafts/:ref", ({ request }) => {
      deleted.push(new URL(request.url).searchParams.get("origin"));
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return { put, deleted };
}

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

describe("Keeper", () => {
  it("keeps in the browser at once, and gives the copy to the service", async () => {
    const { put } = service();
    const keeper = new Keeper("r", true);
    expect(keeper.now(() => kept())).toBe(true);
    expect(localKept("r")).toEqual(kept());
    await vi.waitFor(() => expect(put).toEqual([kept()]));
    await vi.waitFor(() => expect(localKept("r")).toBeNull());
  });

  it("a service that refuses, or none: the copy stays in the browser", async () => {
    const { put } = service({ put: () => problem(409, "other_text") });
    new Keeper("r", true).now(() => kept());
    await vi.waitFor(() => expect(put).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(localKept("r")).toEqual(kept());
  });

  it("within a second whatever is typed; before the page goes away at once", () => {
    vi.useFakeTimers();
    const keeper = new Keeper("r", false);
    let text = 1;
    const read = () => kept({ version: text });
    keeper.hurry(read); // nothing waits
    expect(localKept("r")).toBeNull();
    keeper.soon(read);
    text = 2;
    keeper.soon(read);
    vi.advanceTimersByTime(1000);
    expect(localKept("r")?.version).toBe(2);
    text = 3;
    keeper.soon(read);
    keeper.hurry(read);
    expect(localKept("r")?.version).toBe(3);
  });

  it("what another tab wrote is read before it is written over (read-15 live-road-1)", () => {
    const keeper = new Keeper("r", false);
    const seen: (number | null)[] = [];
    const read = (version: number) => (other: Kept | null) => {
      seen.push(other?.version ?? null);
      return kept({ version });
    };
    keeper.now(read(1));
    keeper.now(read(2)); // the copy there is its own
    window.localStorage.setItem("amemo.live.kept:r", JSON.stringify(kept({ version: 9 })));
    expect(keeper.other()?.version).toBe(9);
    keeper.now(read(3));
    expect(seen).toEqual([null, null, 9]);
    expect(localKept("r")?.version).toBe(3);
    expect(keeper.other()).toBeNull();
  });

  it("a copy of another text, kept by another tab, is laid aside, not written over (read-16 live-browser-2)", async () => {
    window.localStorage.setItem("amemo.live.kept:r", JSON.stringify(kept({ origin: "O1" })));
    const keeper = new Keeper("r", false);
    expect(keeper.now(() => kept({ origin: "O2" }))).toBe(true);
    expect(keeper.now(() => kept({ origin: "O2", version: 2 }))).toBe(true);
    expect(await findKept("r", false, undefined)).toEqual(kept({ origin: "O2", version: 2 }));
    await keeper.drop("O2");
    expect(await findKept("r", false, undefined)).toEqual(kept({ origin: "O1" }));
    await keeper.drop("O1");
    expect(await findKept("r", false, undefined)).toBeNull();
  });

  it("deletes the copy of its own text only", async () => {
    const { deleted } = service();
    const keeper = new Keeper("r", true);
    window.localStorage.setItem("amemo.live.kept:r", JSON.stringify(kept({ origin: "other" })));
    await keeper.drop("O");
    expect(deleted).toEqual(["O"]);
    expect(localKept("r")?.origin).toBe("other");
    await keeper.drop("other");
    expect(localKept("r")).toBeNull();
  });
});

describe("findKept", () => {
  const here = (copy: Kept) => window.localStorage.setItem("amemo.live.kept:r", JSON.stringify(copy));

  it("the service takes the copy of the browser first, and says what is unsent", async () => {
    here(kept());
    const { put } = service({ get: () => HttpResponse.json(kept({ version: 7 })) });
    expect(await findKept("r", true, undefined)).toMatchObject({ version: 7 });
    expect(put).toHaveLength(1);
    expect(localKept("r")).toBeNull();
  });

  it("the service keeps one text of a record: a copy that lies aside waits here (read-17 live-browser-2)", async () => {
    here(kept({ origin: "O2" }));
    window.localStorage.setItem("amemo.live.kept:r:O1", JSON.stringify(kept({ origin: "O1" })));
    let there: Kept | null = kept({ origin: "O2" });
    const { put } = service({ get: () => (there ? HttpResponse.json(there) : problem(404, "not_found")) });
    expect((await findKept("r", true, undefined))?.origin).toBe("O2");
    expect((await findKept("r", true, undefined))?.origin).toBe("O2");
    expect(put.map((k) => k.origin)).toEqual(["O2"]); // O1 would stand in the place of O2 there
    there = null; // O2 is written or deleted
    await findKept("r", true, undefined);
    expect(put.map((k) => k.origin)).toEqual(["O2", "O1"]);
  });

  it("no service: the copy of the browser, until the record holds its text", async () => {
    here(kept());
    expect(await findKept("r", false, { body: { ru: "старое" } })).toEqual(kept());
    expect(await findKept("r", false, { body: { ru: "строка" } })).toBeNull();
    expect(localKept("r")).toBeNull();
  });

  it("the service away: the copy of the browser is offered", async () => {
    here(kept());
    service({ put: () => problem(503, "unavailable"), get: () => problem(503, "unavailable") });
    expect(await findKept("r", true, undefined)).toEqual(kept());
  });
});
