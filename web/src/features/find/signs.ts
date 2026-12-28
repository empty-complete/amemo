// The signs in the field: «/» — any filter, «@» — an author, «#» — a tag. A sign counts only where a word begins, so
// «м/с» stays text.
export interface Sign {
  /** Where it stands in the text, and where its word ends. */
  at: number;
  end: number;
  sign: "/" | "@" | "#";
  word: string;
}

const SIGN = /(^|\s)([/@#])(\S*)$/;

/** The sign whose word is being typed before the caret. plain: at this place Esc has made it a letter like any. */
export function signOf(text: string, caret: number, plain: number | null): Sign | null {
  const [found, before = "", sign, word = ""] = SIGN.exec(text.slice(0, caret)) ?? [];
  if (found === undefined) return null;
  const at = caret - found.length + before.length;
  return at === plain ? null : { at, end: caret, sign: sign as Sign["sign"], word };
}

/** The text without the sign and its word. */
export const withoutSign = (text: string, { at, end }: Sign) =>
  text.slice(0, at) + text.slice(end).replace(/^\s/, "");
