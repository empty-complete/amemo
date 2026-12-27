import type { Resolve } from "./markdownRenderer";

const BLOCK = "p, li, th, td";
const CLOSED = "code, pre, a, .katex, .katex-error, .pic, .callout__head, [data-drawn], h1,h2,h3,h4,h5,h6";
const EDGE = String.raw`[\p{L}\p{N}\p{Pd}/…−]`;
const NUMBERS = /^(?:\.\p{N}|(?:[,;]\s*|\s+(?:и|and|или|or)\s+)\p{N})/iu;
const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type Piece = { text: Text; start: number; end: number; closed: boolean };

/** Сервис выбрал вещь и написание. Границы читаем во всём абзаце, даже если жирным набрано полслова. */
export function drawNames(frag: DocumentFragment, names: Record<string, string>, resolve: Resolve) {
  const forms = Object.keys(names).filter((name) => name && /^atm:[\w.-]+$/.test(names[name] ?? ""));
  if (!forms.length) return;
  const either = forms
    .sort((a, b) => b.length - a.length)
    .map(escaped)
    .join("|");
  const pattern = new RegExp(`(?<!${EDGE})(?:${either})(?!${EDGE})`, "gu");
  const blocks = new Map<Element, Piece[]>();
  const walker = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    const block = text.parentElement?.closest(BLOCK);
    if (!block || !text.length) continue;
    const pieces = blocks.get(block) ?? [];
    const start = pieces.at(-1)?.end ?? 0;
    pieces.push({ text, start, end: start + text.length, closed: !!text.parentElement?.closest(CLOSED) });
    blocks.set(block, pieces);
  }

  for (const pieces of blocks.values()) {
    const paragraph = pieces.map((piece) => piece.text.data).join("");
    const seen = new Set<string>();
    const links: { range: Range; link: HTMLAnchorElement }[] = [];
    let index = 0;
    for (const match of paragraph.matchAll(pattern)) {
      const [form] = match;
      const to = names[form];
      const end = match.index + form.length;
      const key = form.toLowerCase().replace(/[\p{Pd}−]/gu, "-");
      if (!to || seen.has(key) || NUMBERS.test(paragraph.slice(end))) continue;
      while ((pieces[index]?.end ?? Infinity) <= match.index) index++;
      const first = pieces[index];
      if (!first || first.closed) continue;
      while ((pieces[index]?.end ?? Infinity) < end && !pieces[index]?.closed) index++;
      const last = pieces[index];
      if (!last || last.closed) continue;
      const href = resolve(to);
      if (!/^(?:#|\/(?![\\/]))/.test(href)) continue;
      const link = document.createElement("a");
      link.className = "wiki";
      link.href = href;
      link.dataset.wiki = to;
      const range = document.createRange();
      range.setStart(first.text, match.index - first.start);
      range.setEnd(last.text, end - last.start);
      links.push({ range, link });
      seen.add(key);
    }
    // С конца, чтобы прежде найденные места и разметка внутри имени остались на месте.
    for (const { range, link } of links.reverse()) {
      link.append(range.extractContents());
      range.insertNode(link);
    }
  }
}
