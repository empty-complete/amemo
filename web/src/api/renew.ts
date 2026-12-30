// A window lives longer than one start of the service. The secret of the cookie is new on every start
// (amemo/service/session.py), and another amemo of this computer puts its own cookie in the same place. The
// service refuses a write of such a window (403 session_old) and answers a read as to a program
// (X-Amemo-Session: old). Here the page takes a new cookie by GET /session and repeats the request once.
// A request with a token goes as it is: a team server and a shared service know no cookie.
import { useSyncExternalStore } from "react";
import type { components } from "./schema";

type Session = components["schemas"]["Session"];
type Renewed = { session: Session } | { refused: Response };
type Outdated = { who: Session; at: number } | null;

const SESSION = `${typeof location === "undefined" ? "http://localhost" : location.origin}/api/v1/session`;

/** Who signed in and to which base, as the page last heard it. */
let known: Session | null = null;
/** How many times /session answered: a request refused meanwhile is repeated without one more renewal. */
let heard = 0;
let renewing: Promise<Renewed> | null = null;
/** A new cookie did not help this window: whose it was, and how many times /session had answered by then. */
let outdated: Outdated = null;
const watchers = new Set<() => void>();
const listeners = new Set<(session: Session) => void>();

/** The page belongs to the person of its own local service. */
const isOwn = (s: Session) => !!s.local && s.agent.startsWith("person:") && !s.role;
const same = (a: Session, b: Session) => a.agent === b.agent && a.base === b.base;

/** The page took a new cookie by itself: who it belongs to now. */
export function onRenewed(tell: (session: Session) => void): () => void {
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
  };
}

function setOutdated(value: Outdated) {
  const told = !!outdated !== !!value;
  outdated = value;
  if (told) for (const w of watchers) w();
}

/** A request went through for this person: the window is well again. After a change of the person or the base it is
 * not: what stands in it is of before. */
function wentThrough(who: Session | null) {
  if (outdated && who && same(who, outdated.who)) setOutdated(null);
}

const watch = (fn: () => void) => {
  watchers.add(fn);
  return () => {
    watchers.delete(fn);
  };
};

/** A new cookie did not help, and no request has gone through since: a new load of the page is what helps. */
export const useOutdated = () =>
  useSyncExternalStore(
    watch,
    () => !!outdated,
    () => false,
  );

async function problem(res: Response): Promise<Record<string, unknown> | null> {
  if (!(res.headers.get("content-type") ?? "").includes("json")) return null;
  try {
    return (await res.clone().json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const REFUSED = ["session_old", "person_required", "forbidden"];

/** Why the service did not take the request for the person's: the code of the refusal, «read» for a read
 * answered as to a program, null when there is nothing to renew. A role, a closed connection (reason) and
 * a refusal of another server (server) are a missing right. */
async function refusal(res: Response): Promise<string | null> {
  const p = res.status === 403 ? await problem(res) : null;
  if (p && REFUSED.includes(String(p.code)) && !p.reason && !p.server) return String(p.code);
  return res.headers.get("x-amemo-session") === "old" ? "read" : null;
}

/** The answer of GET /session: with it the page has the cookie of this start. */
async function hear(going: Promise<Response>): Promise<Renewed> {
  const res = (await going).clone();
  if (!res.ok) return { refused: res };
  known = (await res.json()) as Session;
  heard++;
  return { session: known };
}

/** One GET /session for all requests that wait for it: the one the page itself sends now, or one of our own. */
function renew(going?: Promise<Response>): Promise<Renewed> {
  if (renewing && !going) return renewing;
  const sent = going ?? globalThis.fetch(SESSION, { credentials: "same-origin", cache: "no-store" });
  const mine: Promise<Renewed> = hear(sent).finally(() => {
    if (renewing === mine) renewing = null;
  });
  renewing = mine;
  return mine;
}

/** The refusal the screen shows as «this window is out of date», whatever word the service had for it. */
async function outOfDate(res: Response, who: Session): Promise<Response> {
  setOutdated({ who: outdated?.who ?? who, at: heard });
  const body = JSON.stringify({ ...(await problem(res)), code: "session_old" });
  return new Response(body, { status: res.status, headers: { "Content-Type": "application/problem+json" } });
}

const hasToken = (input: string | Request, init?: RequestInit) =>
  (input instanceof Request ? input.headers : new Headers(init?.headers)).has("Authorization");

/** A request that remembers what it was made of, so that it can go once more. */
export class KeptRequest extends Request {
  readonly made?: RequestInit;
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(input, init);
    this.made = init;
  }
}

/** The same request for a second try, taken before the first one goes: its body is read once. A copy (clone) turns
 * the body of the first one into a stream, which the browser sends in another way: only a request of somebody else
 * is copied. */
function another(input: string | Request): () => string | Request {
  if (!(input instanceof Request)) return () => input;
  const made = input instanceof KeptRequest ? input.made : undefined;
  if (made && (made.body == null || typeof made.body === "string"))
    return () => new Request(input.url, { ...made, headers: input.headers });
  const copy = input.clone();
  return () => copy;
}

/** fetch of the page to its own service: a request that met an old cookie goes once more with a new one. */
export async function ownFetch(input: string | Request, init?: RequestInit): Promise<Response> {
  const send = (what: string | Request) => (init ? globalThis.fetch(what, init) : globalThis.fetch(what));
  if (hasToken(input, init)) return send(input);
  if ((input instanceof Request ? input.url : input) === SESSION) {
    const going = send(input);
    await renew(going).catch(() => {});
    return going;
  }
  const again = another(input);
  const was = known;
  const before = heard;
  const first = await send(input);
  const code = await refusal(first);
  // the page asked /session by itself meanwhile, and its cookie holds
  if (!code && first.ok && outdated && before > outdated.at) wentThrough(was);
  if (!code || (code !== "session_old" && was && !isOwn(was))) return first;
  // a read answered to a program and a missing right are answers of their own when the renewal fails
  const stands = code === "read" || code === "forbidden";
  let now: Renewed;
  try {
    now = heard > before && known ? { session: known } : await renew();
  } catch (e) {
    if (stands) return first;
    throw e;
  }
  if ("refused" in now) return stands ? first : now.refused.clone();
  const { session } = now;
  for (const tell of listeners) tell(session);
  if (!isOwn(session)) return first;
  // another person or another base than the page knew: nothing of this page goes there by itself
  if (was && !same(was, session)) return code === "read" ? first : outOfDate(first, was);
  first.body?.cancel().catch(() => {});
  // The renewal is shared, but this caller may have cancelled while it was waiting.
  const retry = again();
  const signal = init?.signal === undefined && retry instanceof Request ? retry.signal : init?.signal;
  signal?.throwIfAborted();
  const second = await send(retry);
  const left = await refusal(second);
  if (left === "session_old" || left === "person_required") return outOfDate(second, session);
  // a read still answered as to a program («read») says that the cookie does not hold
  if (!left) wentThrough(session);
  return second;
}
