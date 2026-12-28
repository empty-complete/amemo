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
const tokens = (s: string) => s.match(/[+-]?\d+(?:[.,/]\d+)*|[\p{L}\p{M}]+|[^\s]/gu) ?? [];
const units = /^(?:%|°[CFС]|[kcmµμn]?m|[ксм]?м|к?г|k?g|[км]?Па|[kM]?Pa|к?Н|k?N|s|с)(?:[²³]|\/[сs])?$/iu;
function unitOf(s: string) {
  const word = s.match(/^\s*([%\p{L}°²³/]+)/u)?.[1];
  return word && units.test(word) ? word : undefined;
}

function change(quote: string, anchor: string) {
  const a = tokens(quote);
  const b = tokens(anchor);
  const i = a.findIndex((v, j) => v !== b[j]);
  const old = a[i];
  const next = b[i];
  if (!old || !next || !/[\p{L}\d]/u.test(old) || a.slice(i + 1).join(" ") !== b.slice(i + 1).join(" "))
    return null;
  if (units.test(old) || units.test(next)) return null;
  if (a.filter((v) => v === old).length !== 1 || /\d/.test(old) !== /\d/.test(next)) return null;
  const unit = /\d/.test(old) ? unitOf(quote.slice(quote.indexOf(old) + old.length)) : undefined;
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
  const found = new Set<string>();
  let certain = true;
  const field = (value: unknown) => {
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
      const updated = text.replace(/[+-]?\d+(?:[.,/]\d+)*|[\p{L}\p{M}]+/gu, (word, at: number) => {
        const edit = edits.get(word);
        if (!edit) return word;
        const tail = text.slice(at + word.length);
        const here = unit ?? unitOf(tail);
        if (/\d/.test(word) && (/\p{L}$/u.test(text.slice(0, at)) || (!here && /^\p{L}/u.test(tail))))
          certain = false;
        if (seen.has(word) || (edit.unit && here && edit.unit !== here)) certain = false;
        found.add(word);
        seen.add(word);
        return edit.next;
      });
      if (typeof v === "string") return updated;
      const number = Number(updated.replace(",", "."));
      if (!Number.isFinite(number)) certain = false;
      return number;
    };
    return replace(value);
  };
  const out: Cited = { ...payload };
  for (const key of ["label", "summary", "summary_plain", "body"]) if (key in out) out[key] = field(out[key]);
  const content = payload.content as Fields | undefined;
  if (content?.values) out.content = { ...content, values: field(content.values) };
  return certain && found.size && found.size === edits.size ? out : null;
}
