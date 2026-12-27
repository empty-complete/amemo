// Рендер тела записи: markdown-it без HTML, [[ссылки]], формулы KaTeX (лениво), санитайз DOMPurify.
// Наружу выходит только очищенный DOM-фрагмент — HTML-строки в React не попадают.
import DOMPurify from "dompurify";
import MarkdownIt, { type StateBlock, type StateCore, type StateInline } from "markdown-it";

type Katex = typeof import("katex").default;
let katexP: Promise<Katex> | null = null;
const loadKatex = () => {
  katexP ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([m]) => m.default);
  return katexP;
};

export type Resolve = (label: string) => string;

function wikiRule(state: StateInline, silent: boolean) {
  const src = state.src;
  const pos = state.pos;
  if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5b) return false;
  const end = src.indexOf("]]", pos + 2);
  if (end < 0) return false;
  const label = src.slice(pos + 2, end);
  if (!label.trim() || label.includes("\n") || label.includes("[")) return false;
  if (!silent) state.push("wiki_link", "", 0).content = label;
  state.pos = end + 2;
  return true;
}

function mathInline(state: StateInline, silent: boolean) {
  const src = state.src;
  const pos = state.pos;
  if (src.charCodeAt(pos) !== 0x24 || src.charCodeAt(pos + 1) === 0x24) return false;
  if (/\s/.test(src[pos + 1] ?? " ")) return false;
  let end = src.indexOf("$", pos + 1);
  while (end >= 0 && src[end - 1] === "\\") end = src.indexOf("$", end + 1);
  if (end < 0 || /\s/.test(src[end - 1] ?? " ") || /\d/.test(src[end + 1] ?? "")) return false;
  if (!silent) state.push("math_inline", "", 0).content = src.slice(pos + 1, end);
  state.pos = end + 1;
  return true;
}

function mathBlock(state: StateBlock, startLine: number, endLine: number, silent: boolean) {
  const lineText = (n: number) =>
    state.src.slice((state.bMarks[n] ?? 0) + (state.tShift[n] ?? 0), state.eMarks[n]);
  const first = lineText(startLine);
  if (!first.startsWith("$$")) return false;
  if (silent) return true;
  let content = first.slice(2);
  let line = startLine;
  if (content.trimEnd().endsWith("$$") && content.trim().length > 2) {
    content = content.trimEnd().slice(0, -2);
  } else {
    const parts = [content];
    for (line = startLine + 1; line < endLine; line++) {
      const t = lineText(line);
      if (t.trimEnd().endsWith("$$")) {
        parts.push(t.trimEnd().slice(0, -2));
        break;
      }
      parts.push(t);
    }
    content = parts.join("\n");
  }
  state.line = line + 1;
  const token = state.push("math_block", "", 0);
  token.block = true;
  token.content = content.trim();
  token.map = [startLine, state.line];
  return true;
}

/** Заголовок страницы — название записи, поэтому заголовки текста начинаются с h2: «#» и «##» — h2, глубже — h3. */
function headings(state: StateCore) {
  for (const token of state.tokens)
    if (token.type === "heading_open" || token.type === "heading_close")
      token.tag = token.tag === "h1" || token.tag === "h2" ? "h2" : "h3";
}

function build(resolve: Resolve, katex: Katex | null, breaks: boolean) {
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks });
  md.core.ruler.push("text_headings", headings);
  md.inline.ruler.before("link", "wiki_link", wikiRule);
  md.inline.ruler.after("escape", "math_inline", mathInline);
  md.block.ruler.before("fence", "math_block", mathBlock, { alt: ["paragraph"] });
  const esc = md.utils.escapeHtml;
  const tex = (src: string, displayMode: boolean) =>
    katex
      ? katex.renderToString(src, { displayMode, throwOnError: false, output: "htmlAndMathml" })
      : `<code class="tex">${esc(src)}</code>`;
  const content = (t: { content: string }[], i: number) => t[i]?.content ?? "";
  md.renderer.rules.wiki_link = (t, i) =>
    `<a class="wiki" href="${esc(resolve(content(t, i)))}">${esc(content(t, i))}</a>`;
  md.renderer.rules.math_inline = (t, i) => tex(content(t, i), false);
  md.renderer.rules.math_block = (t, i) => `${tex(content(t, i), true)}\n`;
  md.renderer.rules.table_open = () => '<div class="prose__table"><table>\n';
  md.renderer.rules.table_close = () => "</table></div>\n";
  return md;
}

const MATHML = [
  "math",
  "semantics",
  "annotation",
  "mrow",
  "mi",
  "mo",
  "mn",
  "msub",
  "msup",
  "msubsup",
  "mfrac",
  "msqrt",
  "mroot",
  "mspace",
  "mtext",
  "mover",
  "munder",
  "mstyle",
  "mpadded",
  "mtable",
  "mtr",
  "mtd",
];

/**
 * Markdown → очищенный DocumentFragment. KaTeX грузится, только если в тексте есть «$». breaks: перевод строки — новая
 * строка, как в правке; строки файла перенёс его автор, там это пробел.
 */
export async function renderMarkdown(
  src: string,
  resolve: Resolve = (l) => `#${encodeURIComponent(l)}`,
  breaks = true,
) {
  const katex = src.includes("$") ? await loadKatex() : null;
  const frag = clean(build(resolve, katex, breaks).render(src));
  // чужой адрес открывается вне приложения: страница записи остаётся на месте
  for (const a of frag.querySelectorAll<HTMLAnchorElement>("a[href]"))
    if (/^(?:https?:)?\/\//i.test(a.getAttribute("href") ?? "")) {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
  return frag;
}

/** Формула LaTeX отдельно от текста (content.formula, обозначения): очищенный фрагмент, KaTeX — лениво. */
export async function renderMath(latex: string, display: boolean) {
  const katex = await loadKatex();
  return clean(
    katex.renderToString(latex, { displayMode: display, throwOnError: false, output: "htmlAndMathml" }),
  );
}

function clean(html: string): DocumentFragment {
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ADD_TAGS: MATHML,
    ADD_ATTR: [
      "aria-hidden",
      "encoding",
      "mathvariant",
      "stretchy",
      "fence",
      "separator",
      "lspace",
      "rspace",
      "width",
      "height",
      "depth",
      "columnalign",
      "displaystyle",
      "scriptlevel",
    ],
  });
  // no fragment at all: the sanitizer found nothing it could read
  return fragment ?? document.createDocumentFragment();
}
