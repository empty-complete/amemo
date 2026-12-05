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

const text = (v: unknown, showSlots = false): string => {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object" && !Array.isArray(v)) {
    const t = langText(v, showSlots);
    if (t !== null) return t;
  }
  return JSON.stringify(v);
};

export interface FieldChange {
  field: string;
  pieces: Piece[];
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

/** Только изменённые поля, в порядке, в котором их читает человек. */
export function fieldDiff(current: Payload, proposed: Payload): FieldChange[] {
  const keys = [...new Set([...Object.keys(current), ...Object.keys(proposed)])].filter((k) => k !== "ref");
  keys.sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  return keys
    .map((field) => {
      const a = current[field];
      const b = proposed[field];
      const showSlots =
        typeof a === "object" &&
        a !== null &&
        typeof b === "object" &&
        b !== null &&
        LANGS.some((lang) => Object.hasOwn(a, lang) !== Object.hasOwn(b, lang));
      return { field, a: text(a, showSlots), b: text(b, showSlots) };
    })
    .filter((x) => x.a !== x.b)
    .map((x) => ({ field: x.field, pieces: wordDiff(x.a, x.b) }));
}
