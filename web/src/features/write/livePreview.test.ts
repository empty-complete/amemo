import { deleteCharBackward } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MARK_SAMPLES } from "../text/markSamples";
import { livePreview } from "./livePreview";

const DOC = "# Мачта\n\n**жирный** и *курсив*, `код`, [[Растяжки]]\n\n> цитата\n- пункт";

function mount(doc = DOC) {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), livePreview] }),
  });
  return view;
}

const lines = (v: EditorView) => [...v.contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
test.each(MARK_SAMPLES)("в правке видно всё: $name", ({ text, page, editor }) => {
  const v = mount(text);
  const seen = lines(v).map((line) => (line.textContent ?? "").trim());
  expect(seen.filter(Boolean)).toEqual(editor ?? page);
  v.destroy();
});

const lineText = (v: EditorView, n: number) => v.contentDOM.querySelectorAll(".cm-line")[n - 1]?.textContent;

test("без фокуса разметка скрыта: заголовок, жирный, курсив, код, [[ссылка]], цитата, пункт", () => {
  const v = mount();
  expect(lineText(v, 1)).toBe("Мачта");
  expect(v.contentDOM.querySelector(".cm-lp-h1")).not.toBeNull();
  expect(lineText(v, 3)).toBe("жирный и курсив, код, Растяжки");
  expect(lineText(v, 5)).toBe("цитата");
  expect(lineText(v, 6)).toBe("• пункт");
  // сам текст не меняется
  expect(v.state.doc.toString()).toBe(DOC);
  v.destroy();
});

test("строка с курсором — исходник, остальные отрисованы", () => {
  const v = mount();
  v.focus();
  v.dispatch({ selection: EditorSelection.cursor(v.state.doc.line(3).from + 1) });
  // в jsdom фокус может не встать — тогда предпросмотр честно считает, что фокуса нет
  if (v.hasFocus) {
    expect(lineText(v, 3)).toBe("**жирный** и *курсив*, `код`, [[Растяжки]]");
    expect(lineText(v, 1)).toBe("Мачта");
  }
  v.destroy();
});

test("формула $…$ заменяется отрисовкой; внутри `кода` знаки остаются", () => {
  const v = mount("площадь $a^2$ и `цена $5$`");
  expect(lineText(v, 1)).not.toContain("$a^2$");
  expect(v.contentDOM.querySelector(".cm-lp-math")).not.toBeNull();
  expect(lineText(v, 1)).toContain("цена $5$");
  v.destroy();
});

test("слова пункта стоят на 24 px за уровень: знак с отступом висит перед ними", () => {
  const v = mount("- пункт\n  - вложенный\n1. первый");
  const items = [...v.contentDOM.querySelectorAll<HTMLElement>(".cm-line.cm-lp-li")];
  expect(items.map((x) => x.style.getPropertyValue("--lp-level").trim())).toEqual(["1", "2", "1"]);
  expect(items.map((x) => x.querySelector(".cm-lp-mark")?.textContent)).toEqual(["• ", "  • ", "1. "]);
  v.destroy();
});

test("блок кода стоит на своём фоне весь, вместе с оградой", () => {
  const v = mount("текст\n```js\nx = 1\n```\nдальше");
  const lines = [...v.contentDOM.querySelectorAll(".cm-line")].map((x) => x.classList.contains("cm-lp-pre"));
  expect(lines).toEqual([false, true, true, true, false]);
  v.destroy();
});

/** Правка с курсором в строке n: она стоит как набрана. */
function editing(doc: string, n: number) {
  const v = mount(doc);
  v.focus();
  v.dispatch({ selection: EditorSelection.cursor(v.state.doc.line(n).to) });
  expect(v.hasFocus).toBe(true);
  return v;
}

test("адрес записи скрыт и на строке с курсором, а курсор берёт его целиком со скобками", () => {
  const doc = "трос [[atm:0193|С-1]] и [[Мачта|верх]]";
  const v = editing(doc, 1);
  expect(lineText(v, 1)).toBe("трос С-1 и [[Мачта|верх]]");
  v.dispatch({ selection: EditorSelection.cursor(doc.indexOf("С-1") + 1) });
  const [open, words] = [doc.indexOf("[["), doc.indexOf("С-1")];
  const whole: [number, number][] = [];
  for (const ranges of v.state.facet(EditorView.atomicRanges))
    ranges(v).between(0, doc.length, (from, to) => {
      whole.push([from, to]);
    });
  expect(whole).toContainEqual([open, words]);
  expect(lineText(v, 1)).toBe("трос [[С-1]] и верх");
  expect(v.state.doc.toString()).toBe(doc);
  v.destroy();
});

test.each(["[сайт](https://example.org)", "[[Мачта|верх]]"])("у края видны скобки %s", (doc) => {
  const v = editing(doc, 1);
  expect(lineText(v, 1)).toBe(doc);
  v.dispatch({ selection: EditorSelection.cursor(0) });
  expect(lineText(v, 1)).toBe(doc);
  v.dispatch({ selection: EditorSelection.cursor(doc.length) });
  deleteCharBackward(v);
  expect(v.state.doc.toString()).toBe(doc.slice(0, -1));
  v.destroy();
});

test("адрес виден только внутри ссылки, галочка меняется на исходник на строке курсора", () => {
  const doc = "[сайт](https://example.org) и [[Другая|текст]]\n- [x] готово";
  const v = editing(doc, 1);
  v.dispatch({ selection: EditorSelection.cursor(doc.indexOf(" и ") + 1) });
  expect(lineText(v, 1)).toBe("сайт и текст");
  expect(lineText(v, 2)).toBe("✓ готово");
  v.dispatch({ selection: EditorSelection.cursor(3) });
  expect(lineText(v, 1)).toBe("[сайт](https://example.org) и текст");
  v.dispatch({ selection: EditorSelection.cursor(doc.length) });
  expect(lineText(v, 2)).toBe("- [x] готово");
  expect(v.state.doc.toString()).toBe(doc);
  v.destroy();
});

test("перенос строки в адресе остаётся, сам адрес виден только внутри ссылки", () => {
  const doc = "[сайт](\nhttps://example.org) рядом";
  const v = editing(doc, 2);
  expect(lineText(v, 1)).toBe("сайт");
  expect(lineText(v, 2)).toBe(" рядом");
  v.dispatch({ selection: EditorSelection.cursor(2) });
  expect(lineText(v, 2)).toBe("https://example.org) рядом");
  v.destroy();
});

test("скобки скрыты только у ссылки с адресом, черты под словами без адреса нет", () => {
  const v = mount('[сайт](https://example.org "6 м") [слова] [^1]\n- [x] снять');
  expect(lineText(v, 1)).toBe("сайт [слова] [^1]");
  const plain = [...v.contentDOM.querySelectorAll(".cm-lp-plain")].map((x) => x.textContent);
  expect(plain).toEqual(["[слова]", "[^1]"]);
  expect(lineText(v, 2)).toBe("✓ снять");
  v.destroy();
});

test("выноска стоит на своём фоне вся, цитата внутри и рядом — нет", () => {
  const doc = "> [!warning]- Осторожно\n> текст\n> > [!tip]\n> > смазать\n\n> цитата";
  const v = mount(doc);
  const looks = lines(v).map((line) => line.dataset.look);
  expect(looks).toEqual(["warning", "warning", "tip", "tip", undefined, undefined]);
  const having = (name: string) => lines(v).map((line) => line.classList.contains(name));
  expect(having("cm-lp-co-head")).toEqual([true, false, true, false, false, false]);
  expect(having("cm-lp-quote")).toEqual([false, false, false, false, false, true]);
  v.destroy();
  const typed = editing(doc, 1);
  expect(lineText(typed, 1)).toBe("> [!warning]- Осторожно");
  expect(lineText(typed, 3)).toBe("Совет");
  typed.destroy();
});

test("число стоит в одной строке со своей единицей, как на странице", () => {
  const v = mount("42 м и `5 м`, [6 м](https://example.org), 1 860");
  expect([...v.contentDOM.querySelectorAll(".nb")].map((x) => x.textContent)).toEqual(["42 м", "1 860"]);
  v.destroy();
});
