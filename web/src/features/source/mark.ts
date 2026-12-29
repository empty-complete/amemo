import { findQuote, type Pos } from "./quote";

/** Обернуть диапазон [start, end) по элементам-спанам в <mark>; вернуть первый mark. Каждый спан — один текстовый узел (как у pdf.js). */
export function markRange(els: HTMLElement[], start: Pos, end: Pos): HTMLElement | null {
  let first: HTMLElement | null = null;
  for (let s = start.span; s <= end.span; s++) {
    const el = els[s];
    const node = el?.firstChild;
    if (!el || !node || node.nodeType !== Node.TEXT_NODE) continue;
    const text = node.textContent ?? "";
    const from = s === start.span ? start.offset : 0;
    const to = s === end.span ? Math.min(end.offset, text.length) : text.length;
    if (to <= from) continue;
    const mark = document.createElement("mark");
    mark.className = "q";
    mark.textContent = text.slice(from, to);
    el.replaceChildren(text.slice(0, from), mark, text.slice(to));
    first ??= mark;
  }
  return first;
}

/** Прокрутить к элементу только внутри ближайшего прокручиваемого контейнера — страница не двигается. */
export function scrollWithin(el: HTMLElement | null) {
  if (!el) return;
  let box = el.parentElement;
  while (
    box &&
    !(box.scrollHeight > box.clientHeight && /(auto|scroll)/.test(getComputedStyle(box).overflowY))
  ) {
    box = box.parentElement;
  }
  if (!box || box === document.scrollingElement || box === document.body) return;
  const a = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  box.scrollTop += a.top - b.top - (b.height - a.height) / 2;
}

/** Внутри абзаца слово может делиться на несколько узлов. Пробел добавляем только между абзацами. */
export function quoteIn(root: HTMLElement, quote: string | string[]) {
  if (!quote.length) return null;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const nodes: Text[] = [];
  const spans: string[] = [];
  const breaks = new Set<number>();
  let block: Element | null = null;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n instanceof HTMLBRElement) breaks.add(nodes.length - 1);
    if (!(n instanceof Text) || !n.data) continue;
    const parent = n.parentElement;
    if (!parent || parent.closest("style, script, [data-drawn], .katex-mathml")) continue;
    const next = parent.closest("p, li, td, th, h1, h2, h3, h4, h5, h6, div, pre");
    if (next !== block) breaks.add(nodes.length - 1);
    block = next;
    nodes.push(n);
    spans.push(n.data);
  }
  const hit = findQuote(spans, quote, breaks);
  return hit && { ...hit, nodes };
}

export function markQuote(root: HTMLElement, quote: string | string[]): HTMLElement | null {
  const hit = quoteIn(root, quote);
  if (!hit) return null;
  const { start, end, nodes } = hit;
  let first: HTMLElement | null = null;
  for (let i = start.span; i <= end.span; i++) {
    const node = nodes[i];
    if (!node?.data.trim()) continue;
    const range = document.createRange();
    range.setStart(node, i === start.span ? start.offset : 0);
    range.setEnd(node, i === end.span ? end.offset : node.length);
    const mark = document.createElement("mark");
    mark.className = "docx__quote";
    range.surroundContents(mark);
    first ??= mark;
  }
  return first;
}
