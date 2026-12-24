// Ответ Каталиста: Markdown → очищенный DOM-фрагмент. markdown-it без HTML (сырой HTML остаётся текстом), DOMPurify
// поверх; заголовки — скромные жирные строки, таблицы — в прокручиваемой обёртке, внешние ссылки — в новом окне.
// После очистки в текстовых узлах: [n] и atm:/ent:/obj: становятся плашками записей, первое употребление слова из
// glossary.json — пометкой с определением. HTML-строки в React не попадают.
import DOMPurify from "dompurify";
import MarkdownIt from "markdown-it";
import type { Term } from "./glossary";

export type Source = { ref: string; label: string };
export type Options = {
  sources: Source[];
  terms: Term[];
  /** адрес записи или файла в приложении (router.buildLocation) */
  href: (ref: string) => string;
  /** подпись записи, когда её нет среди источников ответа (потом подставляется название) */
  unknown: string;
};

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const REFS = new RegExp(
  `\\[(\\d{1,2})\\]|\\b((?:atm|ent|obj):${UUID})\\b`,
  "gi",
);
const SKIP = "a, code, pre, button";

// подряд идущие ссылки «[1], [2], [3]» — список записей: он показывается стопкой карточек, а метки из текста
// убираются; одна ссылка внутри предложения остаётся плашкой с превью
const GROUP = /\s*\[\d{1,2}\](?:\s*(?:,|и|and)?\s*\[\d{1,2}\])+/g;

/** Номера записей (с нуля), процитированных списком: они идут карточками. Одиночные ссылки — плашки. */
export function listed(text: string): number[] {
  return [
    ...new Set(
      (text.match(GROUP) ?? []).flatMap((g) =>
        [...g.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1]) - 1),
      ),
    ),
  ];
}

/** Номера всех процитированных записей (с нуля), в порядке первого упоминания. */
export function citedAll(text: string): number[] {
  return [
    ...new Set(
      [...text.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1]) - 1),
    ),
  ];
}

let md: InstanceType<typeof MarkdownIt> | null = null;
function parser() {
  if (md) return md;
  const it = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: false,
    breaks: false,
  });
  it.renderer.rules.heading_open = () => '<p class="chat-heading"><strong>';
  it.renderer.rules.heading_close = () => "</strong></p>\n";
  it.renderer.rules.table_open = () => '<div class="chat-table"><table>\n';
  it.renderer.rules.table_close = () => "</table></div>\n";
  it.renderer.rules.hr = () => "";
  // картинки из ответа модели не загружаются: остаётся их подпись
  it.renderer.rules.image = (tokens, i) =>
    it.utils.escapeHtml(tokens[i]?.content ?? "");
  md = it;
  return it;
}

function textNodes(root: Node) {
  const nodes: Text[] = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.parentElement?.closest(SKIP)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n as Text);
  return nodes;
}

function chip(ref: string, label: string | null, o: Options) {
  const target = ref.startsWith("ent:") ? `atm:${ref.slice(4)}` : ref;
  const a = document.createElement("a");
  a.className = "chat-ref";
  a.dataset.ref = target;
  a.href = o.href(target);
  a.textContent = label ?? o.unknown;
  if (label == null) a.dataset.pending = "";
  return a;
}

function references(root: DocumentFragment, o: Options) {
  for (const node of textNodes(root)) {
    const text = node.data;
    const out = document.createDocumentFragment();
    let at = 0;
    for (const m of text.matchAll(REFS)) {
      const index = m.index ?? 0;
      let el: HTMLElement | null = null;
      if (m[1]) {
        // [n] без такой записи не показывается текстом: метка просто убирается
        const source = o.sources[Number(m[1]) - 1];
        el = source
          ? chip(source.ref, source.label, o)
          : document.createElement("span");
      } else if (m[2]) {
        const ref = m[2].toLowerCase();
        const known = o.sources.find(
          (s) => s.ref === ref || s.ref === ref.replace(/^ent:/, "atm:"),
        );
        el = chip(ref, known?.label ?? null, o);
      }
      if (!el) continue;
      out.append(text.slice(at, index), el);
      at = index + m[0].length;
    }
    if (at === 0) continue;
    out.append(text.slice(at));
    node.replaceWith(out);
  }
}

const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function marks(root: DocumentFragment, terms: Term[]) {
  for (const term of terms) {
    const forms = [...term.forms]
      .sort((a, b) => b.length - a.length)
      .map(quote);
    const re = new RegExp(
      `(?<![\\p{L}\\p{N}_])(?:${forms.join("|")})(?![\\p{L}\\p{N}_])`,
      "iu",
    );
    for (const node of textNodes(root)) {
      const m = node.data.match(re);
      if (!m || m.index == null) continue;
      const word = node.splitText(m.index);
      word.splitText(m[0].length);
      const mark = document.createElement("button");
      mark.type = "button";
      mark.className = "chat-term";
      mark.dataset.term = term.id;
      mark.textContent = word.data;
      word.replaceWith(mark);
      break;
    }
  }
}

/** Очищенный фрагмент ответа с плашками записей и пометками слов. */
export function renderAnswer(text: string, o: Options): DocumentFragment {
  const html = parser().render(text.replace(GROUP, ""));
  const frag = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ["style", "form", "input"],
  });
  for (const a of frag.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  }
  references(frag, o);
  marks(frag, o.terms);
  return frag;
}
