// Пословное сравнение ревизий: LCS по словам (знаки препинания — отдельные токены, пробелы сохраняются).
import { LANGS, type Lang, type LangString } from "../../ui/lang";

export type Op = "same" | "del" | "add";
export interface Piece {
  text: string;
  op: Op;
}

const tokens = (s: string) => s.match(/\s+|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? [];

export function wordDiff(a: string, b: string): Piece[] {
  const x = tokens(a);
  const y = tokens(b);
  // Long notes usually share most of their words. Trim both ends before allocating the LCS matrix.
  let start = 0;
  let endA = x.length;
  let endB = y.length;
  while (start < endA && start < endB && x[start] === y[start]) start++;
  while (endA > start && endB > start && x[endA - 1] === y[endB - 1]) {
    endA--;
    endB--;
  }
  const old = x.slice(start, endA);
  const next = y.slice(start, endB);
  const n = old.length;
  const m = next.length;
  const out: Piece[] = [];
  const push = (text: string, op: Op) => {
    const last = out[out.length - 1];
    if (last && last.op === op) last.text += text;
    else out.push({ text, op });
  };
  if (start) push(x.slice(0, start).join(""), "same");
  // For two entirely different long passages, showing the replaced blocks keeps the browser responsive.
  if (!n || !m || (n + 1) * (m + 1) > 400_000) {
    if (n) push(old.join(""), "del");
    if (m) push(next.join(""), "add");
  } else {
    const stride = m + 1;
    const table = new Uint32Array((n + 1) * stride);
    const at = (i: number, j: number) => table[i * stride + j] ?? 0;
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        table[i * stride + j] =
          old[i] === next[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (old[i] === next[j]) {
        push(old[i++] as string, "same");
        j++;
      } else if (at(i + 1, j) >= at(i, j + 1)) push(old[i++] as string, "del");
      else push(next[j++] as string, "add");
    }
    while (i < n) push(old[i++] as string, "del");
    while (j < m) push(next[j++] as string, "add");
  }
  if (endA < x.length) push(x.slice(endA).join(""), "same");
  return out;
}

type Payload = Record<string, unknown>;
/** LangString (только ключи ru, en): один слот — его текст, несколько — каждый со своей приставкой, чтобы правка
 * любого языка была видна в сравнении. */
function langText(v: object, showSlots: boolean): string | null {
  const keys = Object.keys(v);
  if (!keys.length || !keys.every((k) => (LANGS as readonly string[]).includes(k))) return null;
  const s = v as LangString;
  const filled = LANGS.filter((x) => typeof s[x] === "string" && (s[x] as string).trim());
  if (!showSlots && filled.length === 1) return s[filled[0] as Lang] as string;
  return filled.map((x) => `${x}: ${s[x]}`).join("\n");
}

/** A value as a person reads it, never as JSON: an object as «key: value» lines, a list one item per line. */
export function readable(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(itemLabel).join("\n");
  if (typeof v === "object") {
    const t = langText(v, false);
    if (t !== null) return t;
    return Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x != null && x !== "")
      .map(([k, x]) => `${k}: ${typeof x === "object" ? itemLabel(x) : String(x)}`)
      .join("\n");
  }
  return String(v);
}

/** One item of a list: its label, name or reference when it has one, otherwise its readable value on one line. */
function itemLabel(v: unknown): string {
  if (v == null) return "";
  if (typeof v !== "object") return String(v);
  if (Array.isArray(v)) return v.map(itemLabel).join(", ");
  const o = v as Record<string, unknown>;
  for (const k of ["label", "name", "title", "ref", "object", "code"]) {
    const x = o[k];
    if (typeof x === "string" && x) return x;
    if (x && typeof x === "object") {
      const t = langText(x, false);
      if (t) return t;
    }
  }
  return readable(o).replace(/\n/g, "; ");
}

const text = (v: unknown, showSlots = false): string => {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object" && !Array.isArray(v)) {
    const t = langText(v, showSlots);
    if (t !== null) return t;
  }
  return readable(v);
};

/** A list on both sides (tags, aliases, sources…): compared as a set of readable items. */
const isList = (a: unknown, b: unknown) =>
  (Array.isArray(a) || a == null) &&
  (Array.isArray(b) || b == null) &&
  (Array.isArray(a) || Array.isArray(b));

export interface FieldChange {
  field: string;
  /** Text and values: the words, marked. Empty for a set. */
  pieces: Piece[];
  /** Sets (tags, aliases, sources, references): what was added and what was taken away. */
  added?: string[];
  removed?: string[];
  /** A language slot or a property key. */
  slot?: string | null;
}

const ORDER = [
  "label",
  "summary_plain",
  "body",
  "content",
  "about",
  "tags",
  "valid_from",
  "valid_to",
  "qualifiers",
  "sources",
];

/** Только изменённые поля, в порядке, в котором их читает человек. Lists are sets: added and removed items. */
export function fieldDiff(current: Payload, proposed: Payload): FieldChange[] {
  const keys = [...new Set([...Object.keys(current), ...Object.keys(proposed)])].filter((k) => k !== "ref");
  keys.sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  return keys.flatMap((field): FieldChange[] => {
    const a = current[field];
    const b = proposed[field];
    if (isList(a, b)) {
      const x = ((a as unknown[] | undefined) ?? []).map(itemLabel);
      const y = ((b as unknown[] | undefined) ?? []).map(itemLabel);
      const added = y.filter((v) => !x.includes(v));
      const removed = x.filter((v) => !y.includes(v));
      return added.length || removed.length ? [{ field, pieces: [], added, removed }] : [];
    }
    const showSlots =
      typeof a === "object" &&
      a !== null &&
      typeof b === "object" &&
      b !== null &&
      LANGS.some((lang) => Object.hasOwn(a, lang) !== Object.hasOwn(b, lang));
    const ta = text(a, showSlots);
    const tb = text(b, showSlots);
    return ta === tb ? [] : [{ field, pieces: wordDiff(ta, tb) }];
  });
}

type ServiceChange = {
  field: string;
  slot?: string | null;
  kind: "text" | "set" | "value" | "refs" | "sources";
  from?: string | null;
  to?: string | null;
  added: { label: string }[];
  removed: { label: string }[];
};

/** The service's readable comparison (versions): text and values are marked by words here, sets come as they are. */
export function fromServiceChanges(changes: ServiceChange[]): FieldChange[] {
  return changes.map((c) =>
    c.kind === "text" || c.kind === "value"
      ? { field: c.field, slot: c.slot ?? null, pieces: wordDiff(c.from ?? "", c.to ?? "") }
      : {
          field: c.field,
          slot: c.slot ?? null,
          pieces: [],
          added: c.added.map((x) => x.label),
          removed: c.removed.map((x) => x.label),
        },
  );
}

/** Paragraphs of a marked text: a paragraph is unchanged when all its pieces are the same on both sides. */
export function paragraphs(pieces: Piece[]): { pieces: Piece[]; same: boolean }[] {
  const out: { pieces: Piece[]; same: boolean }[] = [{ pieces: [], same: true }];
  for (const p of pieces) {
    const parts = p.op === "same" ? p.text.split(/(\n\s*\n)/) : [p.text];
    parts.forEach((part, i) => {
      if (p.op === "same" && i % 2 === 1) {
        // the break between paragraphs closes the current one
        (out[out.length - 1] as { pieces: Piece[] }).pieces.push({ text: part, op: "same" });
        out.push({ pieces: [], same: true });
        return;
      }
      if (!part) return;
      const cur = out[out.length - 1] as { pieces: Piece[]; same: boolean };
      cur.pieces.push({ text: part, op: p.op });
      if (p.op !== "same") cur.same = false;
    });
  }
  return out.filter((x) => x.pieces.length);
}
