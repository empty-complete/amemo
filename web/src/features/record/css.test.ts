// Текст записи выглядит одинаково везде, где стоит: его стили приходят вместе со страницей, названия частей и слова
// окна его не меняют, а длинная строка кода не раздвигает страницу.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = (f: string) => readFileSync(resolve(process.cwd(), "src/features", f), "utf8");

test("«Источники» новой записи и «Все поля» сохранённой отступают от последней строки", () => {
  const css = src("write/write.css");
  expect(css).toMatch(/\.rec \.bodyedit \+ :is\(\.widget, \.facts__all\)[^{]*\{\s*margin-top: var\(--s-lg\)/);
});

test("кнопка микрофона занимает свою строку после полей, над текстом только полоса диктовки", () => {
  const css = src("record/voice/voice.css");
  expect(src("record/voice/Strip.tsx")).toContain('<div className="voice-start">');
  expect(css).toMatch(/\.voice-start \{\s*display: flex;/);
  expect(css).not.toMatch(/\.voice-start[^{]*\{[^}]*position:/);
});

test("страница с текстом записи сама берёт его стили", () => {
  for (const f of [
    "record/RecordPage.tsx",
    "review/ReviewPage.tsx",
    "source/ObjectPage.tsx",
    "write/NewRecord.tsx",
    "crystals/far/FarRecord.tsx",
  ])
    expect(src(f), f).toMatch(/^import "[./]+(?:record\/)?record\.css";$/m);
});

test("название части и слова окна не задают вид тексту внутри них", () => {
  expect(src("record/record.css")).toContain("\n.widget h2:not(:where(.prose *)) {");
  const css = src("../ui/window.css");
  expect(css).toContain("\n.modal__in h2:not(:where(.prose *)) {");
  // у Pass Card в окне тоже свои цвета и размеры
  expect(css).toContain("\n.modal__in p:not(:where(.prose *, .pcard *)) {");
});

test("сетка, в которой стоит текст, не шире своей страницы", () => {
  for (const [f, name] of [
    ["crystals/far/far.css", ".far"],
    ["review/review.css", ".ritem"],
  ] as const) {
    const css = `\n${src(f)}`;
    const at = css.indexOf(`\n${name} {`);
    expect(css.slice(at, css.indexOf("}", at)), name).toContain("grid-template-columns: minmax(0, 1fr);");
  }
});

test("в правке у выноски те же цвет и знак, что на странице, а свои цвета есть в обеих темах", () => {
  const looks = ["note", "tip", "warning", "danger", "quote"];
  for (const look of looks.slice(1)) {
    const rule = `\n:is(.callout, .cm-lp-co)[data-look="${look}"] {\n  --co: var(--co-${look});`;
    expect(src("record/record.css"), look).toContain(rule);
  }
  const theme = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
  for (const look of looks) expect(theme.match(new RegExp(`\n  --co-${look}: #`, "g")), look).toHaveLength(2);
});

test("панель на телефоне занимает окно до нижней полосы", () => {
  expect(src("record/page.css")).toMatch(/\.beside \{\s*position: fixed;\s*align-self: stretch;/);
});

test("у места записи уступает ширина, у вопроса о совместном письме нет", () => {
  const css = src("record/page.css");
  expect(css).toMatch(/\.meta__need \{\s*flex-shrink: 0;/);
  expect(css).toContain(".meta__place + .meta__need {\n  max-width: calc(100% - 4rem);");
  expect(css).toMatch(
    /\.rec\[data-room="narrow"\] \.rec__meta[^{}]+sessline\[data-asks\][^{}]+\{\s*flex-wrap: wrap;/,
  );
});

test("короткое сообщение без кнопки и название одноимённой записи", () => {
  const css = src("write/write.css");
  expect(css).toContain(".undo:not(:has(button)) {\n  padding: var(--s-sm) var(--s-md);");
  expect(css).toMatch(/\.samename a \{[^}]*padding-block: var\(--s-md\);[^}]*color: var\(--foreground\)/);
});

test("у ответа на голосовую правку две одинаковые кнопки, у правки нет рамки", () => {
  const css = src("record/voice/voice.css");
  expect(css).toContain(
    ".voice > :is(.smallbtn, .pillbtn) {\n  height: 2rem;\n  padding-inline: var(--s-md);\n  min-width: 7rem;",
  );
  expect(css).toContain(".voice-preview [data-at] {\n  outline: none;");
});

test("правка значения не сдвигает условие и источник, у меток нет черты ссылки", () => {
  const css = src("write/write.css");
  expect(css).toMatch(/\.rec__value > input \{[^}]*min-width: 1ch;[^}]*field-sizing: content;/);
  expect(css).toContain(".rec .rec__source > .facts--source {\n  margin-top: 0;");
  expect(src("record/page.css")).toContain(".facts .facts__tag:not(:hover) {\n  text-decoration-line: none;");
  expect(src("record/Facts.tsx")).toContain('className="facts__tag"');
});

test("на телефоне видна стрелка кристалла, «Вернуть» высотой 44, без подсказки клавиш", () => {
  const css = src("write/write.css");
  expect(css).toContain('.rec[data-room="phone"] .tie {\n  width: 2.75rem;\n  height: 2.75rem;');
  expect(css).not.toContain(".crystal-target .crysel__chev");
  expect(src("record/Tools.tsx")).toContain('isDisabled={window.matchMedia?.("(pointer: coarse)").matches}');
});

test("«и ещё» у Каталиста на телефоне занимает 20 пикселей в высоту, для нажатия доступны 44", () => {
  const css = src("record/notes.css");
  const phone = '.rec[data-room="phone"]';
  expect(css).toContain(`${phone} .catnotes .catline .morebtn {\n  min-height: 1.25rem;`);
  expect(css).toContain(`${phone} .catline .morebtn {\n  position: relative;`);
  expect(css).toMatch(/\.catline \.morebtn::after \{[^}]*position: absolute;[^}]*inset: -0\.75rem 0;/);
});

test("на телефоне ввод помещается рядом с метками, ✕ связи с краю и со значением, и без него", () => {
  const css = src("write/write.css");
  const inputs = ":is(.suggest__wrap, .refs__box, .fld--inline)";
  expect(css).not.toMatch(/\.facts--edit \.refs > \.pill \{[^}]*padding-inline:/);
  expect(css).toContain(`.refs ${inputs} {\n  min-width: 2rem;`);
  expect(css).toContain(`.refs > ${inputs}:focus-within {\n  min-width: min(8rem, 100%);`);
  expect(css).toContain(".refs > .refs__box {\n  flex: 1 1 2rem;");
  const rows = '.rec[data-room="phone"] .links[data-writing] .facts__row--links';
  expect(css).toContain(`${rows} {\n  grid-template-columns: minmax(0, 1fr);`);
  expect(css).toContain(
    `${rows} > dd {\n  grid-column: 1;\n  grid-template-columns: minmax(0, 1fr) 2.75rem;`,
  );
  expect(css).toContain(`${rows} > dd > .tie {\n  grid-column: 2;`);
  expect(css).toContain(`${rows} > dd:has(> .facts__value) > a {\n  grid-column: 1 / -1;`);
});

test("вопросы «Сейчас или моё» отстоят друг от друга, как части формы", () => {
  const css = src("record/choice.css");
  expect(css).toContain(".join__choice + .join__choice {\n  margin-top: 1.25rem;");
  expect(src("versions/versions.css")).toContain(".join__body > * + * {\n  margin-top: 1.25rem;");
});

test("широкий текст растёт вправо, действия со связями остаются между краями полей", () => {
  const page = src("record/page.css");
  expect(page).toContain("margin-inline: max(0px, (100% - 42.5rem) / 2) auto;");
  expect(page).toMatch(/\.facts__row--links > dd \{[^}]*margin: 0 0 0 calc/);
  expect(page).toContain(".rec__tools:has(> .rec__done):not(:has(.iconbtn)) {\n  margin-right: 0;");
  const css = src("write/write.css");
  expect(css).toContain(".rec .addprop {\n  padding-inline-start: 0;");
  expect(css).toContain(".links[data-writing] .rowgrid__row {\n  margin-inline-end: 0;");
});

test("дата со временем не отнимает место у подписи и кода версии", () => {
  const css = src("versions/versions.css");
  expect(css).toContain(".vs__when {\n  grid-column: 1 / -1;");
  expect(css).toContain(".vs__row > .why {\n  color: var(--warn);");
});

test("решения стоят рядом одинаковыми по ширине, история телефона – лист от края до края", () => {
  const css = src("versions/versions.css");
  for (const row of [".vdeeds", ".join__acts"])
    expect(css).toMatch(new RegExp(`\n\\${row} \\{[^}]*grid-auto-columns: 1fr;`));
  expect(css).toContain(".vcard__rows > .unfold {\n  border-radius: 0 0 var(--r-panel) var(--r-panel);");
  expect(css).toContain(".vcard .vs__item > .vs__row {\n  border-radius: 0;");
  expect(css).toMatch(/\.vcard__head > button\[aria-controls\] \{[^}]*padding: 0 1rem 0 0\.75rem;/);
});
