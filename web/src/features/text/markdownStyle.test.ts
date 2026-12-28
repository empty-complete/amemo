// Редактор и исходник записи — в цветах темы, теми же размерами, что чтение.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { markdownStyle } from "./markdownStyle";

const src = (f: string) => readFileSync(resolve(process.cwd(), "src", f), "utf8");
const rule = (css: string, selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};

test("подсветка для белого листа не стоит ни в редакторе, ни в исходнике", () => {
  for (const f of ["features/write/BodyEditor.tsx", "features/record/SourceView.tsx"]) {
    expect(src(f)).not.toContain("defaultHighlightStyle");
    expect(src(f)).toContain("syntaxHighlighting(markdownStyle)");
  }
  // only the colours of the theme: a colour of its own is dark on one of the two pages
  expect(markdownStyle.module?.getRules()).not.toMatch(/#[0-9a-f]{3}|rgb|\bblack\b|\bwhite\b/i);
});

test("курсор — цвета фокуса: свой у CodeMirror чёрный, на тёмной странице его не видно", () => {
  expect(rule(src("features/record/record.css"), ".cm .cm-editor .cm-content")).toContain(
    "caret-color: var(--focus)",
  );
});

test("текст в правке той же величины, что при чтении", () => {
  const both = rule(src("features/record/record.css"), ".prose,\n.cm.cm--edit .cm-content");
  for (const line of [
    "font-size: var(--t-text);",
    "line-height: var(--t-text-line);",
    "text-wrap: wrap;",
    "overflow-wrap: anywhere;",
    "hyphens: none;",
  ])
    expect(both).toContain(line);
  expect(rule(src("features/write/write.css"), ".editor .cm.cm--edit .cm-content")).toContain("padding: 0;");
});
