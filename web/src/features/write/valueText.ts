// The large value of a fact or a parameter is written as it is read, in one line: «6,5 м/с», «0…100 %», «не более
// 0,5 м/с». What formatValue would say the same way is a number with its unit; anything else stays the words typed.
import { formatValue, UNIT_CODES, unitLabel } from "../../ui/format";
import { langString } from "../../ui/lang";
import { same } from "../live/fields";
import type { Proposal, Quantity, TypedFact } from "./proposal";

/** What a value says in words; all the rest of it (the property, its label, the condition) stays. */
const SAID = ["amount", "lower_bound", "upper_bound", "value_text", "value_state", "unit"];
const bare = (v: Quantity) =>
  Object.fromEntries(Object.entries(v).filter(([key]) => !SAID.includes(key))) as Quantity;

const numberOf = (text = "") =>
  Number(
    text
      .replace(/[\s\u00a0\u202f]/g, "")
      .replace("−", "-")
      .replace(",", "."),
  );
const bounds = (lo?: string, hi?: string): Quantity => ({
  ...(lo === undefined ? {} : { lower_bound: numberOf(lo) }),
  ...(hi === undefined ? {} : { upper_bound: numberOf(hi) }),
});

const NUMBER = String.raw`[-−]?\d[\d\s\u00a0\u202f]*(?:[.,]\d+)?`;
const SHAPES: [RegExp, (n: string[]) => Quantity][] = [
  [new RegExp(`^(${NUMBER})(?:…|\\.\\.\\.)(${NUMBER})$`), ([lo, hi]) => bounds(lo, hi)],
  [new RegExp(`^(?:от|from) (${NUMBER})$`, "i"), ([lo]) => bounds(lo)],
  [new RegExp(`^(?:до|to) (${NUMBER})$`, "i"), ([hi]) => bounds(undefined, hi)],
  [new RegExp(`^(${NUMBER})$`), ([n]) => ({ amount: numberOf(n) })],
];

/** The unit a text ends with: that of the value first, then any the program knows by a word. */
function unitIn(text: string, was: Quantity, lang: string): { words: string; unit?: string } {
  const codes = [...(was.unit ? [was.unit] : []), ...UNIT_CODES];
  const found = codes
    .map((code) => ({ code, word: unitLabel(code, lang) }))
    .filter(({ word }) => word && text.endsWith(word) && /[\d\s\u00a0]$/.test(text.slice(0, -word.length)))
    .sort((a, b) => b.word.length - a.word.length)[0];
  if (!found) return { words: text };
  return { words: text.slice(0, -found.word.length).trim(), unit: found.code };
}

/** What stands in the field as a value. A number typed without its unit keeps that of before. */
export function typedValue(text: string, was: Quantity, lang: string): Quantity {
  const typed = text.trim();
  if (typed === formatValue(was, lang)) return was;
  const rest = bare(was);
  if (!typed) return rest;
  const { words, unit } = unitIn(typed, was, lang);
  // «1,860» is one thousand in English, and nearly two in Russian
  const plain = lang.startsWith("en") ? words.replace(/\b([1-9]\d{0,2}),(?=\d{3}(?!\d))/g, "$1") : words;
  for (const [shape, value] of SHAPES) {
    const found = plain.match(shape);
    if (!found) continue;
    const own = value(found.slice(1));
    const kept = unit ?? was.unit;
    return { ...rest, ...own, ...(kept ? { unit: kept } : {}) };
  }
  // «класс А» has no ampere in it: a word is a unit after a number, or where it was the unit before
  const own = !!unit && (unit === was.unit || /\d$/.test(words));
  return own ? { ...rest, value_text: words, unit } : { ...rest, value_text: typed };
}

/** The values typed on the page of a thing, each as a record of its own about it. */
export const factProposals = (thing: string, facts: TypedFact[] = [], lang: string): Proposal[] =>
  facts.map(({ property, label, value, made }) => ({
    target: "atom",
    record_id: made?.id ?? null,
    ...(made ? { base_revision: made.n } : {}),
    payload: {
      kind: "parameter",
      label: langString(`${label}: ${formatValue(value, lang)}`, lang),
      about: [thing],
      basis: "author",
      content: { values: [{ ...value, property }] },
    },
  }));

const valueIn = ({ payload }: Proposal, thing: string) => {
  const { about, content } = payload as { about?: unknown[]; content?: { values?: Quantity[] } };
  return about?.[0] === thing ? content?.values?.[0] : undefined;
};
/** The typed values without those a packet has written (made: its records, in the order of its proposals). One typed
 * over since stays, and changes the record made of it. */
export const factsLeft = (
  thing: string,
  facts: TypedFact[] = [],
  sent: readonly Proposal[],
  made: readonly { record_id?: string }[],
): TypedFact[] =>
  facts.flatMap((fact) => {
    const { property } = fact;
    const at = sent.findIndex((x) => valueIn(x, thing)?.property === property);
    const packed = sent[at];
    if (!packed) return [fact];
    if (same(valueIn(packed, thing), { ...fact.value, property })) return [];
    const id = made[at]?.record_id;
    return [id ? { ...fact, made: { id, n: (packed.base_revision ?? 0) + 1 } } : fact];
  });

type Condition = { property: string; label?: unknown; value_text?: string | null };
/** The condition one can type: the one a value has, when it is words and not a number. */
export function wordsOfCondition(v: Quantity): Condition | null {
  const all = (v as { qualifiers?: Condition[] }).qualifiers ?? [];
  const [one] = all;
  return all.length === 1 && one && typeof one.value_text === "string" ? one : null;
}
export const withCondition = (v: Quantity, text: string): Quantity =>
  ({
    ...v,
    qualifiers: ((v as { qualifiers?: Condition[] }).qualifiers ?? []).map((x) => ({
      ...x,
      value_text: text,
    })),
  }) as Quantity;
