// The letters that were typed, in the name of what was found: only at the beginning of a word, as the service finds.
import type { ReactNode } from "react";

/** [from, to) in the string, as String.slice counts. */
export type Mark = readonly number[];

const LETTER = /[\p{L}\p{N}]/u;
/** Where a word begins with the piece; −1 — nowhere. */
function wordAt(text: string, piece: string) {
  for (let i = text.indexOf(piece); i >= 0; i = text.indexOf(piece, i + 1))
    if (i === 0 || !LETTER.test(text[i - 1] ?? "")) return i;
  return -1;
}

/** Whether a name is found by these letters. */
export const begins = (name: string, letters: string) =>
  wordAt(name.toLowerCase(), letters.trim().toLowerCase()) >= 0;

/** The text as a whole, else each of its words, else the word in another form («нагрузка» in «Нагрузки»). */
export function marksOf(name: string, text: string): Mark[] {
  const low = name.toLowerCase();
  const asked = text.trim().toLowerCase();
  // a letter that changes its length in lower case would move the marks
  if (!asked || low.length !== name.length) return [];
  const whole = wordAt(low, asked);
  if (whole >= 0) return [[whole, whole + asked.length]];
  const marks: Mark[] = [];
  for (const word of asked.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    const stem = word.slice(0, Math.max(4, word.length - 2));
    let from = wordAt(low, word);
    let to = from + word.length;
    if (from < 0) {
      from = wordAt(low, stem);
      to = from + stem.length;
      while (LETTER.test(low[to] ?? "")) to += 1;
    }
    if (from >= 0) marks.push([from, to]);
  }
  return marks.sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
}

export function Lit({ text, marks }: { text: string; marks: readonly Mark[] }) {
  const out: ReactNode[] = [];
  let at = 0;
  for (const [from = 0, to = 0] of marks) {
    if (from < at || to <= from) continue;
    out.push(text.slice(at, from), <b key={from}>{text.slice(from, to)}</b>);
    at = to;
  }
  return (
    <>
      {out}
      {text.slice(at)}
    </>
  );
}
