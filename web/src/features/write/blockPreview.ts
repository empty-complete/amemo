// Блоки, у которых вид зависит от высоты: их даёт состояние, до расчёта видимых строк CodeMirror.
// Курсор внутри блока возвращает исходные строки с обычной разметкой livePreview.
import { EditorSelection, type EditorState, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import { type MarkdownBlock, markdownBlocks } from "../record/markdownRenderer";
import { renderedWords } from "../record/turn";
import { sharedLines } from "./sharedLines";

const focus = StateEffect.define<boolean>();

/** Соседние отступы при чтении схлопываются в больший из двух (record.css). */
function margins(tag: string) {
  switch (tag) {
    case "h2":
      return ["var(--text-section)", "var(--text-after-head)"] as const;
    case "h3":
      return ["var(--text-part)", "var(--text-after-sub)"] as const;
    case "hr":
      return ["var(--text-section)", "var(--text-section)"] as const;
    case "code":
    case "table":
    case "picture":
    case "math_block":
      return ["var(--text-after-head)", "var(--text-part)"] as const;
    default:
      return ["0px", "var(--text-gap)"] as const;
  }
}

/** Щелчок по слову, в том числе в ячейке таблицы. Одинаковые слова находим в порядке чтения. */
function atClick(box: HTMLElement, src: string, event: MouseEvent) {
  const at = document.caretPositionFromPoint?.(event.clientX, event.clientY);
  if (!at || !box.contains(at.offsetNode)) return 0;
  for (const { node, from } of renderedWords(box, src)) if (node === at.offsetNode) return from + at.offset;
  return 0;
}

type Preview = MarkdownBlock & { height?: number };

class Block extends WidgetType {
  constructor(
    readonly block: Preview,
    readonly text: string,
    readonly gap: string,
  ) {
    super();
  }
  get estimatedHeight() {
    return this.block.height ?? -1;
  }
  eq(other: Block) {
    return this.block.first === other.block.first && this.text === other.text && this.gap === other.gap;
  }
  ignoreEvent(event: Event) {
    if (event.type === "dragover" || event.type === "drop") return false;
    if (event.target instanceof Element && event.target.closest("button")) return true;
    return event.type !== "mousedown" && event.type !== "contextmenu";
  }
  toDOM(view: EditorView) {
    const box = document.createElement("div");
    box.className = "prose cm-block";
    box.dataset.block = String(this.block.first);
    box.style.paddingTop = this.gap;
    const drawn = this.block.draw();
    if (drawn instanceof Promise) {
      box.textContent = this.text;
      // turn.ts ждёт рисунок: исходник формулы бывает на строку длиннее её самой
      box.dataset.source = "";
      void drawn.then((fragment) => {
        delete box.dataset.source;
        if (!view.dom.contains(box)) return;
        box.replaceChildren(fragment);
        view.requestMeasure();
      });
    } else box.append(drawn);
    // На сенсорном экране CodeMirror пропускает mousedown после касания.
    box.addEventListener("click", (e) => {
      if ((e.target as Element).closest("button")) return;
      e.preventDefault();
      if (!view.contentDOM.contains(box)) return;
      const anchor = view.state.doc.line(this.block.first).from + atClick(box, this.text, e);
      view.dispatch({ selection: { anchor }, effects: focus.of(true) });
      view.focus();
    });
    return box;
  }
}

type Drawn = { blocks: Preview[]; focused: boolean; open?: Set<number>; decorations: DecorationSet };

function draw(
  state: EditorState,
  blocks: Preview[],
  focused: boolean,
  open = sharedLines(state, blocks),
): Drawn {
  const out: Range<Decoration>[] = [];
  const selected = (line: number, from: number, to: number) =>
    open ? open.has(line) : focused && state.selection.ranges.some((r) => r.from <= to && r.to >= from);
  const { doc } = state;
  let previous = 0;
  let after = "0px";
  const blanks = (end: number, gap: string) => {
    const height = `calc(${gap} / ${end - previous - 1})`;
    for (let n = previous + 1; n < end; n++) {
      const { from, to } = doc.line(n);
      if (selected(n, from, to)) continue;
      const attributes = { style: `--line-gap: ${height}` };
      out.push(Decoration.line({ class: "cm-lp-gap", attributes }).range(from));
    }
  };
  for (const block of blocks) {
    const { first, last, tag } = block;
    const from = doc.line(first).from;
    const to = doc.line(last).to;
    const [above, below] = margins(tag);
    const space = previous ? `max(${after}, ${above})` : "0px";
    const gap = first === previous + 1 ? space : "0px";
    blanks(first, space);
    if (block.plain || selected(first, from, to)) {
      const attributes = { "data-block": String(first), style: `--block-gap: ${gap}` };
      out.push(Decoration.line({ attributes }).range(from));
    } else {
      const widget = new Block(block, state.sliceDoc(from, to), gap);
      out.push(Decoration.replace({ block: true, widget }).range(from, to));
    }
    previous = last;
    after = below;
  }
  if (blocks.length) blanks(doc.lines + 1, "0px");
  return { blocks, focused, open, decorations: Decoration.set(out, true) };
}

const field = StateField.define<Drawn>({
  create: (state) => draw(state, markdownBlocks(state.doc.toString()), false),
  update(value, tr) {
    let { focused, blocks } = value;
    for (const effect of tr.effects) if (effect.is(focus)) focused = effect.value;
    if (tr.isUserEvent("select.pointer")) focused = true;
    if (tr.docChanged) blocks = markdownBlocks(tr.newDoc.toString());
    else if (!value.open && focused === value.focused && !tr.selection) return value;
    if (!value.open) return draw(tr.state, blocks, focused);
    const open = sharedLines(tr.state, blocks, tr);
    const was = value.open;
    if (!tr.docChanged && open && open.size === was.size && [...open].every((n) => was.has(n))) return value;
    return draw(tr.state, blocks, focused, open);
  },
  provide: (f) => EditorView.decorations.from(f, (value) => value.decorations),
});

export function sharedSource(state: EditorState) {
  return state.field(field, false)?.open;
}

function pressed(view: EditorView, event: MouseEvent) {
  const box = event.target instanceof Element && event.target.closest<HTMLElement>(".cm-block");
  if (!box || !view.contentDOM.contains(box)) return;
  const { state } = view;
  const block = state.field(field).blocks.find((b) => b.first === Number(box.dataset.block));
  if (!block) return;
  const from = state.doc.line(block.first).from;
  return from + atClick(box, state.sliceDoc(from, state.doc.line(block.last).to), event);
}

// Ко второму нажатию слово может сдвинуться: перед ним уже стоят знаки Markdown.
const firstPress = new WeakMap<EditorView, number>();
const pointer = EditorView.mouseSelectionStyle.of((view, down) => {
  const first = firstPress.get(view);
  firstPress.delete(view);
  if (down.button !== 0) return null;
  const again = down.detail === 2 && first === view.state.selection.main.head;
  const pos = again ? first : pressed(view, down);
  if (pos === undefined) return null;
  if (down.detail === 1) firstPress.set(view, pos);
  let before = view.state.selection;
  let start = (down.detail === 2 && view.state.wordAt(pos)) || EditorSelection.cursor(pos);
  return {
    get(event, extend, multiple) {
      let range = start;
      if (event !== down) {
        const head = pressed(view, event) ?? view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
        range = start.extend(head);
      }
      if (extend) return before.replaceRange(before.main.extend(range.from, range.to));
      return multiple ? before.addRange(range) : EditorSelection.create([range]);
    },
    update(update) {
      if (!update.docChanged) return;
      before = before.map(update.changes);
      start = start.map(update.changes);
    },
  };
});

/** Вверх и вниз CodeMirror обычно обходит блоки без остановки. Здесь в них тоже можно писать. */
function enterBlock(view: EditorView, down: boolean) {
  const { state } = view;
  const cursor = state.selection.main;
  if (!cursor.empty) return false;
  const line = state.doc.lineAt(cursor.head);
  const number = line.number + (down ? 1 : -1);
  const next = state.field(field).blocks.find((block) => (down ? block.first : block.last) === number);
  if (!next || next.plain) return false;
  if (view.moveToLineBoundary(cursor, down).head !== (down ? line.to : line.from)) return false;
  const target = state.doc.line(number);
  const anchor = Math.min(target.to, target.from + cursor.head - line.from);
  view.dispatch({ selection: { anchor }, scrollIntoView: true });
  return true;
}

/** Ctrl+E начинает с конца первого видимого абзаца, если здесь ещё не писали. У новой записи блоков нет: с начала. */
export function paragraphEnd(view: EditorView, line: number) {
  const blocks = view.state.field(field, false)?.blocks ?? [];
  const paragraph =
    blocks.find((b) => b.first >= line && b.tag === "p") ?? blocks.find((b) => b.first >= line);
  return paragraph ? view.state.doc.line(paragraph.last).to : 0;
}

export function blockPreview(rows?: ReadonlyMap<number, { height: number }>) {
  return [
    field.init((state) => {
      const blocks: Preview[] = markdownBlocks(state.doc.toString());
      for (const block of blocks) block.height = rows?.get(block.first)?.height;
      return draw(state, blocks, false);
    }),
    EditorView.focusChangeEffect.of((_, focused) => focus.of(focused)),
    pointer,
    EditorView.domEventHandlers({
      dragover(event) {
        // На виджете браузер сам не предлагает вставку. Место и содержимое берёт обычный drop CodeMirror.
        return event.target instanceof Element && !!event.target.closest(".cm-block");
      },
      contextmenu(event, view) {
        const anchor = pressed(view, event);
        if (anchor !== undefined) {
          view.dispatch({ selection: { anchor }, userEvent: "select.pointer" });
          view.focus();
        }
        return false;
      },
      compositionstart(_, view) {
        // IME может начать ввод до того, как дошло уведомление о фокусе.
        if (!view.state.field(field).focused) view.dispatch({ effects: focus.of(true) });
        return false;
      },
    }),
    keymap.of([
      { key: "ArrowUp", run: (view) => enterBlock(view, false) },
      { key: "ArrowDown", run: (view) => enterBlock(view, true) },
    ]),
  ];
}
