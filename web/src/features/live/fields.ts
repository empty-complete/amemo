// The fields of a shared text (spec «Сейчас», «Запись общего текста»): all of the record but its live text. Kept
// apart from collab.ts, which brings Yjs with it and is loaded only when a shared text opens.

import { hasText, type LangString } from "../../ui/lang";
import { oneText, ownDescription } from "../../ui/textOf";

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

/** «Сохранить у себя» from the text on the screen: the whole body of the record, and the revision it goes on from. */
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

/** A value changed here and in the room, joined as the server joins two revisions (versions/merge.py). room: what
 * stands for everyone; mine: the same with the own value wherever both changed one place (clash). */
interface Joined<T> {
  room: T;
  mine: T;
  clash: boolean;
}

/** One place: a value taken whole. */
function place<T>(own: T, start: T, room: T): Joined<T> {
  if (same(own, start) || same(own, room)) return { room, mine: room, clash: false };
  if (same(room, start)) return { room: own, mine: own, clash: false };
  return { room, mine: own, clash: true };
}

/** A list whose items go by name: the room's order, then what was added here. */
function byName(
  own: unknown[],
  start: unknown[],
  room: unknown[],
  name: (x: unknown) => string,
  one: (own: unknown[], start: unknown[], room: unknown[]) => Joined<unknown[]>,
): Joined<unknown[]> {
  const of = (l: unknown[], n: string) => l.filter((x) => name(x) === n);
  const out: Joined<unknown[]> = { room: [], mine: [], clash: false };
  for (const n of new Set([...room, ...own].map(name))) {
    const part = one(of(own, n), of(start, n), of(room, n));
    out.room.push(...part.room);
    out.mine.push(...part.mine);
    if (part.clash) out.clash = true;
  }
  return out;
}

type Named = { property?: unknown; qualifiers?: unknown } | null;
const property = (x: unknown) => String((x as Named)?.property);
/** A value of the content is its property with its qualifiers, in any order. */
const measured = (x: unknown) => {
  const at = list((x as Named)?.qualifiers) ?? [];
  return canon([property(x), at.map(canon).sort()]);
};

/** The form has one value of a property, so two people who changed the same one are in dispute, else both values would
 * stand and the next edit would drop one. Several values of a property are a list. */
const mergeProperties = (own: unknown[], start: unknown[], room: unknown[]) =>
  byName(own, start, room, property, (o, s, r) => {
    if (Math.max(o.length, s.length, r.length) < 2) return place(o, s, r);
    const both = mergeList(o, s, r);
    return { room: both, mine: both, clash: false };
  });

/** Fields with a value per language or per name of a register. */
const BY_KEY = new Set([
  "label",
  "summary_plain",
  "retrieval_context",
  "description",
  "body",
  "external_ids",
  "content",
]);
const map = (v: unknown): Record<string, unknown> | null =>
  v == null ? {} : typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** One place for every key; the values of the content one by one. */
function mergeKeys(
  own: Record<string, unknown>,
  start: Record<string, unknown>,
  room: Record<string, unknown>,
  values = false,
): Joined<unknown> {
  const forAll: Record<string, unknown> = {};
  const mine: Record<string, unknown> = {};
  let clash = false;
  for (const key of new Set([...Object.keys(room), ...Object.keys(own)])) {
    const [o, s, r] = [list(own[key]), list(start[key]), list(room[key])];
    const part: Joined<unknown> =
      values && key === "values" && o && s && r
        ? byName(o, s, r, measured, place)
        : place(own[key], start[key], room[key]);
    if (!same(part.room, null)) forAll[key] = part.room;
    if (!same(part.mine, null)) mine[key] = part.mine;
    if (part.clash) clash = true;
  }
  const whole = (x: Record<string, unknown>) => (Object.keys(x).length ? x : null);
  return { room: whole(forAll), mine: whole(mine), clash };
}

/** A field changed here and in the room, place by place; null: it is one place itself. */
function joined(key: string, own: unknown, start: unknown, room: unknown): Joined<unknown> | null {
  const [o, s, r] = [list(own), list(start), list(room)];
  if (o && s && r) {
    if (key === "qualifiers") return mergeProperties(o, s, r);
    const both = mergeList(o, s, r);
    return { room: both, mine: both, clash: false };
  }
  const [a, b, c] = [map(own), map(start), map(room)];
  return BY_KEY.has(key) && a && b && c ? mergeKeys(a, b, c, key === "content") : null;
}

/** The room still has a part of the text in its field description: a server of 0.1.0a19, or a copy of its room. */
export const partAside = (room: Record<string, unknown>) =>
  !ownDescription(room) && hasText(room.description as LangString | null | undefined);

/** The stored record as that room holds it: its live text has the words of description too. */
export const asRoom = (payload: Record<string, unknown>, room: Record<string, unknown>) =>
  partAside(room) ? payload : oneText(payload);

/** The payload without the live text: what the room holds as its fields. */
export function withoutSlot(payload: Record<string, unknown>, slot: string): Record<string, unknown> {
  const out = { ...payload };
  const body = { ...((out.body as Record<string, unknown> | undefined) ?? {}) };
  delete body[slot];
  if (Object.keys(body).length) out.body = body;
  else delete out.body;
  return out;
}

/** The text of a body, or of another field, in one language; "" when there is none. */
export function slotText(
  payload: Record<string, unknown> | null | undefined,
  slot: string,
  field = "body",
): string {
  const text = (payload?.[field] as Record<string, unknown> | null | undefined)?.[slot];
  return typeof text === "string" ? text : "";
}

/** Whether a body has text in any language. One without any has one text only, whatever language it is typed in. */
export function anyText(payload: Record<string, unknown> | null | undefined): boolean {
  return Object.values(payload?.body ?? {}).some((x) => typeof x === "string" && x.trim() !== "");
}

/** What a save sends into the room before the freeze (together-send-2): the fields this person changed since the
 * editor opened (start), compared by value. A list changed here and in the room is merged (tags, sources: both
 * stay). clash: a single value changed here and, otherwise, in the room meanwhile; the save stops and says so. mine:
 * what the own value of such a field is. Of the properties, the values of the content and the languages only those
 * both changed are in a clash, the rest is set. plain: a field the room never takes, changed here only; such a save
 * goes as a plain edit. */
export function fieldPlan(
  own: Record<string, unknown>,
  start: Record<string, unknown>,
  room: Record<string, unknown>,
): { set: Record<string, unknown>; clash: string[]; mine: Record<string, unknown>; plain: string[] } {
  const set: Record<string, unknown> = {};
  const clash: string[] = [];
  const mine: Record<string, unknown> = {};
  const plainKeys: string[] = [];
  for (const key of new Set([...Object.keys(own), ...Object.keys(start)])) {
    if (same(own[key], start[key]) || same(own[key], room[key])) continue;
    if (NOT_SET.has(key) && own[key] === undefined) continue; // an edit leaves ref out: not a change
    if (same(room[key], start[key])) {
      if (NOT_SET.has(key)) plainKeys.push(key);
      else set[key] = own[key] ?? null;
      continue;
    }
    const parts = NOT_SET.has(key) ? null : joined(key, own[key], start[key], room[key]);
    if (parts && !same(parts.room, room[key])) set[key] = parts.room;
    if (parts && !parts.clash) continue;
    mine[key] = parts ? parts.mine : own[key];
    clash.push(key);
  }
  return { set, clash, mine, plain: plainKeys };
}
