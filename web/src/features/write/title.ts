/** The service notes titles longer than this (amemo/check/level1.py LABEL_MAX). */
export const TITLE_MAX = 80;

/** Such a title is smaller on a phone, in reading and in writing. */
export const longTitle = (title: string) => title.length > 90 || undefined;

// Mechanical title of a captured thought (spec 2026-12-08-amemo-ux-overhaul-design, part 1 «Запись», title rules).
// No AI: the keeper may later propose a better title, applied only after the owner accepts it.

const URL = /\bhttps?:\/\/([^\s/?#]+)[^\s]*?(?=[.,;:!?…)\]»"']*(?:\s|$))/giu;
const WORD = String.raw`[\p{L}\p{N}](?:[\p{L}\p{N}._-]*[\p{L}\p{N}])?`;
const LINK = String.raw`\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]`;

/** The domain of a URL without www. */
const domainOf = (host: string) => host.replace(/^www\./iu, "");

/** The first URL's domain in the text, or "". */
function firstDomain(text: string): string {
  const m = text.match(new RegExp(URL.source, "iu"));
  return m?.[1] ? domainOf(m[1]) : "";
}

const shownOrLabel = (_m: string, label: string, shown?: string) => (shown?.trim() || label).trim();

/** Markdown and capture tokens turned into plain words; characters that cannot stand in a file name removed. */
function clean(line: string): string {
  return (
    line
      .replace(URL, (_m, host: string) => domainOf(host))
      // @[[Name]] / +[[Label]] / [[Label]] → the name; [[Label|text]] → text
      .replace(new RegExp(String.raw`(?<=^|\s)[@+]${LINK}`, "gu"), shownOrLabel)
      .replace(new RegExp(LINK, "gu"), shownOrLabel)
      .replace(new RegExp(String.raw`(?<=^|\s)@(${WORD})`, "gu"), "$1")
      .replace(/(?<=^|\s)#(?=[\p{N}_-]*\p{L})([\p{L}\p{N}_-]+)/gu, "$1")
      // Markdown: heading, quote, list item, bold and italic markers
      .replace(/^\s*#{1,6}\s+/u, "")
      .replace(/^\s*(?:>\s*)+/u, "")
      .replace(/^\s*[-*]\s+/u, "")
      .replace(/\*\*|__/gu, "")
      .replace(/(?<=^|[\s(])[*_]+(?=\S)/gu, "")
      .replace(/(?<=\S)[*_]+(?=[\s.,;:!?…)]|$)/gu, "")
      // titles become Markdown file names on export
      .replace(/[:/\\#^[\]|]/gu, " ")
      .replace(/\s+/gu, " ")
      .replace(/\s+(?=[.,;!?…])/gu, "")
      .trim()
  );
}

/** The first sentence: up to . ! ? … followed by a space or the end; a question keeps its ?. */
function firstSentence(line: string): string {
  const m = line.match(/[.!?…]+(?=\s|$)/u);
  if (!m || m.index === undefined) return line;
  const sentence = line.slice(0, m.index);
  return m[0].includes("?") ? `${sentence}?` : sentence;
}

const trimTail = (s: string) => s.replace(/[\s.,;:]+$/u, "");

/** At most TITLE_MAX characters, cut at a word boundary with an ellipsis. */
function fitLength(title: string): string {
  if (title.length <= TITLE_MAX) return title;
  const room = title.slice(0, TITLE_MAX - 1);
  const space = room.search(/\s\S*$/u);
  return `${trimTail(space > TITLE_MAX / 2 ? room.slice(0, space) : room)}…`;
}

/** Title of a captured thought; the body always keeps the full text.
 * 1. An explicit title: a first line starting with `# `, or a first line followed by a blank line.
 * 2. Otherwise the first sentence of the first line.
 * 3. Tokens, links and Markdown become plain words; `: / \ # ^ [ ] |` are removed.
 * 4. At most TITLE_MAX characters, cut at a word boundary with «…»; no trailing `. , ; :`.
 * 5. Nothing left (only a file or a link) — the file name (fallback) or the link's domain. */
export function titleOf(text: string, fallback = ""): string {
  const lines = text.replace(/\r\n?/gu, "\n").trim().split("\n");
  const first = lines[0] ?? "";
  const explicit = /^#{1,6}\s+\S/u.test(first) || (lines.length > 1 && !lines[1]?.trim());
  const plain = clean(first);
  const title = fitLength(trimTail(explicit ? plain : firstSentence(plain)));
  if (title) return title;
  return fitLength(trimTail(clean(fallback))) || firstDomain(text);
}
