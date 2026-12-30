// A window that outlived a restart of the service (renew.ts): one new cookie for every request that waits for
// it, one repeat with the same body, and nothing goes by itself to another person or another base.
import { act, renderHook } from "@testing-library/react";
import fixture from "../mocks/fixtures/session.json";
import { KeptRequest, onRenewed, ownFetch, useOutdated } from "./renew";
import type { components } from "./schema";

type Session = components["schemas"]["Session"];
const own = { ...fixture, local: true } as Session;
const SESSION = `${location.origin}/api/v1/session`;
const SUBMIT = `${location.origin}/api/v1/submit`;
const post = (body: string, headers: Record<string, string> = {}) => ({ method: "POST", body, headers });

const json = (body: object, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": status < 400 ? "application/json" : "application/problem+json", ...headers },
  });

/** The service after a restart: it knows the window again after a GET /session. stays: the browser keeps the
 * cookie; who: whom /session names. */
function restarted({ who = own, code = "session_old", stays = true, more = {} as object } = {}) {
  const seen = { sessions: 0, refused: 0, taken: [] as string[] };
  let knows = false;
  vi.stubGlobal("fetch", async (input: string | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.url;
    const known = knows; // as the request came
    const body = typeof input === "string" ? String(init?.body ?? "") : await input.text();
    if (url.endsWith("/session")) {
      seen.sessions++;
      knows = stays;
      return json(who);
    }
    if (url.endsWith("/records"))
      return json({ as: known ? "person" : "model" }, 200, known ? {} : { "x-amemo-session": "old" });
    if (known) {
      seen.taken.push(body);
      return json({ complete: true });
    }
    seen.refused++;
    return json({ type: "about:blank", title: "x", status: 403, code, ...more }, 403);
  });
  return seen;
}

/** What the page knows from before the restart. */
async function opened(who: Session) {
  vi.stubGlobal("fetch", async () => json(who));
  await ownFetch(SESSION);
}

beforeEach(() => opened(own));
afterEach(() => vi.unstubAllGlobals());

test("several requests wait for one new cookie, and each goes once more with its whole body", async () => {
  const seen = restarted();
  const answers = await Promise.all([
    ownFetch(new Request(SUBMIT, post("one"))),
    ownFetch(new Request(SUBMIT, post("two"))),
    ownFetch(SUBMIT, post("three")),
  ]);
  expect(answers.map((r) => r.status)).toEqual([200, 200, 200]);
  expect(seen).toMatchObject({ sessions: 1, refused: 3 });
  expect(seen.taken.sort()).toEqual(["one", "three", "two"]);
});

test("a request of the client goes itself, and once more with the same body and headers", async () => {
  const seen = restarted();
  const request = new KeptRequest(SUBMIT, post("typed", { "Accept-Language": "ru" }));
  const copied = vi.spyOn(request, "clone");
  request.headers.set("Accept-Language", "en");
  const service = vi.spyOn(globalThis, "fetch");
  expect((await ownFetch(request)).status).toBe(200);
  expect(copied).not.toHaveBeenCalled();
  expect(seen).toEqual({ sessions: 1, refused: 1, taken: ["typed"] });
  const [first, , second] = service.mock.calls.map(([input]) => input as Request);
  expect(first).toBe(request);
  expect(second?.method).toBe("POST");
  expect(second?.headers.get("Accept-Language")).toBe("en");
});

test("cancellation up to the moment of renewal prevents even dispatching the retry", async () => {
  const seen = restarted();
  const attempt = new AbortController();
  const options = { ...post("cancelled"), signal: attempt.signal };
  onTestFinished(onRenewed(() => attempt.abort()));
  // The transport takes even an aborted request. Only the other caller may send again.
  await Promise.all([
    expect(ownFetch(new KeptRequest(SUBMIT, options))).rejects.toMatchObject({ name: "AbortError" }),
    expect(ownFetch(SUBMIT, options)).rejects.toMatchObject({ name: "AbortError" }),
    expect(ownFetch(SUBMIT, post("other"))).resolves.toMatchObject({ status: 200 }),
  ]);
  expect(seen).toEqual({ sessions: 1, refused: 3, taken: ["other"] });
});

test("the page asks for /session by itself meanwhile: no second one is sent", async () => {
  const seen = restarted();
  const [answer] = await Promise.all([ownFetch(SUBMIT, post("typed")), ownFetch(SESSION)]);
  expect(answer.status).toBe(200);
  expect(seen).toEqual({ sessions: 1, refused: 1, taken: ["typed"] });
});

test("a cookie that does not stay: one repeat, then «this window is out of date», no circle", async () => {
  const { result } = renderHook(() => useOutdated());
  const seen = restarted({ code: "person_required", stays: false });
  const answer = await act(() => ownFetch(SUBMIT, post("typed")));
  expect(answer.status).toBe(403);
  expect(await answer.json()).toMatchObject({ code: "session_old" });
  expect(seen).toEqual({ sessions: 1, refused: 2, taken: [] });
  expect(result.current).toBe(true);
  // the next one that goes through takes the words away
  restarted();
  await act(() => ownFetch(SUBMIT, post("again")));
  expect(result.current).toBe(false);
});

test.each<[string, Partial<Session>]>([
  ["person", { agent: "person:boris" }],
  ["base", { base: "0193b000-0000-7000-8000-000000000002" }],
])("another %s than the page knew: nothing is sent again, and the page is told", async (_, other) => {
  const { result } = renderHook(() => useOutdated());
  const told = vi.fn();
  const stop = onRenewed(told);
  const who = { ...own, ...other };
  const seen = restarted({ who });
  const answer = await act(() => ownFetch(SUBMIT, post("typed")));
  expect(await answer.json()).toMatchObject({ code: "session_old" });
  expect(seen).toEqual({ sessions: 1, refused: 1, taken: [] });
  expect(told).toHaveBeenCalledWith(who);
  stop();
  // the cookie is good now, but what stands in this window is of before
  await act(() => ownFetch(SESSION));
  await act(() => ownFetch(SUBMIT, post("next")));
  expect(seen.taken).toEqual(["next"]);
  expect(result.current).toBe(true);
});

test("the words stay while the cookie is old, and go with the first request that passes", async () => {
  const { result } = renderHook(() => useOutdated());
  const read = () => act(() => ownFetch(`${location.origin}/api/v1/records`));
  restarted({ stays: false });
  await act(() => ownFetch(SUBMIT, post("typed")));
  await read();
  expect(result.current).toBe(true);
  // the page asks /session by itself, and this cookie stays
  const seen = restarted();
  await act(() => ownFetch(SESSION));
  expect(result.current).toBe(true);
  await read();
  expect(result.current).toBe(false);
  expect(seen).toEqual({ sessions: 1, refused: 0, taken: [] });
});

test("a read answered as to a program is asked again as the person", async () => {
  const seen = restarted();
  expect(await (await ownFetch(`${location.origin}/api/v1/records`)).json()).toEqual({ as: "person" });
  expect(seen.sessions).toBe(1);
});

test("a token, a role and a server of a team are left alone; a missing right keeps its words", async () => {
  const alone = { sessions: 0, refused: 1, taken: [] };
  let seen = restarted();
  await ownFetch(SUBMIT, post("typed", { Authorization: "Bearer t" }));
  expect(seen).toEqual(alone);
  for (const what of [
    { code: "forbidden", more: { reason: "role" } },
    { code: "person_required", more: { server: "team" } },
  ]) {
    seen = restarted(what);
    await ownFetch(SUBMIT, post("typed"));
    expect(seen).toEqual(alone);
  }
  seen = restarted({ code: "forbidden", stays: false });
  expect(await (await ownFetch(SUBMIT, post("typed"))).json()).toMatchObject({ code: "forbidden" });
  expect(seen).toMatchObject({ sessions: 1, refused: 2 });
  // the page of a member or of a shared service: there is no cookie to renew
  await opened({ ...own, local: false, role: "member" });
  seen = restarted({ code: "person_required" });
  await ownFetch(SUBMIT, post("typed"));
  expect(seen).toEqual(alone);
});
