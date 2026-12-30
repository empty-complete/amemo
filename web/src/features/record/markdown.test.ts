import { MARK_SAMPLES } from "../text/markSamples";
import { markedText } from "../versions/changes";
import { renderMarkdown } from "./markdown";
import { addressWords, pictureAddresses } from "./markdownRenderer";
import SAMPLES from "./pictureSamples.json";

const page = async (src: string, resolve?: (to: string) => string, breaks?: boolean) => {
  const host = document.createElement("div");
  host.replaceChildren(await renderMarkdown(src, resolve, breaks));
  return host;
};
const html = async (...args: Parameters<typeof page>) => (await page(...args)).innerHTML;

/** Всё, что видит человек, строка за строкой: знак пункта перед его словами, « | » между ячейками строки. */
function linesOf(host: HTMLElement) {
  for (const formula of host.querySelectorAll(".katex"))
    formula.replaceWith(formula.querySelector("annotation")?.textContent ?? "");
  for (const box of host.querySelectorAll(".task__box"))
    box.replaceWith(box.hasAttribute("data-done") ? "[x] " : "[ ] ");
  for (const rule of host.querySelectorAll("hr")) rule.replaceWith("---\n");
  for (const row of host.querySelectorAll("tr"))
    row.replaceChildren([...row.cells].map((cell) => cell.textContent).join(" | "));
  for (const list of host.querySelectorAll("ul, ol")) {
    let n = Number(list.getAttribute("start") ?? 1);
    for (const item of list.children) {
      n = Number(item.getAttribute("value") ?? n);
      item.prepend(list.tagName === "OL" ? `${n}. ` : "• ");
      n++;
    }
  }
  const lines = (host.textContent ?? "").split("\n").map((line) => line.trim());
  return lines.filter(Boolean);
}

test.each(MARK_SAMPLES)("на странице видно всё: $name", async ({ text, page: shown }) => {
  expect(linesOf(await page(text))).toEqual(shown);
});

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
  expect(out).toMatch(/<a class="wiki" href="\/ui\/search\?q=[^"]+" [^>]*>Нужен ли обогрев В-2 зимой\?<\/a>/);
});

test("[[куда|слова]]: видны слова, а ведёт ссылка туда, куда написано", async () => {
  const asked: string[] = [];
  const host = await page("[[Мачта|верх]] [[Мачта#Расчёт]]\n\n| а |\n|---|\n| [[atm:0193|С-1]] |", (to) => {
    asked.push(to);
    return "/ui/x";
  });
  expect(asked).toEqual(["Мачта", "Мачта#Расчёт", "atm:0193"]);
  const links = [...host.querySelectorAll<HTMLElement>("a.wiki")];
  expect(links.map((a) => [a.textContent, a.dataset.wiki])).toEqual([
    ["верх", "Мачта"],
    ["Мачта#Расчёт", "Мачта#Расчёт"],
    ["С-1", "atm:0193"],
  ]);
});

/** Имена Obsidian и слово, которое стоит в заголовке, когда человек своего не написал. */
const CALLOUTS: Record<string, [string, string][]> = {
  note: [
    ["note", "Заметка"],
    ["info", "Сведения"],
    ["todo", "Сделать"],
    ["example", "Пример"],
    ["abstract summary tldr", "Кратко"],
    ["question help faq", "Вопрос"],
    ["important IMPORTANT", "Важно"],
    ["срочно", "Срочно"],
  ],
  tip: [
    ["tip hint", "Совет"],
    ["success check done", "Готово"],
  ],
  warning: [["warning caution attention Warning", "Внимание"]],
  danger: [
    ["danger", "Опасно"],
    ["error bug", "Ошибка"],
    ["failure fail missing", "Не вышло"],
  ],
  quote: [["quote cite", "Цитата"]],
};

test("у каждого имени выноски свой вид и своё слово", async () => {
  for (const [look, words] of Object.entries(CALLOUTS))
    for (const [names, word] of words)
      for (const name of names.split(" ")) {
        const callout = (await page(`> [!${name}]\n> Текст`)).querySelector<HTMLElement>(".callout");
        const seen = [name, callout?.dataset.look, callout?.firstElementChild?.textContent];
        expect(seen).toEqual([name, look, word]);
      }
});

test("выноска: «-» свёрнута, «+» раскрыта, без знака и без текста не сворачивается", async () => {
  const folds = async (src: string) => {
    const callout = (await page(src)).firstElementChild;
    return callout instanceof HTMLDetailsElement ? callout.open : null;
  };
  expect(await folds("> [!note]- Своё\n> текст")).toBe(false);
  expect(await folds("> [!note]+ Своё\n> текст")).toBe(true);
  expect(await folds("> [!note] Своё\n> текст")).toBeNull();
  expect(await folds("> [!note]- Своё")).toBeNull();
});

test("в выноске ничего не исполняется", async () => {
  const lines = [
    "> [!note] <img src=x onerror=alert(1)> **важно**",
    "> [x](javascript:alert(1))",
    "> ![y](javascript:alert(1))",
  ];
  const host = await page(lines.join("\n"));
  expect(host.querySelector("img, a, [onerror]")).toBeNull();
  expect(linesOf(host)).toEqual([
    "<img src=x onerror=alert(1)> важно",
    "[x](javascript:alert(1))",
    "![y](javascript:alert(1))",
  ]);
});

test("картинка по адресу — слова, никто не спрошен; картинка в самом тексте рисуется", async () => {
  const pictures = ["https://example.org/a.png", "obj:0193", "data:image/png;base64,AA=="];
  const host = await page(pictures.map((src, i) => `![Вид ${i}](${src})`).join(" "));
  expect([...host.querySelectorAll("img")].map((x) => x.getAttribute("src"))).toEqual([
    "data:image/png;base64,AA==",
  ]);
  expect([...host.querySelectorAll<HTMLElement>(".pic")].map((x) => ({ ...x.dataset }))).toEqual([
    { src: "https://example.org/a.png", words: "Вид 0" },
    { src: "obj:0193", words: "Вид 1" },
  ]);
});

// the same samples are read by tests/test_pictures.py: the page and the service call a picture by one address
test.each(SAMPLES)("адреса картинок текста — те, что на странице: $text", async ({ text, urls }) => {
  const spots = (await page(text)).querySelectorAll<HTMLElement>(".pic");
  expect([...spots].map((x) => x.dataset.src)).toEqual(urls);
  expect(pictureAddresses(text)).toEqual(urls);
});

test("адрес картинки для глаз: буквы — буквами, остальное как есть, похожее имя сайта выдаёт себя", () => {
  const shown = {
    "https://example.org/%D0%BF%D0%BB%D0%B0%D0%BD.png?q=%D1%8F%20%2F%26": "example.org/план.png?q=я%20%2F%26",
    "https://xn--e1afmkfd.xn--p1ai/a.png": "пример.рф/a.png",
    "https://xn--pple-43d.com/a.png": "xn--pple-43d.com/a.png",
    // an invisible sign, an empty letter, a broken code
    "https://example.org/a%E2%80%8B%E3%85%A4%FF.png": "example.org/a%E2%80%8B%E3%85%A4%FF.png",
    "http://example.org/a.png": "http://example.org/a.png",
  };
  expect(Object.keys(shown).map(addressWords)).toEqual(Object.values(shown));
});

test("[слова][1] ведёт по адресу внизу, а сам адрес остаётся на странице", async () => {
  const host = await page("[чертёж][1] и [К-2]\n\n[1]: https://example.org/a\n[К-2]: 3,526");
  expect([...host.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["чертёж", "1"]);
  expect(linesOf(host)).toEqual(["чертёж и [К-2]", "1: https://example.org/a", "[К-2]: 3,526"]);
});

test("задача: квадрат назван словом, нажать его нельзя", async () => {
  const host = await page("- [x] снять\n- [ ] смазать");
  const boxes = [...host.querySelectorAll(".task > .task__box")];
  expect(boxes.map((x) => x.getAttribute("aria-label"))).toEqual(["Сделано", "Не сделано"]);
  expect(host.querySelector("input, button")).toBeNull();
});

test("число не отрывается от единицы и тысячи друг от друга; код, ссылка и файл — как есть", async () => {
  const whole = async (src: string, breaks?: boolean) =>
    [...(await page(src, undefined, breaks)).querySelectorAll(".nb")].map((x) => x.textContent);
  expect(await whole("42 м, 15 %, −5 °C, 1 860 и 12 500,5 кг, С-1 в 2 местах, 5 минут")).toEqual([
    "42 м",
    "15 %",
    "−5 °C",
    "1 860",
    "12 500,5 кг",
  ]);
  expect(await whole("`42 м` [42 м](https://example.org) [[42 м]] $5 m$")).toEqual([]);
  // a quote of a file is found in one piece of text (source/mark.ts)
  expect(await whole("42 м", false)).toEqual([]);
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
  expect(out).toMatch(/<a class="wiki" href="[^"]*" [^>]*>Запись<\/a>/);
});

test("таблица листается в своей рамке", async () => {
  expect(await html("| а | б |\n|---|---|\n| 1 | 2 |")).toMatch(
    /^<div class="prose__table"><table>[\s\S]*<\/table><\/div>\s*$/,
  );
});

test("the change of a text is drawn in its own words, the signs of the comparison are not", async () => {
  const marks = async (a: string, b: string) => {
    const host = document.createElement("div");
    host.replaceChildren(await renderMarkdown(markedText(a, b), undefined, true, undefined, true));
    return host.innerHTML.trim();
  };
  expect(await marks("Трос **старый** и `x`", "Трос **новый** и `x`")).toBe(
    "<p>Трос <del><strong>старый</strong></del> <ins><strong>новый</strong></ins> и <code>x</code></p>",
  );
  const code = await marks("```\na\nb\n```", "```\na\nc\n```");
  expect(code).toContain("a\n<del>b</del>\n<ins>c</ins>\n");
});

test("страница со скриптами – блок, где первая строка ровно «```html run», не в списке и не в цитате", async () => {
  const marked = async (src: string) => (await page(src)).querySelectorAll("pre[data-run]").length;
  const block = (first: string, last = "```") => `${first}\n<b>1</b>\n${last}`;
  const run = block("```html run");
  expect(await marked(`${run}\n\nслова\n\n${run}`)).toBe(2);
  for (const other of [
    block("```html"),
    block("```html run fast"),
    block("```HTML run"),
    block("````html run", "````"),
    block("~~~html run", "~~~"),
    run.replace(/^/gm, "> "),
    `- ${run.replaceAll("\n", "\n  ")}`,
  ])
    expect(await marked(other), other).toBe(0);
});
