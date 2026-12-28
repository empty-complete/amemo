// Редактор тела: CodeMirror 6 с подсветкой Markdown, панелью, меню по правой кнопке и клавишами; подсказки [[ @ #.
// Лениво.
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  closeCompletion,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, isolateHistory } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import {
  Compartment,
  EditorSelection,
  EditorState,
  type Extension,
  Prec,
  Transaction,
} from "@codemirror/state";
import { EditorView, keymap, placeholder as ph } from "@codemirror/view";
import {
  forwardRef,
  lazy,
  Suspense,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { shortcuts } from "../../app/shortcuts";
import { pictureAddresses } from "../record/markdownRenderer";
import { editorReady, readingRows } from "../record/turn";
import { markdownStyle } from "../text/markdownStyle";
import { type TextStyle, textAttributes } from "../text/textStyle";
import { blockPreview, paragraphEnd } from "./blockPreview";
import { livePreview } from "./livePreview";

const Pictures = lazy(() => import("../record/Pictures").then((m) => ({ default: m.Pictures })));

export interface BodyEditorApi {
  wrap: (before: string, after?: string) => void;
  line: (prefix: string) => void;
  heading: (level: number) => void;
  /** A point in the window, a position in the text, or its end. */
  focus: (at?: { x: number; y: number } | number | "end") => void;
  /** Выделенный текст («» — ничего не выделено). */
  selection: () => string;
  cut: (onWriteFailed: () => void) => Promise<void>;
  /** Заменить выделение (или вставить в курсор) текстом. pasted — текст из буфера обмена, а не с панели. */
  insert: (text: string, pasted?: boolean) => void;
  selectAll: () => void;
  /** The text with the cursor as they are now: the shared editor takes both over (live/Together.tsx). */
  state: () => { text: string; anchor: number; head: number; focused: boolean } | null;
}

/** One press in the voice strip is one step back, even between two typed letters. */
export type VoiceField = {
  view: EditorView;
  source?: true;
  apply: (changes: { from: number; to: number; insert: string }[], anchor?: number) => void;
};

/** Подсказка-запись: ссылка и подпись; выбор вставляет [[подпись]] и сообщает ссылку (onPick). */
export type Hit = { ref: string; label: string };

export interface Suggest {
  records: (q: string) => Promise<Hit[]>;
  objects: (q: string) => Promise<Hit[]>;
  tags: (q: string) => Promise<string[]>;
  /** Выбрана подсказка: via «[[» — запись, «@» — объект (его кладут в «О чём»). */
  onPick?: (hit: Hit, via: "[[" | "@") => void;
}

function selectedText(state: EditorState) {
  return state.selection.ranges.map((r) => state.sliceDoc(r.from, r.to)).join("\n");
}

function wrap(view: EditorView, before: string, after = before) {
  view.dispatch(
    view.state.changeByRange((r) => {
      const text = view.state.sliceDoc(r.from, r.to);
      return {
        changes: { from: r.from, to: r.to, insert: before + text + after },
        range: text
          ? EditorSelection.range(r.from, r.to + before.length + after.length)
          : EditorSelection.cursor(r.from + before.length),
      };
    }),
  );
  view.focus();
  return true;
}

/** Строки, которых касается выделение. */
function lines(view: EditorView) {
  const out = new Map<number, { from: number; text: string }>();
  for (const r of view.state.selection.ranges) {
    const a = view.state.doc.lineAt(r.from).number;
    const b = view.state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) {
      const l = view.state.doc.line(n);
      out.set(n, { from: l.from, text: l.text });
    }
  }
  return [...out.values()];
}

/** Приставка строк (цитата, список): у всех выделенных строк есть — снять, иначе поставить. */
function line(view: EditorView, prefix: string) {
  const ls = lines(view);
  const all = ls.every((l) => l.text.startsWith(prefix));
  view.dispatch({
    changes: ls.map((l) =>
      all ? { from: l.from, to: l.from + prefix.length } : { from: l.from, insert: prefix },
    ),
  });
  view.focus();
  return true;
}

/** Заголовок уровня 1–3: прежний знак заголовка заменяется; тот же уровень — снимается. */
function heading(view: EditorView, level: number) {
  const mark = `${"#".repeat(level)} `;
  view.dispatch({
    changes: lines(view).map((l) => {
      const old = l.text.match(/^#{1,6} /)?.[0] ?? "";
      return { from: l.from, to: l.from + old.length, insert: old === mark ? "" : mark };
    }),
  });
  view.focus();
  return true;
}

/** px: the line of the cursor stops so far from the edge of the window, above the foot of the editor that lies there
 * (with a question in it, or with the status bar of a phone under it). Not scrollMargins: with them no hints open in
 * the last lines of the text. */
const CLEAR = { x: 5, y: 128 };

/** The nearest box that scrolls around the editor is the page itself. */
function pageScrolls(dom: HTMLElement) {
  for (let box: HTMLElement | null = dom; box; box = box.parentElement) {
    const style = getComputedStyle(box);
    const scrolls = box.scrollHeight > box.clientHeight && /auto|scroll/.test(style.overflowY);
    if (box === document.body) return scrolls;
    if (scrolls || style.position === "fixed") return false;
  }
  return false;
}

/** On a narrow window the page scrolls in body (shell.css), but CodeMirror moves the window there, and that stands
 * still: the cursor would leave the screen. Its line is brought into view here. The place is read in the next step of
 * the same measuring: inside a scroll handler the editor gives no coordinates. */
const followInPage = EditorView.scrollHandler.of((view, range, { y, yMargin }) => {
  if (y !== "nearest" || !pageScrolls(view.dom)) return false;
  view.requestMeasure({
    key: "follow in page",
    read: (v) => {
      const at = range.head <= v.state.doc.length ? v.coordsAtPos(range.head) : null;
      if (!at) return 0;
      // a keyboard on the screen covers a part of the window
      const top = window.visualViewport?.offsetTop ?? 0;
      const bottom = top + (window.visualViewport?.height ?? window.innerHeight);
      // in a low window the two edges would push the line to and fro
      const gap = Math.max(0, Math.min(yMargin, (bottom - top - (at.bottom - at.top)) / 2));
      return Math.max(0, at.bottom + gap - bottom) || Math.min(0, at.top - gap - top);
    },
    write: (by) => {
      if (by) document.body.scrollTop += by;
    },
  });
  return false;
});

const BodyEditor = forwardRef<
  BodyEditorApi,
  {
    value: string;
    textStyle?: TextStyle;
    /** Только у уже записанного текста есть вторая сторона — чтение. */
    record?: { id: string; text: string };
    onChange: (v: string) => void;
    /** The value is not of the person (the starting text of a kind): Ctrl+Z does not step over its coming. */
    quiet?: boolean;
    /** Text came by a paste or a drop: called before onChange, with the text it came into and the last words that
     * were cut out here. */
    onPasted?: (piece: string, into: string, cut: string) => void;
    label: string;
    placeholder: string;
    suggest: Suggest;
    /** anew: the person selects. Else the text has changed around a selection that stands: another person types. */
    onSelection?: (text: string, from: number, to: number, anew: boolean) => void;
    onSubmit?: () => void;
    /** Правая кнопка на выделении — меню оформления в точке щелчка; без выделения — меню браузера. */
    onMenu?: (at: { x: number; y: number }) => void;
    /** Живой предпросмотр: разметка скрыта вне строки с курсором (тело записи, не исходник). */
    live?: boolean;
    /** A shared text (live/collab.ts), read when the editor is built: a text of an earlier moment would put every
     * letter in a wrong place (read-13 live-4). The document is not replaced by value then, and Ctrl+Z undoes only
     * own changes. The editor is built again (key) when it comes or goes. landed: the cursor of the editor before. */
    shared?: {
      text: () => string;
      extension: () => Extension;
      landed: () => { anchor: number; head: number; focused: boolean } | null;
    };
    /** The editor is on the screen. */
    onReady?: () => void;
    onVoice?: (field: VoiceField | null) => void;
  }
>(function BodyEditor(p, ref) {
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [spots, setSpots] = useState<HTMLElement[]>([]);
  const [hint] = useState(() => new Compartment());
  const live = useRef(p);
  live.current = p;
  const cut = useRef("");

  // редактор создаётся один раз; внешние смены значения — эффектом ниже
  // biome-ignore lint/correctness/useExhaustiveDependencies: создаём один раз на монтирование
  useEffect(() => {
    if (!box.current) return;
    const source = async (ctx: CompletionContext) => {
      const wiki = ctx.matchBefore(/\[\[[^\]\n]*/);
      // названия объектов бывают из нескольких слов: после @ — и пробелы (до 60 знаков); нет совпадений — окна нет
      const at = ctx.matchBefore(/@(?:[\p{L}\p{N}._-][\p{L}\p{N} ._-]{0,60})?/u);
      const tag = ctx.matchBefore(/#[\p{L}\p{N}_-]*/u);
      const s = live.current.suggest;
      // ссылка на запись: вставить [[подпись]] (закрывающие «]]», если они уже стоят, — заменить) и сообщить ссылку
      const links = (list: Hit[], via: "[[" | "@"): Completion[] =>
        list.map((h) => ({
          label: h.label,
          apply: (v, _c, from, to) => {
            const tail = v.state.sliceDoc(to, to + 2) === "]]" ? to + 2 : to;
            const insert = `[[${h.label}]]`;
            v.dispatch({ changes: { from, to: tail, insert }, selection: { anchor: from + insert.length } });
            live.current.suggest.onPick?.(h, via);
          },
        }));
      // служба уже отобрала подсказки по набранному: свой фильтр CodeMirror сравнивал бы «@Камп» с подписью и
      // прятал всё (filter: false); список пересобирается на каждом знаке
      if (wiki)
        return { from: wiki.from, filter: false, options: links(await s.records(wiki.text.slice(2)), "[[") };
      if (at && (at.from === 0 || /\s/.test(ctx.state.sliceDoc(at.from - 1, at.from))))
        return { from: at.from, filter: false, options: links(await s.objects(at.text.slice(1)), "@") };
      if (tag && (tag.from === 0 || /\s/.test(ctx.state.sliceDoc(tag.from - 1, tag.from))))
        return {
          from: tag.from,
          filter: false,
          options: (await s.tags(tag.text.slice(1))).map((l) => ({ label: `#${l}`, apply: `#${l}` })),
        };
      return null;
    };
    const landed = p.shared?.landed();
    const v = new EditorView({
      parent: box.current,
      state: EditorState.create({
        doc: p.shared ? p.shared.text() : p.value,
        selection: landed ? { anchor: landed.anchor, head: landed.head } : undefined,
        extensions: [
          p.shared ? p.shared.extension() : history(),
          EditorView.lineWrapping,
          EditorView.cursorScrollMargin.of(CLEAR),
          followInPage,
          // tables, tasks and «~~» are known to the parser, as they are to the page
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(markdownStyle),
          p.live ? livePreview : [],
          p.record ? blockPreview(readingRows(box.current)) : [],
          hint.of(ph(p.placeholder)),
          // after a letter a list is asked for: while nothing of it is on the screen, Esc is not kept for it
          Prec.highest(
            keymap.of([
              {
                key: "Escape",
                run: (v) => {
                  const shown = !!v.dom.querySelector(".cm-tooltip-autocomplete");
                  return closeCompletion(v) && shown;
                },
              },
            ]),
          ),
          autocompletion({ override: [source], icons: false }),
          keymap.of([
            { key: shortcuts.bold.editor, run: (v) => wrap(v, "**") },
            { key: shortcuts.italic.editor, run: (v) => wrap(v, "*") },
            { key: shortcuts.link.editor, run: (v) => wrap(v, "[[", "]]") },
            {
              key: "Mod-Enter",
              run: () => {
                live.current.onSubmit?.();
                return true;
              },
            },
            ...defaultKeymap,
            ...(p.shared ? [] : historyKeymap),
          ]),
          EditorView.domEventHandlers({
            contextmenu: (e) => {
              // меню — всегда, как в Obsidian: без выделения часть пунктов недоступна
              if (!live.current.onMenu) return false;
              e.preventDefault();
              live.current.onMenu({ x: e.clientX, y: e.clientY });
              return true;
            },
          }),
          EditorView.contentAttributes.of({ "aria-label": p.label, "aria-multiline": "true" }),
          EditorView.updateListener.of((u) => {
            if ((u.selectionSet || u.docChanged) && live.current.onSelection) {
              const { from, to } = u.state.selection.main;
              live.current.onSelection(u.state.doc.toString(), from, to, u.selectionSet);
            }
            for (const tr of u.transactions) {
              if (tr.isUserEvent("delete.cut")) {
                const out: string[] = [];
                tr.changes.iterChanges((from, to) => out.push(tr.startState.sliceDoc(from, to)));
                cut.current = out.join("\n");
              }
              if (!tr.isUserEvent("input.paste") && !tr.isUserEvent("input.drop")) continue;
              const into = tr.startState.doc.toString();
              tr.changes.iterChanges((_a, _b, _c, _d, piece) =>
                live.current.onPasted?.(`${piece}`, into, cut.current),
              );
            }
            if (u.docChanged) live.current.onChange(u.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = v;
    // Введённый адрес до завершения правки остаётся здесь. За уже записанные картинки отвечает Pictures.
    const known = new Set(pictureAddresses(p.record?.text ?? ""));
    const pictures = () => {
      const found = [...v.contentDOM.querySelectorAll<HTMLElement>(".pic")];
      const next = found.filter((spot) => known.has(spot.dataset.src ?? ""));
      setSpots((was) => (was.length === next.length && was.every((x, i) => x === next[i]) ? was : next));
    };
    const seen = new MutationObserver(pictures);
    if (known.size) {
      seen.observe(v.contentDOM, { childList: true, subtree: true });
      pictures();
    }
    const first = p.shared ? undefined : (line: number) => paragraphEnd(v, line);
    const leave = p.live ? editorReady(v, first) : undefined;
    p.onVoice?.({
      view: v,
      apply: (changes, anchor) => {
        v.dispatch({
          changes,
          selection: anchor === undefined ? undefined : { anchor },
          annotations: isolateHistory.of("full"),
          scrollIntoView: true,
        });
      },
    });
    if (landed?.focused) v.focus();
    live.current.onReady?.();
    return () => {
      p.onVoice?.(null);
      leave?.();
      seen.disconnect();
      view.current = null;
      v.destroy();
    };
  }, []);

  // In the same step as the drawing: a letter or Ctrl+Z that came between the two would be written over by the text of
  // a moment ago.
  useLayoutEffect(() => {
    const v = view.current;
    if (!v || live.current.shared || v.state.doc.toString() === p.value) return;
    const changes = { from: 0, to: v.state.doc.length, insert: p.value };
    v.dispatch({ changes, annotations: live.current.quiet ? Transaction.addToHistory.of(false) : [] });
  }, [p.value]);

  // the hint names the kind of @, and the names of kinds may come after the editor is on the screen
  useEffect(() => {
    view.current?.dispatch({ effects: hint.reconfigure(ph(p.placeholder)) });
  }, [hint, p.placeholder]);

  useImperativeHandle(ref, () => ({
    wrap: (b, a) => view.current && wrap(view.current, b, a),
    line: (prefix) => view.current && line(view.current, prefix),
    heading: (level) => view.current && heading(view.current, level),
    selection: () => (view.current ? selectedText(view.current.state) : ""),
    cut: async (onWriteFailed) => {
      const v = view.current;
      if (!v) return;
      const { state } = v;
      const text = selectedText(state);
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        if (view.current === v) onWriteFailed();
        return;
      }
      if (view.current === v && v.state.doc === state.doc && v.state.selection === state.selection) {
        v.dispatch(v.state.replaceSelection(""), { userEvent: "delete.cut" });
      }
    },
    insert: (text, pasted) => {
      const v = view.current;
      if (!v) return;
      v.dispatch(v.state.replaceSelection(text), pasted ? { userEvent: "input.paste" } : {});
      v.focus();
    },
    selectAll: () => {
      const v = view.current;
      if (!v) return;
      v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } });
      v.focus();
    },
    focus: (at) => {
      const v = view.current;
      if (!v) return;
      if (typeof at === "number") {
        v.dispatch({ selection: { anchor: Math.min(at, v.state.doc.length) }, scrollIntoView: true });
      } else if (at) {
        const anchor = at === "end" ? v.state.doc.length : v.posAtCoords(at, false);
        v.dispatch({ selection: { anchor } });
      }
      v.focus();
    },
    state: () => {
      const v = view.current;
      if (!v) return null;
      const { anchor, head } = v.state.selection.main;
      return { text: v.state.doc.toString(), anchor, head, focused: v.hasFocus };
    },
  }));

  return (
    <div ref={box} className="cm cm--edit" {...textAttributes(p.textStyle)}>
      {p.record && spots.length > 0 && (
        <Suspense fallback={null}>
          <Pictures spots={spots} place={{ id: p.record.id, own: true }} />
        </Suspense>
      )}
    </div>
  );
});

export default BodyEditor;
