// The words of a question in the sample records: which text has them, and the piece around one that the title lacks.
import type { components } from "../api/schema";
import { db } from "./db";

type Place = components["schemas"]["FoundPlace"];

const AROUND = 45;

/** The words of a text as expressions: a word of the record that begins like the typed one, without its ending. */
export const wordsOf = (text: string) =>
  (text.match(/[\p{L}\p{N}]+(?:[-./:][\p{L}\p{N}]+)*/gu) ?? []).map((word) => {
    const start = word.slice(0, Math.max(4, word.length - 3)).replaceAll(".", "\\.");
    return new RegExp(`(?<![\\p{L}\\p{N}])${start}[\\p{L}\\p{N}]*`, "giu");
  });

/** The text of a sample record; only some of them have one. */
export function textOf(ref: string): string {
  type Text = { ru?: string };
  const payload = db.views[ref]?.payload as { summary_plain?: Text; body?: Text } | undefined;
  const text = [payload?.summary_plain?.ru, payload?.body?.ru].filter(Boolean).join(" ");
  // as the service: a link is told by its words, without the brackets and the address
  return text.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/\s+/g, " ");
}

/** The piece of the text around a word that the title lacks. */
export function placeOf(ref: string, label: string, words: RegExp[]): Place | undefined {
  const text = textOf(ref);
  const at = words.filter((word) => label.search(word) < 0).map((word) => text.search(word));
  const found = at.find((index) => index >= 0);
  if (found === undefined) return undefined;
  const from = text.lastIndexOf(" ", found - AROUND) + 1;
  const end = text.indexOf(" ", found + AROUND);
  const cut = `${from ? "…" : ""}${text.slice(from, end < 0 ? undefined : end)}${end < 0 ? "" : "…"}`;
  const marks = words
    .flatMap((word) => [...cut.matchAll(word)])
    .map((match) => [match.index, match.index + match[0].length] as const);
  return { text: cut, marks: marks.sort((a, b) => a[0] - b[0]).map((mark) => [...mark]) };
}
