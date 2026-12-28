import type { components } from "../../api/schema";

type Quote = NonNullable<components["schemas"]["ReviewItemView"]["changed_quotes"]>[number];
type Fields = Record<string, unknown>;
export type Cited = Fields & { sources?: Fields[] };

export function correctedSources(sources: Fields[], quotes: Quote[]) {
  return sources.map((source, position) => {
    const q = quotes.find((q) => q.position === position);
    if (!q?.anchor || q.quote !== source.quote || q.object !== String(source.object).replace(/^obj:/, ""))
      return source;
    const updated: Fields = { ...source, quote: q.anchor, object_version: q.version, digest: q.digest };
    delete updated.prefix;
    delete updated.suffix;
    if (q.page && Array.isArray(source.selectors))
      updated.selectors = source.selectors.map((s) =>
        s.type === "page" ? { ...s, value: String(q.page) } : s,
      );
    return updated;
  });
}

// Keep fractions, decimal numbers and words whole, even when only one digit or letter changed.
const token =
  /[+−–‒—‐‑﹣－-]?(?:\d{1,3}(?:\p{Zs}\d{3})+(?!\d)|\d+)(?:[.,/]\d+)*(?:[eE][+−-]?\d+)?|[\p{L}\p{M}]+|\S/gu;
const tokens = (s: string) => s.match(token) ?? [];

function keyOf(word: string) {
  if (!/\d/.test(word)) return word;
  const normalized = word
    .replace(/\s/g, "")
    .replace(/[−–‒—‐‑﹣－]/g, "-")
    .replace(",", ".");
  const value = Number(normalized);
  return Number.isFinite(value) ? String(value) : normalized;
}

const units = /^(?:%|°[CFС]|[kcmµμn]?m|[ксм]?м|к?г|k?g|[км]?Па|[kM]?Pa|к?Н|k?N|s|с)(?:[²³]|\/[сs])?$/iu;
function unitOf(s: string) {
  const word = s.match(/^\s*([%\p{L}°²³/]+)/u)?.[1];
  return word && units.test(word) ? word : undefined;
}

function change(quote: string, anchor: string) {
  const before = tokens(quote);
  const after = tokens(anchor);
  const a = before.map(keyOf);
  const b = after.map(keyOf);
  const i = a.findIndex((v, j) => v !== b[j]);
  const old = a[i];
  const word = before[i];
  const next = after[i];
  if (!old || !word || !next || !/[\p{L}\d]/u.test(old)) return null;
  if (a.slice(i + 1).join(" ") !== b.slice(i + 1).join(" ")) return null;
  if (units.test(old) || units.test(next)) return null;
  if (a.filter((v) => v === old).length !== 1 || /\d/.test(old) !== /\d/.test(next)) return null;
  const unit = /\d/.test(old) ? unitOf(quote.slice(quote.indexOf(word) + word.length)) : undefined;
  return { old, next, unit };
}

/** Return all changed words together, or leave the decision to the editor. */
export function correctedWords(payload: Cited, quotes: Quote[]): Cited | null {
  const edits = new Map<string, { next: string; unit?: string }>();
  for (const q of quotes) {
    const diff = q.anchor && change(q.quote, q.anchor);
    if (!diff) return null;
    const prior = edits.get(diff.old);
    if (prior && (prior.next !== diff.next || prior.unit !== diff.unit)) return null;
    edits.set(diff.old, diff);
  }
  const stillOld = (v: unknown): boolean => {
    if (v && typeof v === "object") return Object.values(v).some(stillOld);
    return tokens(String(v)).some((word) => edits.has(keyOf(word)));
  };
  const found = new Set<string>();
  let certain = true;
  const field = (value: unknown, values = false) => {
    const amounts = new Set<string>();
    const seen = new Set<string>();
    const replace = (v: unknown, unit?: string): unknown => {
      if (Array.isArray(v)) return v.map((x) => replace(x));
      if (v && typeof v === "object") {
        const obj = { ...(v as Fields) };
        for (const key of Object.keys(obj)) {
          if (key === "property" || key === "unit") continue;
          obj[key] = replace(obj[key], typeof obj.unit === "string" ? obj.unit : undefined);
        }
        return obj;
      }
      if (typeof v !== "string" && typeof v !== "number") return v;
      const text = String(v);
      if (typeof v === "number") amounts.add(keyOf(text));
      const updated = text.replace(token, (word, at: number) => {
        const key = keyOf(word);
        const edit = edits.get(key);
        if (!edit) return word;
        const tail = text.slice(at + word.length);
        const here = unit ?? unitOf(tail);
        if (/\d/.test(word) && (/\p{L}$/u.test(text.slice(0, at)) || (!here && /^\p{L}/u.test(tail))))
          certain = false;
        if (seen.has(key) || (edit.unit && here && edit.unit !== here)) certain = false;
        found.add(key);
        seen.add(key);
        return edit.next;
      });
      if (typeof v === "string") return updated;
      const number = Number(keyOf(updated));
      if (!Number.isFinite(number)) certain = false;
      return number;
    };
    const updated = replace(value);
    if (values && amounts.size) {
      for (const old of edits.keys()) if (Number.isFinite(Number(old)) && !amounts.has(old)) certain = false;
    }
    if (stillOld(updated)) certain = false;
    return updated;
  };
  const out: Cited = { ...payload };
  for (const key of ["label", "summary", "summary_plain", "body"]) if (key in out) out[key] = field(out[key]);
  const content = payload.content as Fields | undefined;
  if (content) {
    const updated = { ...content };
    if (content.values) updated.values = field(content.values, true);
    if (content.table) updated.table = field(content.table);
    out.content = updated;
  }
  if (payload.qualifiers) out.qualifiers = field(payload.qualifiers);
  return certain && found.size && found.size === edits.size ? out : null;
}
