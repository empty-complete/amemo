// Рендер тела записи: markdown-it без HTML, [[ссылки]], выноски, задачи, формулы KaTeX (лениво), санитайз DOMPurify.
// Наружу выходит только очищенный DOM-фрагмент — HTML-строки в React не попадают. Ни число, ни слово, ни ячейка при
// этом не пропадают: чего разбор не понял, стоит как набрано.
import DOMPurify from "dompurify";
import MarkdownIt, {
  type RendererRule,
  type StateBlock,
  type StateCore,
  type StateInline,
  type Token,
} from "markdown-it";
import { i18n } from "../../app/i18n";
import { MARKED, MEASURE, parseCallout, WIKI, wikiParts } from "../../ui/textMarks";
import { MARKS } from "../versions/changes";

type Katex = typeof import("katex").default;
let katexP: Promise<Katex> | null = null;
const loadKatex = () => {
  katexP ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")])
    .then(([m]) => m.default)
    .catch((error) => {
      katexP = null;
      throw error;
    });
  return katexP;
};

/** Адрес ссылки [[…]] по тому, куда она ведёт: «atm:…» или название. */
export type Resolve = (to: string) => string;

const WIKI_HERE = new RegExp(WIKI.source, "y");
function wikiRule(state: StateInline, silent: boolean) {
  WIKI_HERE.lastIndex = state.pos;
  const [all = "", inside = ""] = WIKI_HERE.exec(state.src) ?? [];
  if (!wikiParts(inside).words || state.pos + all.length > state.posMax) return false;
  if (!silent) state.push("wiki_link", "", 0).content = inside;
  state.pos += all.length;
  return true;
}

const MARKED_HERE = new RegExp(MARKED.source, "uy");
/** ==слова== на фоне; внутри — обычная разметка. */
function markedRule(state: StateInline, silent: boolean) {
  if (state.src.charCodeAt(state.pos) !== 0x3d) return false;
  MARKED_HERE.lastIndex = state.pos;
  const all = MARKED_HERE.exec(state.src)?.[0] ?? "";
  const [end, max] = [state.pos + all.length, state.posMax];
  if (!all || end > max) return false;
  if (!silent) {
    state.push("mark_open", "mark", 1);
    state.pos += 2;
    state.posMax = end - 2;
    state.md.inline.tokenize(state);
    state.push("mark_close", "mark", -1);
    state.posMax = max;
  }
  state.pos = end;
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

/** Черта внутри [[…]], пока таблица режется на ячейки: такой же длины, поэтому места остаются. */
const BAR = "\ue001";
function hideBars(state: StateCore) {
  if (state.src.includes(BAR)) return;
  const src = state.src.replace(WIKI, (all) => all.replace(/(?<!\\)\|/g, BAR));
  state.env.bars = src !== state.src;
  state.src = src;
}
function showBars(state: StateCore) {
  if (!state.env.bars) return;
  state.src = state.src.replaceAll(BAR, "|");
  for (const token of state.tokens) {
    token.content = token.content.replaceAll(BAR, "|");
    token.info = token.info.replaceAll(BAR, "|");
  }
}

/** Строки текста, из которых вышел блок, без отступа и знаков цитаты перед ними. */
function linesOf(lines: string[], token: Token) {
  const [from, to] = token.map ?? [0, 0];
  return lines.slice(from, to).map((line) => line.replace(/^[\s>]*/, ""));
}

/** Блок с текстом: абзац, ячейка, заголовок выноски. */
function wrapped(state: StateCore, type: string, tag: string, text: string): [Token, Token, Token] {
  const open = new state.Token(`${type}_open`, tag, 1);
  const inline = new state.Token("inline", "", 0);
  const close = new state.Token(`${type}_close`, tag, -1);
  open.block = true;
  close.block = true;
  inline.content = text;
  inline.children = [];
  return [open, inline, close];
}

/** Ячейки правее шапки: разбор таблицы их отбрасывает, и число пропало бы со страницы. */
function wideRows(state: StateCore) {
  const lines = state.src.split("\n");
  let columns = 0;
  let row = "";
  state.tokens = state.tokens.flatMap((token) => {
    if (token.type === "table_open") columns = 0;
    if (token.type === "th_open") columns++;
    // the head comes first: no column is counted yet, and there is nothing beyond it
    if (token.type === "tr_open") row = columns ? (linesOf(lines, token)[0] ?? "").trim() : "";
    if (token.type !== "tr_close") return [token];
    const cells = row.replace(/^\|/, "").split(/(?<!\\)\|/);
    if (!cells.at(-1)) cells.pop();
    const extra = cells.slice(columns).map((cell) => cell.trim().replaceAll("\\|", "|"));
    if (!extra.some(Boolean)) return [token];
    return [...extra.flatMap((cell) => wrapped(state, "td", "td", cell)), token];
  });
}

/** «[Вн-1]: 3,526» и «[^1]: слово» для Markdown — адреса ссылок, и строка пропадает со страницы. Здесь она стоит
 * текстом, а ссылкой становится только то, у чего и правда есть адрес. */
function keepReferences(state: StateCore) {
  const refs = state.env.references ?? {};
  for (const [label, ref] of Object.entries(refs))
    if (label.startsWith("^") || !/^(?:[a-z][a-z\d+.-]*:|[/#])/i.test(ref.href)) delete refs[label];
  const lines = state.src.split("\n");
  state.tokens = state.tokens.flatMap((token) => {
    if (token.type !== "reference_definition") return [token];
    const text = linesOf(lines, token).join("\n");
    // the first line may begin with the mark of a list item
    const paragraph = wrapped(state, "paragraph", "p", text.slice(text.indexOf("[")));
    paragraph[0].map = token.map;
    return paragraph;
  });
}

/** Цитата, которая начинается с «[!имя]», — выноска: первая строка становится её заголовком. */
function callouts(state: StateCore) {
  const { tokens } = state;
  const out: Token[] = [];
  const tags: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    out.push(token);
    if (token.type === "blockquote_close") token.tag = tags.pop() ?? token.tag;
    if (token.type !== "blockquote_open") continue;
    const text = tokens[i + 1]?.type === "paragraph_open" ? tokens[i + 2] : undefined;
    const [first = "", ...rest] = text?.content.split("\n") ?? [];
    const callout = parseCallout(first);
    if (!text || !callout) {
      tags.push(token.tag);
      continue;
    }
    const empty = !rest.length && tokens[i + 4]?.type === "blockquote_close";
    const folds = !!callout.fold && !empty;
    token.tag = folds ? "details" : "div";
    token.attrs = [
      ["class", "callout"],
      ["data-look", callout.look],
    ];
    if (folds && callout.fold === "+") token.attrPush(["open", ""]);
    tags.push(token.tag);
    const [open, title, close] = wrapped(state, "callout_head", folds ? "summary" : "div", callout.title);
    open.attrs = [["class", "callout__head"]];
    open.block = false;
    const lead = new state.Token("callout_lead", "", 0);
    lead.content = callout.lead;
    out.push(open, lead, title, close);
    // the words of the first paragraph that stood under the title stay a paragraph of their own
    if (rest.length) text.content = rest.join("\n").trimStart();
    else i += 3;
  }
  state.tokens = out;
}

/** Номера списка — те, что набраны («1. 3. 7.»); одинаковые («1. 1. 1.») считает браузер. */
function typedNumbers(state: StateCore) {
  const lists: Token[][] = [];
  for (const token of state.tokens) {
    if (/^(?:ordered|bullet)_list_open$/.test(token.type)) lists.push([]);
    if (token.type === "list_item_open") lists.at(-1)?.push(token);
    if (!/^(?:ordered|bullet)_list_close$/.test(token.type)) continue;
    const items = lists.pop() ?? [];
    let next = Number(items[0]?.info);
    if (token.type !== "ordered_list_close" || items.every((x) => x.info === items[0]?.info)) continue;
    for (const item of items) {
      if (Number(item.info) !== next) item.attrSet("value", item.info);
      next = Number(item.info) + 1;
    }
  }
}

/** «- [ ]» и «- [x]»: на месте знака — квадрат, его не нажимают. Пункт без слов остаётся как набран. */
function tasks(state: StateCore) {
  state.tokens.forEach((token, i) => {
    const item = state.tokens[i - 2];
    const words = token.type === "inline" ? token.children?.[0] : undefined;
    if (words?.type !== "text" || item?.type !== "list_item_open") return;
    const [mark, sign] = /^\[([ xX])\][ \t]+/.exec(words.content) ?? [];
    if (!mark) return;
    words.content = words.content.slice(mark.length);
    const box = new state.Token("task_box", "span", 0);
    box.content = sign === " " ? "" : "x";
    token.children?.unshift(box);
    item.attrSet("class", "task");
  });
}

function build(resolve: Resolve, katex: Katex | null, breaks: boolean) {
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks });
  md.core.ruler.before("block", "text_bars", hideBars);
  md.core.ruler.after("block", "text_blocks", (state) => {
    for (const rule of [wideRows, showBars, keepReferences, callouts, typedNumbers]) rule(state);
  });
  md.core.ruler.after("inline", "text_tasks", tasks);
  md.core.ruler.push("text_headings", headings);
  md.inline.ruler.before("link", "wiki_link", wikiRule);
  md.inline.ruler.before("link", "text_marked", markedRule);
  md.inline.ruler.after("escape", "math_inline", mathInline);
  md.block.ruler.before("fence", "math_block", mathBlock, { alt: ["paragraph"] });
  const esc = md.utils.escapeHtml;
  const tex = (src: string, displayMode: boolean) =>
    katex
      ? katex.renderToString(src, { displayMode, throwOnError: false, output: "htmlAndMathml" })
      : `<code class="tex">${esc(src)}</code>`;
  const content = (t: { content: string }[], i: number) => t[i]?.content ?? "";
  md.renderer.rules.wiki_link = (t, i) => {
    const { to, words } = wikiParts(content(t, i));
    return `<a class="wiki" href="${esc(resolve(to))}" data-wiki="${esc(to)}">${esc(words)}</a>`;
  };
  md.renderer.rules.callout_lead = (t, i) =>
    content(t, i) && `<span data-drawn="">${esc(content(t, i))}</span>`;
  md.renderer.rules.task_box = (t, i) => {
    const done = content(t, i);
    const name = esc(i18n.t(done ? "text.task_done" : "text.task_open"));
    return `<span class="task__box" role="img" aria-label="${name}"${done && " data-done"}></span>`;
  };
  md.renderer.rules.math_inline = (t, i) => tex(content(t, i), false);
  md.renderer.rules.math_block = (t, i) => `${tex(content(t, i), true)}\n`;
  md.renderer.rules.table_open = () => '<div class="prose__table"><table>\n';
  md.renderer.rules.table_close = () => "</table></div>\n";
  // a picture by an address is its words: a page asks nobody by itself (the cleaner would come after the request). On
  // the page of a record the picture or its row stands before them (Pictures.tsx)
  const image = md.renderer.rules.image as RendererRule;
  md.renderer.rules.image = (t, i, options, env, self) => {
    const src = String(t[i]?.attrGet("src") ?? "");
    if (src.startsWith("data:")) return image(t, i, options, env, self);
    const words = t[i]?.children ?? [];
    const plain = esc(self.renderInlineAsText(words, options, env));
    const shown = self.renderInline(words, options, env) || esc(md.normalizeLinkText(src));
    const title = esc(String(t[i]?.attrGet("title") ?? ""));
    const tip = title && ` data-tip="${title}"`;
    const inside = `<span class="pic__at"></span><span class="pic__words">${shown}</span>`;
    return `<span class="pic" data-src="${esc(src)}" data-words="${plain}"${tip}>${inside}</span>`;
  };
  // a page with scripts is code; on the page of a record a row stands in the place of a marked one (text/run.ts). In a
  // list or a quote it stays code
  const fence = md.renderer.rules.fence as RendererRule;
  md.renderer.rules.fence = (t, i, options, env, self) => {
    const code = fence(t, i, options, env, self);
    const token = t[i];
    const runs = token?.level === 0 && token.markup === "```" && token.info === "html run";
    return runs ? code.replace("<pre>", '<pre data-run="">') : code;
  };
  return md;
}

/** Адреса картинок текста — те же, что на его странице в data-src. */
export function pictureAddresses(src: string): string[] {
  if (!src.includes("![")) return [];
  const found = new Set<string>();
  const walk = (tokens: Token[]) => {
    for (const token of tokens) {
      if (token.type === "image") found.add(String(token.attrGet("src") ?? ""));
      if (token.children) walk(token.children);
    }
  };
  walk(build((to) => to, null, true).parse(src, {}));
  return [...found];
}

/** Код одного знака UTF-8 в адресе: от одного до четырёх байтов. */
const CODED =
  /%(?:[0-7][\da-f]|[cd][\da-f]%[89ab][\da-f]|e[\da-f](?:%[89ab][\da-f]){2}|f[0-7](?:%[89ab][\da-f]){3})/gi;

/** Адрес картинки для глаз: весь, без «https://», буквы и цифры — буквами. Остальное остаётся кодом: по этой строке
 * человек решает, что уйдёт на сайт. */
export function addressWords(url: string): string {
  const [, host = "", rest = ""] = /^https:\/\/([^/?#]+)(.*)$/is.exec(url) ?? [];
  if (!host) return url;
  // «пример.рф» — буквами; похожее на чужое имя под латинским окончанием («аpple.com») остаётся кодом
  const site = /\.xn--[^.]+$/i.test(host) ? new MarkdownIt().normalizeLinkText(`//${host}`).slice(2) : host;
  const path = rest.replace(CODED, (code) => {
    try {
      const sign = decodeURIComponent(code);
      return /^[\p{L}\p{N}]$/u.test(sign) && !/\p{Default_Ignorable_Code_Point}/u.test(sign) ? sign : code;
    } catch {
      return code;
    }
  });
  return site + path;
}

/** Рисуется, но не пишется: число не отрывается от своей единицы. Буквы те же — выделение находит своё место. */
function dress(frag: DocumentFragment) {
  const walker = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    if (text.parentElement?.closest("code, a, .katex")) continue;
    for (const found of [...text.data.matchAll(MEASURE)].reverse()) {
      const measure = text.splitText(found.index);
      measure.splitText(found[0].length);
      const whole = document.createElement("span");
      whole.className = "nb";
      measure.replaceWith(whole);
      whole.append(measure);
    }
  }
}

const SIGN = new RegExp(`([${[...MARKS.del, ...MARKS.add].join("")}])`);
/** Changed words between their signs (versions/changes.ts) become <del> and <ins>; the signs are not drawn. */
function drawMarks(box: Node) {
  let mark: HTMLElement | null = null;
  for (const node of [...box.childNodes]) {
    if (!(node instanceof Text)) {
      if (mark) mark.append(node);
      else drawMarks(node);
      continue;
    }
    for (const part of node.data.split(SIGN)) {
      if (part === MARKS.del[1] || part === MARKS.add[1]) mark = null;
      else if (part === MARKS.del[0] || part === MARKS.add[0]) {
        mark = document.createElement(part === MARKS.del[0] ? "del" : "ins");
        node.before(mark);
      } else if (part && mark) mark.append(part);
      else if (part) node.before(part);
    }
    node.remove();
  }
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
 * строка, как в правке; строки файла перенёс его автор, там это пробел, и цитата файла ищется в целом куске текста.
 * marks: в тексте стоят знаки сравнения (markedText).
 */
export async function renderMarkdown(
  src: string,
  resolve: Resolve = (to) => `#${encodeURIComponent(to)}`,
  breaks = true,
  firstLine?: number,
  marks = false,
) {
  const katex = src.includes("$") ? await loadKatex().catch(() => null) : null;
  const md = build(resolve, katex, breaks);
  if (!firstLine) return finished(md.render(src), breaks, marks);
  const env = {};
  const tokens = md.parse(src, env);
  const fragment = finished(md.renderer.render(tokens, md.options, env), breaks, marks);
  let i = 0;
  for (const { map } of partsOf(tokens)) {
    fragment.children[i++]?.setAttribute("data-block", String(firstLine + map[0]));
  }
  return fragment;
}

function finished(html: string, breaks: boolean, marks = false) {
  const frag = clean(html);
  if (marks) drawMarks(frag);
  if (breaks) dress(frag);
  // чужой адрес открывается вне приложения: страница записи остаётся на месте
  for (const a of frag.querySelectorAll<HTMLAnchorElement>("a[href]"))
    if (/^(?:https?:)?\/\//i.test(a.getAttribute("href") ?? "")) {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
  return frag;
}

/** Границы блока в строках исходника (с единицы, обе включены). Простой текст можно оставить строками
 * редактора. Всё остальное рисуется из тех же токенов, что при чтении, вместе со ссылками на другие строки. */
export type MarkdownBlock = {
  first: number;
  last: number;
  tag: string;
  plain: boolean;
  draw: () => DocumentFragment | Promise<DocumentFragment>;
};

const editor = build((to) => `#${encodeURIComponent(to)}`, null, true);
let formulas: ReturnType<typeof build> | undefined;

function drawing(tokens: Token[]) {
  const math = tokens.some(
    (t) => t.type === "math_block" || t.children?.some((part) => part.type === "math_inline"),
  );
  const draw = (md: ReturnType<typeof build>) => finished(md.renderer.render(tokens, md.options), true);
  return () => {
    if (!math) return draw(editor);
    if (formulas) return draw(formulas);
    return loadKatex().then(
      (katex) => {
        formulas ??= build((to) => `#${encodeURIComponent(to)}`, katex, true);
        return draw(formulas);
      },
      () => draw(editor),
    );
  };
}

/** Только верхний уровень: строки пунктов и ячеек входят в свой список или таблицу. */
function* partsOf(tokens: Token[]) {
  let depth = 0;
  let start = 0;
  for (const [i, token] of tokens.entries()) {
    if (!depth) start = i;
    depth += token.nesting;
    if (depth) continue;
    const head = tokens[start];
    if (head?.map) yield { head, map: head.map, start, end: i + 1 };
  }
}

export function markdownBlocks(src: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const tokens = editor.parse(src, {});
  const lines = src.split("\n");
  for (const { head, map, start, end } of partsOf(tokens)) {
    const first = map[0] + 1;
    let last = Math.min(map[1], lines.length);
    // В конце списка разбор может забрать пустые строки следующего промежутка.
    while (last > first && !lines[last - 1]?.trim()) last--;
    const part = tokens.slice(start, end);
    const inline = part[1];
    const words = inline?.children ?? [];
    const plain =
      head.tag === "p" &&
      words.every((t) => t.type === "text" || t.type === "softbreak") &&
      !/\t| {2}/.test(inline?.content ?? "") &&
      words.map((t) => (t.type === "softbreak" ? "\n" : t.content)).join("") ===
        lines.slice(first - 1, last).join("\n");
    const picture = head.tag === "p" && words.length === 1 && words[0]?.type === "image";
    const tag = picture ? "picture" : head.tag || head.type;
    blocks.push({ first, last, tag, plain, draw: drawing(part) });
  }
  return blocks;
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
