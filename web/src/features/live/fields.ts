// The fields of a shared text (spec «Сейчас», «Запись общего текста»): all of the record but its live text. Kept
// apart from collab.ts, which brings Yjs with it and is loaded only when a shared text opens.

/** Fields the room never takes by room.set: a change of one is saved as a plain edit. */
const NOT_SET = new Set(["kind", "scope", "ref", "key", "provenance", "confidence"]);
/** A field one press can set for the room; the bibliography is three fields of the body, never set as one. */
export const canSet = (field: string) => !NOT_SET.has(field) && field !== "bib";
/** A field of the form that lives in the room: the live text has its own way, the rest is never set there. */
export const inRoom = (field: string) => !NOT_SET.has(field) && field !== "body";

/** A value that did not go into the shared text («Не вошло»). */
export interface LeftOut {
  field: string;
  revision?: number | null;
  /** The person's uid, and the name to show. */
  by?: string | null;
  name?: string | null;
  /** Absent: a server that does not send it. null: the other one has nothing there. */
  value?: unknown;
  /** The value of the person at this screen, which nobody else sees. */
  mine?: boolean;
}

/** «Своя версия» from the text on the screen: the whole body of the record, and the revision it goes on from. */
export interface OwnText {
  payload: Record<string, unknown>;
  base: string | null;
}
/** The same as it stands when it is asked for. */
export type OwnTextNow = () => Promise<OwnText | null>;

/** A value as it means, not as it is spelled: keys in order, empty values (null, "", []) as absent. The editor
 * builds a source with its keys in another order and with selectors: [] (proposal.ts); the room keeps the jsonb. */
function plain(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const x = plain((v as Record<string, unknown>)[k]);
      if (x == null || x === "" || (Array.isArray(x) && !x.length)) continue;
      out[k] = x;
    }
    return out;
  }
  return v === "" || (Array.isArray(v) && !v.length) ? null : v;
}
const canon = (v: unknown) => JSON.stringify(plain(v) ?? null);
export const same = (a: unknown, b: unknown) => canon(a) === canon(b);
const list = (v: unknown): unknown[] | null => (v == null ? [] : Array.isArray(v) ? v : null);

/** A list changed here and in the room: the room's items, without those removed here, with those added here. */
function mergeList(own: unknown[], start: unknown[], room: unknown[]): unknown[] {
  const keys = (l: unknown[]) => new Set(l.map(canon));
  const was = keys(start);
  const now = keys(own);
  const removed = new Set([...was].filter((k) => !now.has(k)));
  const kept = room.filter((x) => !removed.has(canon(x)));
  const there = keys(kept);
  return [...kept, ...own.filter((x) => !was.has(canon(x)) && !there.has(canon(x)))];
}

/** The payload without the live text: what the room holds as its fields. */
export function withoutSlot(payload: Record<string, unknown>, slot: string): Record<string, unknown> {
  const out = { ...payload };
  const body = { ...((out.body as Record<string, unknown> | undefined) ?? {}) };
  delete body[slot];
  if (Object.keys(body).length) out.body = body;
  else delete out.body;
  return out;
}

/** The text of a body in one language; "" when there is none. */
export function slotText(payload: Record<string, unknown> | null | undefined, slot: string): string {
  const text = (payload?.body as Record<string, unknown> | null | undefined)?.[slot];
  return typeof text === "string" ? text : "";
}

/** Whether a body has text in any language. One without any has one text only, whatever language it is typed in. */
export function anyText(payload: Record<string, unknown> | null | undefined): boolean {
  return Object.values(payload?.body ?? {}).some((x) => typeof x === "string" && x.trim() !== "");
}

/** What a save sends into the room before the freeze (together-send-2): the fields this person changed since the
 * editor opened (start), compared by value. A list changed here and in the room is merged (tags, sources: both
 * stay). clash: a single value changed here and, otherwise, in the room meanwhile; the save stops and says so.
 * plain: a field the room never takes, changed here only; such a save goes as a plain edit. */
export function fieldPlan(
  own: Record<string, unknown>,
  start: Record<string, unknown>,
  room: Record<string, unknown>,
): { set: Record<string, unknown>; clash: string[]; plain: string[] } {
  const set: Record<string, unknown> = {};
  const clash: string[] = [];
  const plainKeys: string[] = [];
  for (const key of new Set([...Object.keys(own), ...Object.keys(start)])) {
    if (same(own[key], start[key]) || same(own[key], room[key])) continue;
    if (NOT_SET.has(key) && own[key] === undefined) continue; // an edit leaves ref out: not a change
    if (same(room[key], start[key])) {
      if (NOT_SET.has(key)) plainKeys.push(key);
      else set[key] = own[key] ?? null;
      continue;
    }
    const [o, s, r] = [list(own[key]), list(start[key]), list(room[key])];
    if (!NOT_SET.has(key) && o && s && r) {
      const merged = mergeList(o, s, r);
      if (!same(merged, r)) set[key] = merged;
    } else clash.push(key);
  }
  return { set, clash, plain: plainKeys };
}
