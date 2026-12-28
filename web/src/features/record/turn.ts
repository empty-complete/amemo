// The last frame stays still while the other face is being drawn. Never keep a second live editor:
// leaving the page, the shared room and the end of the session must each have just one listener.
import type { EditorView } from "@codemirror/view";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { loadDraft } from "../write/drafts";

export function preloadEditor() {
  // A failed preload must not interrupt reading. The editor itself has the page's error boundary.
  void import("../write/BodyEditor").catch(() => {});
}

type Position = { top: number; head?: number };
type Caret = { source: string; offset: number; y: number };
type Frame = {
  copy: HTMLElement;
  timer?: number;
  writing: boolean;
  line?: number;
  scroll: number;
  rows: Map<number, { y: number; height: number }>;
  caret?: Caret;
  folds: Map<string, boolean>;
  sizes: Map<string, number>;
};
type Turn = {
  page: string;
  draft: string;
  frame?: Frame;
  editor?: EditorView;
  keyboard?: boolean;
  focus?: () => void;
  restored?: boolean;
};

const turns = new WeakMap<HTMLElement, Turn>();
// Allow a slow first editor load, but never hide the page indefinitely if neither side reports ready.
const HOLD_MS = 10_000;
// Only coordinates, in this window. A text taken up again may have come from a different tab.
const positions = new Map<string, Position>();
const session = (turn: Turn) => loadDraft(turn.draft)?.session?.id;
/** The window as at its start (tests). */
export const forgetPlaces = () => positions.clear();

// Of the last texts that wait they stay in the browser as well: the window may be closed over one.
const PLACES = "amemo.places";
const TEXTS = 16;
function kept(): Record<string, Position> {
  try {
    return JSON.parse(localStorage.getItem(PLACES) ?? "{}");
  } catch {
    return {};
  }
}
function keep(id: string, pos: Position) {
  const { [id]: _was, ...others } = kept();
  const last = Object.entries({ ...others, [id]: pos }).slice(-TEXTS);
  try {
    localStorage.setItem(PLACES, JSON.stringify(Object.fromEntries(last)));
  } catch {
    // the browser is full: this window knows it
  }
}

/** Where one was in the text of this page: by its session, else by the page itself. */
function placeOf(turn: Turn): Position | undefined {
  const id = session(turn);
  return (id && (positions.get(id) ?? kept()[id])) || positions.get(turn.page);
}

/** What scrolls the page of a record: the page itself, in a narrow window the whole body. */
export function scrollBox(note: HTMLElement) {
  if (getComputedStyle(note).overflowY !== "visible") return note;
  const main = note.closest("main");
  return main && getComputedStyle(main).overflowY !== "visible" ? main : document.body;
}

function remember(note: HTMLElement, turn: Turn) {
  const id = session(turn);
  const head = turn.editor?.state.selection.main.head ?? placeOf(turn)?.head;
  const pos = { top: scrollBox(note).scrollTop, head };
  positions.set(turn.page, pos);
  if (id) {
    positions.set(id, pos);
    keep(id, pos);
  }
  while (positions.size > 128) positions.delete(positions.keys().next().value ?? "");
}

// the lead over the text (RecordBody) is not a field of the editor
const read = ":scope > .rec__col > .rec__text > .prose:not(.rec__lead)";
const field = ":scope > .rec__col > .editor .bodyedit";
const edit = `${field} .cm-content`;

// A deviation has two named texts. The first field alone is the body held in CodeMirror.
function bodyOf(outer: HTMLElement) {
  return outer.querySelector<HTMLElement>(":scope > .prose[data-body]") ?? outer;
}

function blocks(text: HTMLElement) {
  return [...text.querySelectorAll<HTMLElement>(":scope > [data-block]")];
}

// A callout can itself be the reading block. In the editor some blocks have only source lines or no DOM.
function* callouts(text: HTMLElement) {
  let previous: HTMLElement | undefined;
  let index = 0;
  for (const el of text.querySelectorAll("details")) {
    const block = el.closest<HTMLElement>("[data-block]");
    if (block?.parentElement !== text) continue;
    if (block !== previous) index = 0;
    previous = block;
    yield { el, key: `${block.dataset.block}:${index++}` };
  }
}

function words(block: HTMLElement) {
  return block.classList.contains("cm-block") ? (block.firstElementChild ?? block) : block;
}

/** A rendered block may start below a gap even when there is no empty line in the source. */
function top(block: HTMLElement) {
  const y = words(block).getBoundingClientRect().top;
  return block.classList.contains("cm-line") ? y + Number.parseFloat(getComputedStyle(block).paddingTop) : y;
}

/** Visible words in source order. The same words can occur in more than one cell or list item. */
export function* renderedWords(box: HTMLElement, source: string) {
  const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  let start = 0;
  while (texts.nextNode()) {
    const node = texts.currentNode as Text;
    if (!node.data.trim() || node.parentElement?.closest("[data-drawn], .katex-mathml")) continue;
    const from = source.indexOf(node.data, start);
    if (from < 0) continue;
    yield { node, from };
    start = from + node.length;
  }
}

/** A link with its address out can wrap onto another line. Anchor the letter, if it is still visible. */
function atCaret(block: HTMLElement, caret: Caret) {
  for (const { node, from } of renderedWords(block, caret.source)) {
    const offset = caret.offset - from;
    if (offset < 0 || offset > node.length) continue;
    const range = document.createRange();
    const at = Math.min(offset, node.length - 1);
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    const rect = range.getBoundingClientRect();
    if (rect.height) return rect.top - caret.y;
  }
}

function snapshot(note: HTMLElement, turn: Turn, writing: boolean) {
  const outer = note.querySelector<HTMLElement>(writing ? read : edit);
  if (!outer || !outer.clientWidth) return;
  const text = writing ? bodyOf(outer) : outer;
  const box = scrollBox(note);
  const edge = Math.max(0, box.getBoundingClientRect().top);
  const list = blocks(text);
  const rows: Frame["rows"] = new Map();
  let index = -1;
  for (const [i, el] of list.entries()) {
    const rect = words(el).getBoundingClientRect();
    const y = top(el);
    rows.set(Number(el.dataset.block), { y, height: rect.bottom - y });
    if (index < 0 && rect.bottom > edge && y < edge + box.clientHeight) index = i;
  }
  const cursor = turn.editor;
  let caret: Caret | undefined;
  if (!writing && cursor?.hasFocus) {
    const head = cursor.state.selection.main.head;
    const rect = cursor.coordsAtPos(head);
    const at = list.findLastIndex((el) => cursor.posAtDOM(el) <= head);
    const line = list[at];
    if (line && rect && rect.top >= edge && rect.bottom <= edge + box.clientHeight) {
      index = at;
      const from = cursor.posAtDOM(line);
      const source = cursor.state.sliceDoc(from, cursor.state.doc.lineAt(head).to);
      caret = { source, offset: head - from, y: rect.top };
    }
  }
  const block = list[index];
  const sizes = new Map<string, number>();
  for (const pic of text.querySelectorAll<HTMLElement>(".pic[data-state]"))
    sizes.set(pic.dataset.src ?? "", pic.getBoundingClientRect().height);
  const rect = note.getBoundingClientRect();
  const copy = note.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.removeAttribute("aria-labelledby");
  copy.classList.add("rec__page--still");
  for (const el of copy.querySelectorAll("[id]")) el.removeAttribute("id");
  // a page with scripts stays with the text that goes: its address opens once
  for (const el of copy.querySelectorAll("iframe")) el.removeAttribute("src");
  Object.assign(copy.style, {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  });
  return {
    copy,
    writing,
    caret,
    line: block ? Number(block.dataset.block) : undefined,
    scroll: box.scrollTop,
    rows,
    folds: new Map([...callouts(text)].map(({ el, key }) => [key, el.open])),
    sizes,
  };
}

function rowAt(text: HTMLElement, line: number) {
  return text.querySelector<HTMLElement>(`:scope > [data-block="${line}"]`);
}

function release(note: HTMLElement, turn: Turn) {
  window.clearTimeout(turn.frame?.timer);
  turn.frame?.copy.remove();
  turn.frame = undefined;
  note.removeAttribute("data-turn");
}

/** Source can replace even the loading placeholder, before there is an editor to unmount. */
export function sourceOpened(root: HTMLElement) {
  const note = root.closest<HTMLElement>(".rec__page");
  const turn = note && turns.get(note);
  if (note && turn?.frame?.writing) release(note, turn);
}

/** The fields can still take more room than their reading rows. Keep the line in the same place
 * by moving the pane, including on a phone where it is the body that scrolls. */
function show(note: HTMLElement, turn: Turn, text: HTMLElement) {
  const box = scrollBox(note);
  const frame = turn.frame;
  if (!frame) {
    if (!turn.restored) {
      turn.restored = true;
      const pos = placeOf(turn);
      if (pos) box.scrollTop = pos.top;
    }
    return;
  }
  const { writing, folds, sizes } = frame;
  for (const { el, key } of callouts(text)) {
    const open = folds.get(key);
    if (open !== undefined) el.open = open;
  }
  // Pictures are portals. Leave their measured room for them until the portal has mounted.
  for (const pic of text.querySelectorAll<HTMLElement>(".pic")) {
    const height = sizes.get(pic.dataset.src ?? "");
    if (height) pic.style.setProperty("--held-picture", `${height}px`);
  }
  const line = frame.line === undefined ? null : rowAt(text, frame.line);
  // A repeated title can disappear on the way back. Use the next common line if there is one.
  const next = !writing && frame.line !== undefined ? frame.line : undefined;
  const anchor = line ?? (next && blocks(text).find((el) => Number(el.dataset.block) > next));
  const row = anchor && frame.rows.get(Number(anchor.dataset.block));
  const shift = line && frame.caret && atCaret(line, frame.caret);
  const wanted = anchor && row ? box.scrollTop + (shift ?? top(anchor) - row.y) : frame.scroll;
  if (writing && wanted > box.scrollHeight - box.clientHeight) {
    // A short note may not even fill the pane. Measure the unused space before trimming the extra room.
    const height = Math.ceil(wanted + box.clientHeight);
    note.dataset.tail = "";
    note.style.setProperty("--turn-tail", `${height}px`);
    const spare = box.scrollHeight - box.clientHeight - wanted;
    note.style.setProperty("--turn-tail", `${Math.ceil(height - spare)}px`);
  }
  if (writing && wanted < 0) note.style.setProperty("--turn-lead", `${-wanted}px`);
  // Back in reading there is no extra space under a short text.
  box.scrollTop = writing ? wanted : Math.max(0, Math.min(wanted, box.scrollHeight - box.clientHeight));
  release(note, turn);
  turn.restored = true;
}

/** Called after the cleaned fragment has replaced the old text. */
export function readingReady(text: HTMLElement) {
  const note = text.closest<HTMLElement>(".rec__page");
  const turn = note && turns.get(note);
  const outer = text.closest<HTMLElement>(".rec__text > .prose");
  if (!note || !turn || turn.frame?.writing || !outer) return;
  const body = bodyOf(outer);
  if (body === outer || body === text) show(note, turn, body);
}

/** A hidden field cannot receive focus. The first lazy editor may not even have mounted yet. */
export function afterTurn(root: HTMLElement, focus: () => void) {
  const note = root.closest<HTMLElement>(".rec__page");
  const turn = note && turns.get(note);
  if (!turn || (!turn.frame?.writing && (turn.editor || !root.querySelector(".bodyedit")))) {
    focus();
    return;
  }
  turn.focus = focus;
  return () => {
    if (turn.focus === focus) turn.focus = undefined;
  };
}

/** Heights from the last reading frame are available before CodeMirror builds its first viewport. */
export function readingRows(host: HTMLElement) {
  const note = host.closest<HTMLElement>(".rec__page");
  return note ? turns.get(note)?.frame?.rows : undefined;
}

/** Wait for CodeMirror to measure the real lines, including its block widgets. */
export function editorReady(view: EditorView, firstParagraph?: (line: number) => number) {
  const note = view.dom.closest<HTMLElement>(".rec__page");
  const turn = note && turns.get(note);
  if (!note || !turn) return;
  turn.editor = view;
  if (firstParagraph) {
    const head = placeOf(turn)?.head ?? firstParagraph(turn.frame?.line ?? 1);
    view.dispatch({ selection: { anchor: Math.min(head, view.state.doc.length) } });
  }
  const frame = turn.frame;
  const line = frame?.line;
  const row = line && frame?.rows.get(line);
  let again = 0;
  let left = 20;
  let steady = false;
  let done = false;
  const waiting = () => !done && view.dom.isConnected && turn.editor === view && turn.frame === frame;
  const finish = (align: boolean) => {
    done = true;
    cancelAnimationFrame(again);
    if (align) show(note, turn, view.contentDOM);
    else release(note, turn);
    // A field named by the service takes precedence over the keyboard shortcut.
    queueMicrotask(() => {
      if (turn.editor !== view || turn.frame) return;
      if (turn.focus) turn.focus();
      else if (turn.keyboard) view.focus();
      turn.focus = undefined;
      turn.keyboard = false;
    });
  };
  const measure = () => {
    if (!waiting()) return;
    if (!left) return finish(false);
    left--;
    view.requestMeasure({
      key: measure,
      read: () => {
        if (!waiting() || !line || !row || line > view.state.doc.lines) return;
        const el = rowAt(view.contentDOM, line);
        const pos = view.state.doc.line(line).from;
        // A selected line can be in the DOM on its own, still outside the measured viewport.
        const here = el && pos >= view.viewport.from && pos <= view.viewport.to;
        const y = el ? top(el) : view.documentTop + view.lineBlockAt(pos).top;
        return { by: y - row.y, here, drawn: !!el };
      },
      write: (at) => {
        if (!waiting()) return;
        // A formula comes a moment after the words. The source in its place can take more lines, and the extra room
        // measured with it would be too small. A library that is slow to load does not hold the page for long.
        if (left > 5 && view.contentDOM.querySelector(".cm-block[data-source]")) return;
        if (at && left && (!at.here || Math.abs(at.by) > 1)) {
          const box = scrollBox(note);
          const old = box.scrollTop;
          box.scrollTop += at.by;
          if (!at.here || box.scrollTop !== old) return;
        }
        if (!at && frame && left && !steady) {
          // With no common line the pane keeps its place, also after CodeMirror has measured the lines above.
          const box = scrollBox(note);
          const to = Math.min(frame.scroll, box.scrollHeight - box.clientHeight);
          steady = Math.abs(box.scrollTop - to) <= 1;
          if (!steady) box.scrollTop = to;
          return;
        }
        finish(!at || at.drawn);
      },
    });
    // The viewport can change throughout a measure loop, in which case CodeMirror skips the callback.
    again = requestAnimationFrame(measure);
  };
  measure();
  return () => {
    done = true;
    cancelAnimationFrame(again);
    if (turn.editor !== view) return;
    if (note.isConnected && !turn.frame) remember(note, turn);
    turn.editor = undefined;
    // A shared editor can take over in this same commit.
    if (frame?.writing && turn.frame === frame) {
      queueMicrotask(() => {
        if (!turn.editor && turn.frame === frame) release(note, turn);
      });
    }
  };
}

export function useTurn(
  page: string,
  draft: string,
  writing: boolean,
  change: (next: boolean) => void,
  enabled: boolean,
  /** Another screen stands in the place of the page for a while (the joining). */
  away = false,
) {
  const ref = useRef<HTMLElement>(null);
  const turn = useRef<Turn>({ page, draft });
  const keyboard = useCallback(() => {
    turn.current.keyboard = true;
  }, []);
  const setEditing = useCallback(
    (next: boolean) => {
      const note = ref.current;
      const here = turn.current;
      if (note) {
        release(note, here);
        remember(note, here);
        here.frame = snapshot(note, here, next);
      }
      change(next);
    },
    [change],
  );
  /** The page goes for that screen: it comes back where it stood. */
  const leave = useCallback(() => {
    if (ref.current) remember(ref.current, turn.current);
    turn.current.restored = false;
  }, []);
  // the window is closed over the page: nothing is unmounted then
  useEffect(() => {
    const close = () => ref.current && remember(ref.current, turn.current);
    window.addEventListener("pagehide", close);
    return () => window.removeEventListener("pagehide", close);
  }, []);
  useEffect(() => {
    if (!enabled || !window.requestIdleCallback) return;
    const id = window.requestIdleCallback(preloadEditor);
    return () => window.cancelIdleCallback(id);
  }, [enabled]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page that comes back is another element
  useLayoutEffect(() => {
    const note = ref.current;
    if (!note) return;
    const here = turn.current;
    if (here.page !== page) here.restored = false;
    here.page = page;
    here.draft = draft;
    turns.set(note, here);
    return () => {
      if (note.isConnected) remember(note, here);
      release(note, here);
      turns.delete(note);
    };
  }, [page, draft, away]);
  useLayoutEffect(() => {
    const note = ref.current;
    const here = turn.current;
    const frame = here.frame;
    if (!note || !frame || frame.writing !== writing) return;
    note.removeAttribute("data-tail");
    note.style.removeProperty("--turn-tail");
    note.style.removeProperty("--turn-lead");
    if (!note.querySelector(writing ? field : read)) {
      release(note, here);
      return;
    }
    note.dataset.turn = "";
    note.after(frame.copy);
    frame.timer = window.setTimeout(() => {
      if (here.frame === frame) release(note, here);
    }, HOLD_MS);
    if (scrollBox(note) === note) frame.copy.scrollTop = positions.get(here.page)?.top ?? 0;
  }, [writing]);
  return { ref, setEditing, keyboard, leave };
}
