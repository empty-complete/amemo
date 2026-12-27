// Пословное сравнение ревизий: LCS по словам (знаки препинания — отдельные токены, пробелы сохраняются).
import { i18n } from "../../app/i18n";
import { hasText, LANGS, type Lang, type LangString, pickText } from "../../ui/lang";
import { oneText } from "../../ui/textOf";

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

/** The word for a key of a record part (quote, page, unit…), in the language of the screen; field words otherwise. */
function word(k: string): string {
  return i18n.t(`review.part.${k}`, { defaultValue: i18n.t(`review.field.${k}`, { defaultValue: k }) });
}

/** The head of an item in several languages: the screen's language, else the one that is filled; one line. */
function headText(v: object): string | null {
  if (langText(v, false) === null) return null;
  return pickText(v as LangString, i18n.language) || null;
}

const empty = (x: unknown) =>
  x == null ||
  x === "" ||
  (Array.isArray(x) && !x.length) ||
  (typeof x === "object" && !Object.keys(x).length);

/** A value of a property: its name, then the amount or the bounds with the unit, then the rest (state, note,
 * qualifiers). Recognised by `property` together with an amount, bounds or a value text. */
function valueItem(o: Record<string, unknown>): string | null {
  if (typeof o.property !== "string") return null;
  const has = ["amount", "lower_bound", "upper_bound", "value_text"].some((k) => !empty(o[k]));
  if (!has) return null;
  // the property code leaves too: two values with one label and different codes must not print the same line
  const label = o.label && typeof o.label === "object" ? headText(o.label) : null;
  const name = label && label !== o.property ? `${label} · ${o.property}` : o.property;
  const range =
    !empty(o.lower_bound) || !empty(o.upper_bound) ? `${o.lower_bound ?? "…"}–${o.upper_bound ?? "…"}` : "";
  const amount = [o.value_text, o.amount != null ? String(o.amount) : "", range]
    .filter((x) => !empty(x))
    .join(" ");
  const head = `${name}: ${[amount, o.unit].filter((x) => !empty(x)).join(" ")}`;
  const done = new Set(["property", "label", "amount", "lower_bound", "upper_bound", "value_text", "unit"]);
  const rest = Object.entries(o)
    .filter(([k, x]) => !done.has(k) && !empty(x))
    .map(([k, x]) => `${word(k)}: ${inline(x)}`);
  return rest.length ? `${head} (${rest.join("; ")})` : head;
}

/** One item in full on one line: its name first, then every other key that is not empty, nested parts included. */
export function fullItem(v: unknown): string {
  if (empty(v)) return "";
  if (typeof v !== "object") return String(v);
  if (Array.isArray(v)) return cells(v);
  const lang = langText(v as object, false);
  if (lang !== null) return lang;
  const o = v as Record<string, unknown>;
  const value = valueItem(o);
  if (value !== null) return value;
  const headKey = ["label", "name", "title"].find((k) => !empty(o[k]));
  // a head in several languages reads in the screen's language («Паспорт», not «ru: Паспорт»), on one line
  const headLang =
    headKey && o[headKey] && typeof o[headKey] === "object" ? headText(o[headKey] as object) : null;
  const head = headKey ? (headLang ?? inline(o[headKey])) : "";
  const rest = Object.entries(o)
    .filter(([k, x]) => k !== headKey && !empty(x))
    .map(([k, x]) => `${word(k)}: ${inline(x)}`);
  if (!head) return rest.join("; ");
  return rest.length ? `${head} — ${rest.join("; ")}` : head;
}

/** A list on one line. A row of plain values (a table row) keeps its empty cells as «—», so a column is not lost and
 * two different rows never print the same; empty items of other lists are left out. */
function cells(v: unknown[]): string {
  const plain = v.every((x) => x == null || typeof x !== "object");
  return plain ? v.map((x) => fullItem(x) || "—").join(", ") : v.map(fullItem).filter(Boolean).join(", ");
}

/** A nested part on one line: a language text with all its languages, a list in brackets. */
function inline(x: unknown): string {
  if (Array.isArray(x)) return x.length > 1 ? `(${x.map(fullItem).join("; ")})` : fullItem(x[0]);
  if (x && typeof x === "object") {
    const t = langText(x, true);
    if (t !== null) return t.replace(/\n/g, "; ");
  }
  return fullItem(x);
}

/** A value as a person reads it, never as JSON and never cut: an object as «word: value» lines, a list one whole
 * item per line. What leaves the computer is printed with this, so nothing it binds is hidden. */
export function readable(v: unknown): string {
  if (empty(v)) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(fullItem).filter(Boolean).join("\n");
  if (typeof v === "object") {
    const t = langText(v as object, false);
    if (t !== null) return t;
    const o = v as Record<string, unknown>;
    if (valueItem(o) !== null) return fullItem(o);
    return Object.entries(o)
      .filter(([, x]) => !empty(x))
      .map(([k, x]) =>
        Array.isArray(x) && x.length > 1
          ? `${word(k)}:\n${x.map((i) => `  ${fullItem(i)}`).join("\n")}`
          : `${word(k)}: ${inline(x)}`,
      )
      .join("\n");
  }
  return String(v);
}

/** Stable JSON: two items are equal only when their whole content is equal, whatever the order of keys. */
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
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
  "description",
  "content",
  "about",
  "tags",
  "valid_from",
  "valid_to",
  "qualifiers",
  "sources",
];

/** The two sides with their text in one place: when only one of them still has words in description, the move of those
 * words into the body is no change of the text. */
function inOnePlace(a: Payload, b: Payload): [Payload, Payload] {
  const apart = (x: Payload) => hasText(x.description as LangString | null | undefined);
  return apart(a) === apart(b) ? [a, b] : [oneText(a), oneText(b)];
}

/** Только изменённые поля, в порядке, в котором их читает человек. Lists are sets: added and removed items. */
export function fieldDiff(from: Payload, to: Payload): FieldChange[] {
  const [current, proposed] = inOnePlace(from, to);
  const keys = [...new Set([...Object.keys(current), ...Object.keys(proposed)])].filter((k) => k !== "ref");
  keys.sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  return keys.flatMap((field): FieldChange[] => {
    const a = current[field];
    const b = proposed[field];
    if (isList(a, b)) {
      // items are equal only when their whole content is; a changed item shows in full on both sides
      const x = (a as unknown[] | undefined) ?? [];
      const y = (b as unknown[] | undefined) ?? [];
      const xs = new Set(x.map(stable));
      const ys = new Set(y.map(stable));
      const added = y.filter((v) => !xs.has(stable(v))).map(fullItem);
      const removed = x.filter((v) => !ys.has(stable(v))).map(fullItem);
      return added.length || removed.length ? [{ field, pieces: [], added, removed }] : [];
    }
    const showSlots =
      typeof a === "object" &&
      a !== null &&
      typeof b === "object" &&
      b !== null &&
      LANGS.some((lang) => Object.hasOwn(a, lang) !== Object.hasOwn(b, lang));
    if (stable(a) === stable(b)) return [];
    const ta = text(a, showSlots);
    const tb = text(b, showSlots);
    // a difference the words do not show (a type, a hidden key) is shown as the data itself
    return ta === tb
      ? [{ field, pieces: wordDiff(stable(a), stable(b)) }]
      : [{ field, pieces: wordDiff(ta, tb) }];
  });
}

type ServiceChange = {
  field: string;
  slot?: string | null;
  kind: "text" | "set" | "value" | "refs" | "sources";
  from?: string | null;
  to?: string | null;
  added: { label: string; value?: unknown }[];
  removed: { label: string; value?: unknown }[];
};

/** An item of a set as the service sent it: in full when the item came with it (two sources may share a quote), the
 * file hash left out when a quote or a title names it; else its label. */
function serviceItem(x: { label: string; value?: unknown }): string {
  const v = x.value;
  if (!v || typeof v !== "object" || Array.isArray(v)) return x.label;
  const o = { ...(v as Record<string, unknown>) };
  if (!empty(o.quote) || !empty(o.title)) delete o.digest;
  return fullItem(o) || x.label;
}

/** A value the service sent as JSON (content, scope, external ids) in plain words; a plain text stays as it is. */
function serviceValue(x: string | null | undefined): string {
  if (!x) return "";
  try {
    const v = JSON.parse(x) as unknown;
    return v && typeof v === "object" ? readable(v) : x;
  } catch {
    return x;
  }
}

/** The service's readable comparison (versions): text and values are marked by words here, sets come as they are. */
export function fromServiceChanges(changes: ServiceChange[]): FieldChange[] {
  return changes.map((c) =>
    c.kind === "text"
      ? { field: c.field, slot: c.slot ?? null, pieces: wordDiff(c.from ?? "", c.to ?? "") }
      : c.kind === "value"
        ? { field: c.field, slot: c.slot ?? null, pieces: wordDiff(serviceValue(c.from), serviceValue(c.to)) }
        : {
            field: c.field,
            slot: c.slot ?? null,
            pieces: [],
            added: c.added.map(serviceItem),
            removed: c.removed.map(serviceItem),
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
