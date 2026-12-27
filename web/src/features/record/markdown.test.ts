import { renderMarkdown } from "./markdown";

const html = async (src: string, resolve?: (l: string) => string, breaks?: boolean) => {
  const host = document.createElement("div");
  host.replaceChildren(await renderMarkdown(src, resolve, breaks));
  return host.innerHTML;
};

test("HTML в тексте не исполняется и не попадает в DOM", async () => {
  const out = await html("<img src=x onerror=alert(1)> **жирно** [x](javascript:alert(1))");
  expect(out).not.toContain("<img");
  expect(out).not.toContain('href="javascript');
  expect(out).toContain("<strong>жирно</strong>");
});

test("[[ссылка]] — ссылка на запись по подписи", async () => {
  const out = await html(
    "см. [[Нужен ли обогрев В-2 зимой?]]",
    (l) => `/ui/search?q=${encodeURIComponent(l)}`,
  );
  expect(out).toMatch(/<a class="wiki" href="\/ui\/search\?q=[^"]+">Нужен ли обогрев В-2 зимой\?<\/a>/);
});

test("формулы: строчная и выключная через KaTeX", async () => {
  const out = await html("при $T = 2$ °C\n\n$$\nT_d = \\frac{b\\gamma}{a-\\gamma}\n$$\n\nдальше");
  expect(out).toContain('class="katex"');
  expect(out).toContain('class="katex-display"');
  expect(out).toContain("<p>дальше</p>");
});

test("деньги и диапазоны с $ не становятся формулой", async () => {
  expect(await html("цена 5$ и 10$")).not.toContain("katex");
});

test("цитата — обычный текст, а не карточка источника", async () => {
  expect(await html("> цитата")).toContain("<blockquote>\n<p>цитата</p>\n</blockquote>");
});

test("перевод строки в тексте записи — новая строка, в файле — пробел", async () => {
  expect(await html("первая\nвторая")).toContain("<p>первая<br>\nвторая</p>");
  // a quote of the file is found in one piece of text (source/mark.ts)
  expect(await html("первая\nвторая", undefined, false)).toContain("<p>первая\nвторая</p>");
});

test("заголовки текста стоят под названием записи: # и ## — h2, глубже — h3", async () => {
  const out = await html("# а\n## б\n### в\n###### г\n\nд\n===");
  expect([...out.matchAll(/<(h\d)>(.)<\/\1>/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual([
    "h2 а",
    "h2 б",
    "h3 в",
    "h3 г",
    "h2 д",
  ]);
});

test("ссылка на чужой адрес открывается вне приложения, своя — внутри", async () => {
  const out = await html("[сайт](https://example.com/a) [тут](/ui/map) [[Запись]]");
  expect(out).toContain('<a href="https://example.com/a" target="_blank" rel="noopener noreferrer">сайт</a>');
  expect(out).toContain('<a href="/ui/map">тут</a>');
  expect(out).toMatch(/<a class="wiki" href="[^"]*">Запись<\/a>/);
});

test("таблица листается в своей рамке", async () => {
  expect(await html("| а | б |\n|---|---|\n| 1 | 2 |")).toMatch(
    /^<div class="prose__table"><table>[\s\S]*<\/table><\/div>\s*$/,
  );
});
