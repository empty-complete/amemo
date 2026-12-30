// The unsent shared text on this computer (spec «Сейчас», «Черновик и разрывы»). It is written in this browser at
// once, so that a closed tab loses no letter, and then goes to the own service (/api/v1/live/drafts/{ref}), which
// joins it with the copy it has. The server page has no such service: the copy stays in the browser.
//
// The copy holds the whole document: brought back into the room it adds each letter once, however old it is.
import { api } from "../../api/client";
import { ApiError } from "../../api/errors";
import { same } from "./fields";

const EVERY = 1000; // ms: the copy follows the text this often
const KEY = (record: string) => `amemo.live.kept:${record}`;
/** Where a copy of another text of the record lies aside: the browser has one place for the text written now. */
const ASIDE = (record: string, origin: string | null) => `${KEY(record)}:${origin ?? ""}`;

/** The kept copy of a shared text (GET/PUT/DELETE /api/v1/live/drafts/{ref}). */
export interface Kept {
  ref: string;
  crystal?: string | null;
  room: string;
  key: string;
  /** The lineage of the document: the server takes it back only into a room of the same one. */
  origin?: string | null;
  /** The revision the text is based on. */
  base?: { id: string; n: number | null } | null;
  /** The record with this text: to read, to copy, and to see that it is written already. */
  payload: Record<string, unknown>;
  /** The whole Yjs document, base64. */
  state: string;
  /** The text the server is known to have, when something here is unsent. */
  synced?: string | null;
  slot?: string | null;
  version?: number | null;
  dirty?: boolean | null;
  left?: unknown[] | null;
  at?: string | null;
}

function isKept(v: unknown): v is Kept {
  const k = v as Partial<Kept> | null;
  return (
    !!k &&
    typeof k === "object" &&
    typeof k.state === "string" &&
    typeof k.room === "string" &&
    typeof k.key === "string" &&
    !!k.payload &&
    typeof k.payload === "object"
  );
}

/** The copy in this browser. */
export function localKept(record: string): Kept | null {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(KEY(record)) ?? "null");
    return isKept(v) ? v : null;
  } catch {
    return null; // no storage in this browser, or a copy that cannot be read
  }
}

/** The copies that lie aside, each of another text of the record. */
function asideKept(record: string): Kept[] {
  try {
    const store = window.localStorage;
    const keys = Array.from({ length: store.length }, (_, i) => store.key(i) ?? "");
    const all = keys.filter((k) => k.startsWith(`${KEY(record)}:`)).sort();
    return all.map((k) => JSON.parse(store.getItem(k) ?? "null") as unknown).filter(isKept);
  } catch {
    return [];
  }
}

/** A copy of a text of this record lies in this browser. */
export const keptHere = (record: string): boolean => !!localKept(record) || asideKept(record).length > 0;

/** false: no storage here, or it is full. An older copy stays then: its letters are still right. */
function keepLocal(key: string, text: string): boolean {
  try {
    window.localStorage.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

/** Only this very copy (text), or the one of this lineage: another one is another text. */
function dropLocal(record: string, which: { text: string } | { origin: string | null }) {
  try {
    if ("origin" in which) window.localStorage.removeItem(ASIDE(record, which.origin));
    const there = window.localStorage.getItem(KEY(record));
    if (there === null) return;
    if ("text" in which ? there === which.text : (localKept(record)?.origin ?? null) === which.origin)
      window.localStorage.removeItem(KEY(record));
  } catch {
    // no storage in this browser
  }
}

const at = (record: string) => ({ path: { ref: record } });

/** Gives the copy to keep. other: what another tab of this browser wrote over the last one of this tab; it is taken
 * in first, as the browser has one place for a record. */
export type Read = (other: Kept | null) => Kept | null;

/** Keeps the copy of one record: in this browser at once, then on the own service, one request at a time. */
export class Keeper {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last: string | null = null;
  private queued = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    readonly record: string,
    readonly service: boolean,
  ) {}

  /** Within a second, however fast the text changes. */
  soon(read: Read) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.now(read);
    }, EVERY);
  }

  /** What waits is kept at once: the page goes away. */
  hurry(read: Read) {
    if (this.timer) this.now(read);
  }

  /** At once. false: this browser has no copy, only the service gets one. A copy of another text of this record, kept
   * by another tab, is laid aside and never written over (read-16 live-browser-2). */
  now(read: Read): boolean {
    const other = this.other();
    const kept = read(other);
    this.stop();
    if (!kept) return true;
    const text = JSON.stringify(kept);
    this.last = text;
    const from = other?.origin ?? null;
    const free =
      !other || from === (kept.origin ?? null) || keepLocal(ASIDE(this.record, from), JSON.stringify(other));
    const here = free && keepLocal(KEY(this.record), text);
    if (this.service) this.send();
    return here;
  }

  /** The copy of this browser, when this tab did not write it. */
  other(): Kept | null {
    try {
      if (window.localStorage.getItem(KEY(this.record)) === this.last) return null;
    } catch {
      return null; // no storage in this browser
    }
    return localKept(this.record);
  }

  /** The copies in this browser of the text of that lineage which this tab did not write. */
  others(origin: string | null): Kept[] {
    const all = [this.other(), ...asideKept(this.record)];
    return all.filter((k): k is Kept => !!k && (k.origin ?? null) === origin);
  }

  /** The text is written, or the person deleted it. */
  drop(origin: string | null): Promise<void> {
    this.stop();
    this.last = null;
    dropLocal(this.record, { origin });
    if (this.service)
      this.chain = this.chain.then(async () => {
        await api
          .DELETE("/live/drafts/{ref}", {
            params: { ...at(this.record), query: origin ? { origin } : {} },
          })
          .catch(() => undefined);
      });
    return this.chain;
  }

  private stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private send() {
    if (this.queued) return;
    this.queued = true;
    this.chain = this.chain.then(async () => {
      this.queued = false;
      const text = this.last;
      if (text !== null && (await put(this.record, text))) dropLocal(this.record, { text });
    });
  }
}

/** true: the own service has it now. */
async function put(record: string, text: string): Promise<boolean> {
  try {
    await api.PUT("/live/drafts/{ref}", { params: at(record), body: JSON.parse(text) as never });
    return true;
  } catch {
    return false; // no service, a private mark, the length, another unsent text of this record: the copy stays here
  }
}

/** The text of that room lies elsewhere by now, whole: its copies go, in this browser and with the own service. */
export async function forgetRoom(ref: string, room: string, service: boolean) {
  const record = ref.replace(/^(atm|ent):/, "");
  const first = localKept(record);
  for (const copy of [...(first ? [first] : []), ...asideKept(record)])
    if (copy.room === room) dropLocal(record, { origin: copy.origin ?? null });
  if (service) await api.DELETE("/live/drafts/{ref}", { params: at(ref) });
}

/** The copy to offer when the editor opens. The service joins the one of this browser with its own and says whether
 * it is written already; without a service the browser's copy is offered unless the record holds it. One that lies
 * aside comes after the others: the service keeps one text of a record, so it goes there only when there is none. */
export async function findKept(
  record: string,
  service: boolean,
  current: Record<string, unknown> | undefined,
): Promise<Kept | null> {
  const first = localKept(record);
  const here = [...(first ? [first] : []), ...asideKept(record)];
  if (!service) {
    for (const copy of here) {
      if (!current || !same(copy.payload, current)) return copy;
      dropLocal(record, { origin: copy.origin ?? null });
    }
    return null;
  }
  if (first && (await put(record, JSON.stringify(first)))) {
    dropLocal(record, { origin: first.origin ?? null });
  }
  let there = await onService(record);
  const [aside] = asideKept(record);
  if (there === "none" && aside && (await put(record, JSON.stringify(aside)))) {
    dropLocal(record, { origin: aside.origin ?? null });
    there = await onService(record);
  }
  return typeof there === "string" ? (localKept(record) ?? asideKept(record)[0] ?? null) : there;
}

/** The copy the own service keeps. none: it keeps nothing, or that text is written already; unknown: no answer. */
async function onService(record: string): Promise<Kept | "none" | "unknown"> {
  try {
    const { data } = await api.GET("/live/drafts/{ref}", { params: at(record) });
    return isKept(data) ? data : "none";
  } catch (e) {
    return e instanceof ApiError && e.status === 404 ? "none" : "unknown";
  }
}
