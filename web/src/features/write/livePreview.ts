// Живой предпросмотр, как в Obsidian: разметка Markdown скрыта везде, кроме строк с курсором; заголовки крупнее,
// [[ссылки]], выноски и формулы $…$ отрисованы. Текст остаётся исходным Markdown — меняется только вид. Без фокуса
// отрисовано всё. Адрес записи внутри [[…]] скрыт всегда. Адрес сайта виден при правке ссылки.
import { syntaxTree } from "@codemirror/language";
import type { EditorState, Range } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { type CalloutLook, MEASURE, parseCallout, WIKI, wikiParts, wikiRef } from "../../ui/textMarks";
import { renderMath } from "../record/markdown";
import { sharedSource } from "./blockPreview";

const hide = Decoration.replace({});
const LINK = Decoration.mark({ class: "cm-lp-wiki" });
/** «[^1]» и «[слова]» без адреса — не ссылка: скобки на месте, черты под словами нет. */
const PLAIN = Decoration.mark({ class: "cm-lp-plain" });
/** Число с единицей: тот же класс, что на странице, поэтому строки рвутся одинаково. */
const WHOLE = Decoration.mark({ class: "nb" });
const CODE = Decoration.mark({ class: "cm-lp-code" });
const QUOTE = Decoration.line({ class: "cm-lp-quote" });
/** Блок кода стоит на своём фоне, строка за строкой. */
const PRE = Decoration.line({ class: "cm-lp-pre" });
/** Слова пункта стоят на 24 px за уровень, знак висит перед ними в своём месте — и на строке с курсором. */
const item = (level: number) =>
  Decoration.line({ class: "cm-lp-li", attributes: { style: `--lp-level: ${level}` } });
// inclusive: the dot that replaces the dash begins where the mark does, and has to stand inside of it
const MARK = Decoration.mark({ class: "cm-lp-mark", inclusive: true });
const callout = (look: CalloutLook, head: boolean) =>
  Decoration.line({ class: `cm-lp-co${head ? " cm-lp-co-head" : ""}`, attributes: { "data-look": look } });
const HEAD = [1, 2, 3, 4, 5, 6].map((n) => Decoration.line({ class: `cm-lp-h cm-lp-h${n}` }));

/** Слова на месте знака: точка пункта, слово выноски без заголовка. */
class Words extends WidgetType {
  constructor(
    readonly words: string,
    readonly name = "",
  ) {
    super();
  }
  eq(o: Words) {
    return o.words === this.words && o.name === this.name;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = this.name;
    s.textContent = this.words;
    return s;
  }
  ignoreEvent() {
    return false;
  }
}

const BULLET = new Words("•", "cm-lp-bullet");
const CHECKED = new Words("✓", "cm-lp-bullet");

class Formula extends WidgetType {
  constructor(readonly tex: string) {
    super();
  }
  eq(o: Formula) {
    return o.tex === this.tex;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-lp-math";
    s.textContent = this.tex;
    void renderMath(this.tex, false)
      .then((f) => s.replaceChildren(f))
      .catch(() => {});
    return s;
  }
  /** Щелчок по формуле ставит курсор — строка раскрывается в исходник. */
  ignoreEvent() {
    return false;
  }
}

/** Номера строк, которых касается выделение; без фокуса — ни одной. */
function activeLines(state: EditorState, focused: boolean) {
  const set = new Set<number>();
  if (!focused) return set;
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) set.add(n);
  }
  return set;
}

function inside(state: EditorState, pos: number, names: RegExp) {
  type Node = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;
  for (let n: Node | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent)
    if (names.test(n.name)) return true;
  return false;
}
const IN_CODE = /^(InlineCode|FencedCode|CodeBlock)$/;

/** Знак «[!имя]» в начале цитаты: какая это выноска и где он стоит. */
function calloutAt(state: EditorState, quote: number) {
  const line = state.doc.lineAt(quote);
  const text = state.sliceDoc(quote, line.to);
  const from = quote + (/^>[ \t]*/.exec(text)?.[0].length ?? 0);
  const found = parseCallout(state.sliceDoc(from, line.to));
  return found && { ...found, line: line.number, from, till: from + found.mark };
}

function preview(view: EditorView): { decorations: DecorationSet; atoms: DecorationSet } {
  const { state } = view;
  const active = sharedSource(state) ?? activeLines(state, view.hasFocus);
  const raw = (pos: number) => active.has(state.doc.lineAt(pos).number);
  const editing = (a: number, b: number) =>
    view.hasFocus && state.selection.ranges.some((r) => r.from <= b && r.to >= a);
  const out: Range<Decoration>[] = [];
  const atoms: Range<Decoration>[] = [];
  const taken: [number, number][] = [];
  const free = (a: number, b: number) => !taken.some(([x, y]) => a < y && b > x);
  const quoted = new Set<number>();
  const callouts = new Map<number, Range<Decoration>>();
  for (const { from, to } of view.visibleRanges) {
    const text = state.sliceDoc(from, to);
    for (const m of text.matchAll(WIKI)) {
      const a = from + m.index;
      const b = a + m[0].length;
      const link = wikiParts(m[1] ?? "");
      if (!link.words || inside(state, a, IN_CODE)) continue;
      taken.push([a, b]);
      const [start, end] = [a + 2 + link.from, a + 2 + link.till];
      const address = link.from > 0 && wikiRef(link.to);
      if (link.from ? editing(a, b) : raw(a)) {
        out.push(LINK.range(a, b));
        if (address) out.push(hide.range(a + 2, start));
      } else out.push(hide.range(a, start), LINK.range(start, end), hide.range(end, b));
      if (address) atoms.push(hide.range(a, start));
    }
    for (const m of text.matchAll(/(?<![\\$])\$([^$\n]+?)\$(?!\$)/g)) {
      const a = from + m.index;
      const b = a + m[0].length;
      if (inside(state, a, IN_CODE) || !free(a, b)) continue;
      taken.push([a, b]);
      if (!raw(a)) out.push(Decoration.replace({ widget: new Formula(m[1] ?? "") }).range(a, b));
    }
    for (const m of text.matchAll(MEASURE)) {
      const a = from + m.index;
      const b = a + m[0].length;
      if (free(a, b) && !inside(state, a, /^(InlineCode|FencedCode|CodeBlock|Link|URL)$/))
        out.push(WHOLE.range(a, b));
    }
    syntaxTree(state).iterate({
      from,
      to,
      enter: (n) => {
        if (n.name === "FencedCode" || n.name === "CodeBlock") {
          const last = state.doc.lineAt(Math.min(n.to, to)).number;
          for (let l = state.doc.lineAt(Math.max(n.from, from)).number; l <= last; l++)
            out.push(PRE.range(state.doc.line(l).from));
          return false;
        }
        if (taken.some(([a, b]) => n.from >= a && n.to <= b)) return false;
        const parent = n.node.parent?.name ?? "";
        const head = n.name.match(/^ATXHeading(\d)$/);
        const deco = head && HEAD[Number(head[1]) - 1];
        if (deco) {
          out.push(deco.range(state.doc.lineAt(n.from).from));
          return;
        }
        if (n.name === "Blockquote") {
          const found = calloutAt(state, n.from);
          if (!found) return;
          const last = state.doc.lineAt(Math.min(n.to, to)).number;
          for (let l = state.doc.lineAt(Math.max(n.from, from)).number; l <= last; l++)
            callouts.set(l, callout(found.look, l === found.line).range(state.doc.line(l).from));
          const word = found.lead ? Decoration.replace({ widget: new Words(found.lead) }) : hide;
          if (!raw(n.from)) out.push(word.range(found.from, found.till));
          return;
        }
        if (n.name === "Link") {
          const [open, close, , end] = n.node.getChildren("LinkMark");
          if (!open || !close || !end) {
            out.push(PLAIN.range(n.from, n.to));
            return;
          }
          if (editing(n.from, n.to)) return;
          out.push(hide.range(open.from, open.to));
          // Скрываем адрес по строкам: плагин не может убрать перевод строки.
          for (let at = close.from; at < end.to; ) {
            const stop = Math.min(end.to, state.doc.lineAt(at).to);
            if (at < stop) out.push(hide.range(at, stop));
            at = stop + 1;
          }
          return;
        }
        if (n.name === "QuoteMark") quoted.add(state.doc.lineAt(n.from).number);
        if (n.name === "InlineCode") out.push(CODE.range(n.from, n.to));
        // знак и пробел после него: «## », «> », «- »
        const withSpace = () => (state.sliceDoc(n.to, n.to + 1) === " " ? n.to + 1 : n.to);
        if (n.name === "ListMark") {
          const line = state.doc.lineAt(n.from).from;
          const indent = /[ \t]*$/.exec(state.sliceDoc(line, n.from))?.[0].length ?? 0;
          let level = 0;
          for (let p = n.node.parent; p; p = p.parent) if (p.name === "ListItem") level++;
          const after = withSpace();
          const task = state.sliceDoc(after, state.doc.lineAt(n.from).to);
          const bullet = n.node.parent?.parent?.name === "BulletList";
          if (!raw(n.from) && bullet && /^\[[xX]\](?:\s|$)/.test(task)) {
            const end = after + 3;
            taken.push([after, end]);
            out.push(item(level).range(line), MARK.range(n.from - indent, end));
            out.push(Decoration.replace({ widget: CHECKED }).range(n.from, end));
            return;
          }
          out.push(item(level).range(line), MARK.range(n.from - indent, after));
        }
        if (raw(n.from)) return;
        if (n.name === "HeaderMark" && parent.startsWith("ATXHeading"))
          out.push(hide.range(n.from, withSpace()));
        else if (n.name === "QuoteMark") out.push(hide.range(n.from, withSpace()));
        else if (n.name === "EmphasisMark") out.push(hide.range(n.from, n.to));
        else if (n.name === "CodeMark" && parent === "InlineCode") out.push(hide.range(n.from, n.to));
        else if (n.name === "ListMark" && n.node.parent?.parent?.name === "BulletList")
          out.push(Decoration.replace({ widget: BULLET }).range(n.from, n.to));
      },
    });
  }
  out.push(...callouts.values());
  for (const l of quoted) if (!callouts.has(l)) out.push(QUOTE.range(state.doc.line(l).from));
  // пустые скрытия (знак без текста) не нужны; строковые украшения стоят в точке начала строки
  const shown = out.filter((r) => r.from < r.to || r.value.spec.class);
  return { decorations: Decoration.set(shown, true), atoms: Decoration.set(atoms, true) };
}

export const livePreview = ViewPlugin.fromClass(
  class {
    drawn: ReturnType<typeof preview>;
    constructor(view: EditorView) {
      this.drawn = preview(view);
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.viewportChanged ||
        sharedSource(u.state) !== sharedSource(u.startState) ||
        u.selectionSet ||
        u.focusChanged ||
        syntaxTree(u.startState) !== syntaxTree(u.state)
      )
        this.drawn = preview(u.view);
    }
  },
  {
    decorations: (v) => v.drawn.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.drawn.atoms ?? Decoration.none),
  },
);
