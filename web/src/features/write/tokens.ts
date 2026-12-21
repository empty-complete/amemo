// Quick-capture triggers, in the manner of the TaskNotes natural-language input: the token stays in the text, is
// highlighted once recognised and becomes a structured property on save. Every trigger lives in TRIGGERS below:
// adding one is one entry there (plus how QuickWrite searches and saves it).
import { privateRanges } from "./quickDrafts";

export type TriggerId = "tag" | "mention" | "link";

/** A finished token in the text. value — the tag or the record label; shown — the display text of `[[Label|shown]]`. */
export interface Token {
  trigger: TriggerId;
  start: number;
  end: number;
  value: string;
  shown?: string;
}

/** The token being typed right before the caret: what to search and where the pick replaces the text. */
export interface Typing {
  trigger: TriggerId;
  query: string;
  from: number;
  /** what the person typed from `from` to the caret (`+`, `@[[`, …) */
  typed: string;
}

interface Trigger {
  /** where suggestions come from: tags with counts, atoms of the kind chosen in Settings, or any record */
  source: "tags" | "kind" | "records";
  /** shortest query that opens the list */
  minQuery: number;
  /** finished tokens anywhere in the text (global regex) */
  token: RegExp;
  read: (m: RegExpMatchArray) => { value: string; shown?: string };
  /** the token being typed, anchored at the caret; group 1 is the query */
  typing: RegExp[];
  /** the text a pick puts in place of what was typed */
  insert: (label: string, typed: string) => string;
}

const WORD = String.raw`[\p{L}\p{N}](?:[\p{L}\p{N}._-]*[\p{L}\p{N}])?`;
const BRACKET = String.raw`\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]`;
const AFTER_SPACE = String.raw`(?<=^|\s)`;
/** A label written inside [[…]]: brackets, pipes and line breaks would end the token early. */
export const bracketLabel = (label: string) => label.replace(/[[\]|\n]+/gu, " ").trim();
const shownOf = (s?: string) => s?.trim() || undefined;

export const TRIGGERS: Record<TriggerId, Trigger> = {
  // #tag — saved in the payload tags; a tag needs a letter (#5 is a number, not a tag)
  tag: {
    source: "tags",
    minQuery: 0,
    token: new RegExp(String.raw`${AFTER_SPACE}#(?=[\p{N}_-]*\p{L})([\p{L}\p{N}_-]+)`, "gu"),
    read: (m) => ({ value: m[1] ?? "" }),
    typing: [new RegExp(String.raw`${AFTER_SPACE}#([\p{L}\p{N}_-]*)$`, "u")],
    insert: (tag) => `#${tag} `,
  },
  // @Name or @[[Name with spaces]] — an existing atom of the kind chosen in Settings, sent in about
  mention: {
    source: "kind",
    minQuery: 0,
    token: new RegExp(`${AFTER_SPACE}@(?:${BRACKET}|(${WORD}))`, "gu"),
    read: (m) => ({ value: (m[1] ?? m[3] ?? "").trim(), shown: shownOf(m[2]) }),
    typing: [
      new RegExp(String.raw`${AFTER_SPACE}@\[\[([^[\]|\n]*)$`, "u"),
      new RegExp(String.raw`${AFTER_SPACE}@([\p{L}\p{N}._-]*)$`, "u"),
    ],
    insert: (label) =>
      new RegExp(`^${WORD}$`, "u").test(label) ? `@${label} ` : `@[[${bracketLabel(label)}]] `,
  },
  // +[[Label]], [[Label]] or [[Label|shown text]] — a see_also link from the new note to that record
  link: {
    source: "records",
    minQuery: 1,
    token: new RegExp(String.raw`(?:${AFTER_SPACE}\+)?${BRACKET}`, "gu"),
    read: (m) => ({ value: (m[1] ?? "").trim(), shown: shownOf(m[2]) }),
    typing: [
      new RegExp(String.raw`(?:${AFTER_SPACE}\+)?\[\[([^[\]|\n]*)$`, "u"),
      new RegExp(String.raw`${AFTER_SPACE}\+([\p{L}\p{N}._-]*)$`, "u"),
    ],
    insert: (label, typed) => `${typed.startsWith("+") ? "+" : ""}[[${bracketLabel(label)}]] `,
  },
};
const ORDER: TriggerId[] = ["mention", "link", "tag"];

const overlaps = (ranges: [number, number][], from: number, to: number) =>
  ranges.some(([a, b]) => from < b && to > a);

/** Tokens of the text, in order. Nothing inside a private span is recognised. */
export function parseTokens(text: string): Token[] {
  const hidden = privateRanges(text);
  const found: Token[] = [];
  for (const trigger of ORDER) {
    for (const m of text.matchAll(TRIGGERS[trigger].token)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      const { value, shown } = TRIGGERS[trigger].read(m);
      if (value && !overlaps(hidden, start, end)) found.push({ trigger, start, end, value, shown });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Token[] = [];
  for (const t of found) if (!out.length || t.start >= (out.at(-1)?.end ?? 0)) out.push(t);
  return out;
}

/** The #tags of a text in order, once each regardless of case (the first spelling wins), read from its NFC form so
 * a decomposed letter does not cut a tag. The service reads drafts the same way (amemo/drafts.py, hashtags);
 * hashtagSamples.json holds the cases both are tested on. */
export function hashtagsOf(text: string): string[] {
  const out: string[] = [];
  for (const t of parseTokens(text.normalize("NFC")))
    if (t.trigger === "tag" && !out.some((x) => x.toLowerCase() === t.value.toLowerCase())) out.push(t.value);
  return out;
}

// a ``` line with another ` on it is inline code, not a fence; a closing fence may be longer than the opening one
const FENCE =
  /^[ \t]{0,3}(`{3,}(?=[^`\n]*$)|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]{0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm;
const INLINE_CODE = /(`+)(?!`)[\s\S]+?(?<!`)\1/g;
const WIKI = /!?\[\[[^[\]\n]+?\]\]/g;
const MD_LINK = /\[[^\]\n]*\]\([^)\n]*\)/g;
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const BODY_TAG = /(?<=^|\s)#(?=[\p{N}_/-]*\p{L})([\p{L}\p{N}_/-]+)/gu;
const HEX_COLOUR = /^(?:[0-9a-f]{3}|[0-9a-f]{6}|(?=[a-f]*\d)(?:[0-9a-f]{4}|[0-9a-f]{8}))$/i;
/** The same text with each match replaced by spaces, line breaks kept: nothing after it moves. */
const blank = (text: string, re: RegExp) => text.replace(re, (m) => m.replace(/[^\n]/g, " "));

/** The #tags of a Markdown body, as the Obsidian import reads them (amemo/migrate/obsidian.py, inline_tags): code
 * fences, inline code, links and addresses are left out, a hex colour (#fff, #1a2b3c) is not a tag and a nested tag
 * (#project/alpha) is one tag. Once each regardless of case, the first spelling wins. */
export function bodyTags(markdown: string): string[] {
  let text = blank(blank(markdown.normalize("NFC"), FENCE), INLINE_CODE);
  for (const re of [WIKI, MD_LINK, URL_RE]) text = blank(text, re);
  const out: string[] = [];
  for (const m of text.matchAll(BODY_TAG)) {
    const tag = (m[1] ?? "").replace(/^\/+|\/+$/g, "");
    if (!tag || HEX_COLOUR.test(tag) || out.some((x) => x.toLowerCase() === tag.toLowerCase())) continue;
    out.push(tag);
  }
  return out;
}

/** The token being typed before the caret, unless any of it is private. */
export function typingAt(text: string, caret: number): Typing | null {
  const head = text.slice(0, caret);
  for (const trigger of ORDER) {
    for (const re of TRIGGERS[trigger].typing) {
      const m = head.match(re);
      if (!m) continue;
      const from = caret - m[0].length;
      // @[[ belongs to the mention; [[ alone after @ is not a link
      if (trigger === "link" && text[from - 1] === "@") continue;
      if (overlaps(privateRanges(text), from, Math.max(caret, from + 1))) return null;
      return { trigger, query: m[1] ?? "", from, typed: m[0] };
    }
  }
  return null;
}

/** The text without these tokens; a space next to a removed token goes with it. */
export function removeTokens(text: string, tokens: readonly Token[]): string {
  let out = text;
  for (const t of [...tokens].sort((a, b) => b.start - a.start)) {
    let { start, end } = t;
    if (out[end] === " ") end += 1;
    else if (start > 0 && out[start - 1] === " ") start -= 1;
    out = out.slice(0, start) + out.slice(end);
  }
  return out;
}
