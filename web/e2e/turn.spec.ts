// The same letters in the same window, including the first after a wrapped line, a picture and a rule.
import { expect, type Locator, type Page, test } from "@playwright/test";
import views from "../src/mocks/fixtures/records-b.json" with { type: "json" };

const REF = "atm:0193b7c2-5e1a-7d40-9f2e-00000000001e";
const TEXT = [
  "Начало маршрута.",
  "Тропа сворачивает к лесу и по берегу уходит далеко за холм. Оттуда уже видны дома и башня.",
  "Поворот за рекой. **Длинная тропа** идёт через поле к мосту в 120 м от дороги и дальше к пристани.",
  "Остановка у воды.\nВторая строка.",
  "## Участки\nНачнём с леса.",
  "- Лес\n  - Роща\n- [x] Берег\n- [ ] Причал",
  "1. Отдых\n2. Обед",
  "> Цитата",
  "> [!tip] Подсказка\n> Взять воду.",
  "> [!note]- Подробности\n> Рано утром.",
  "### Замеры",
  "| Место | Высота |\n|---|---|\n| Мост | 25 м |",
  "```\nпуть = 3\n```",
  "    длина = 5",
  "Связь с [[Карта|картой]], [сайт](https://example.org), ==отметка==, `код` и $a+b$.",
  "$$x=y$$",
  "![Схема](https://example.org/map.png)",
  "---",
  "Конец маршрута.",
].join("\n\n");

const letters = [
  "Начало",
  "Тропа",
  "Поворот",
  "Остановка",
  "Вторая",
  "Участки",
  "Начнём",
  "Лес",
  "Роща",
  "Берег",
  "Причал",
  "Отдых",
  "Обед",
  "Цитата",
  "Подсказка",
  "Взять",
  "Подробности",
  "Замеры",
  "Место",
  "Высота",
  "Мост",
  "25",
  "путь",
  "длина",
  "Связь",
  "x",
  "Схема",
  "Конец",
];

const pencil = (page: Page) => page.getByRole("button", { name: "Править", exact: true });

type Sample = { status?: string; payload?: Record<string, unknown> };

async function open(page: Page, theme: string, text: string, sample: Sample = {}) {
  const view = views[REF];
  const payload = { ...view.payload, body: { ru: text }, ...sample.payload };
  const db = JSON.stringify({ views: { ...views, [REF]: { ...view, ...sample, payload } } });
  await page.addInitScript(
    ({ db, theme }) => {
      sessionStorage.setItem("amemo.mock.db", db);
      localStorage.setItem("amemo.theme", theme);
    },
    { db, theme },
  );
  await page.goto(`./atom/${REF}`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

const coords = (body: Locator) =>
  body.evaluate(async (root, words) => {
    await document.fonts.ready;
    const points: Record<string, { x: number; y: number }> = {};
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (node.parentElement?.closest("[data-drawn], .katex-mathml")) continue;
      for (const word of words) {
        const at = node.data.indexOf(word);
        if (at < 0 || points[word]) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const { x, y, width, height } = range.getBoundingClientRect();
        if (width && height) points[word] = { x, y };
      }
    }
    for (const selector of ["hr", ".pic__box img", ".katex-display .katex-html"]) {
      const rect = root.querySelector(selector)?.getBoundingClientRect();
      if (rect?.width && rect.height) points[selector] = { x: rect.x, y: rect.y };
    }
    return points;
  }, letters);

const note = ".rec__page:not(.rec__page--still)";
// the lead over the text is no part of it; a text of two fields holds both in one box
const reader = `${note} .rec__text > .prose:not(.rec__lead)`;
const editor = `${note} .bodyedit .cm-content`;

for (const theme of ["light", "dark"])
  test(`every block stands still through editing and back, ${theme}`, async ({ page, isMobile }) => {
    // All blocks in the viewport at once: CodeMirror can leave off-screen lines out of the DOM.
    await page.setViewportSize({ width: isMobile ? 390 : 1280, height: 1900 });
    await open(page, theme, TEXT);
    const read = page.locator(reader);
    const edit = page.locator(editor);
    await read.getByRole("button", { name: "Показать" }).click();
    await expect(read.locator(".pic__box img")).toBeVisible();
    await expect(read.locator(".katex-display")).toBeVisible();
    const before = await coords(read);
    expect(Object.keys(before)).toHaveLength(letters.length + 3);
    const same = async (body: Locator) => {
      await expect(body.locator(".pic__box img")).toBeVisible();
      await expect(body.locator(".katex-display")).toBeVisible();
      const after = await coords(body);
      for (const [word, start] of Object.entries(before)) {
        const end = after[word];
        if (!end) throw new Error(`Missing ${word}`);
        expect(Math.abs(end.x - start.x), `${word}, x`).toBeLessThan(1);
        expect(Math.abs(end.y - start.y), `${word}, y`).toBeLessThan(1);
      }
    };
    // A slow import or Markdown promise must leave the previous text visible until the next is ready.
    await page.evaluate(() => {
      const probe = () => {
        if (!document.body.hasAttribute("data-watch-turn")) return;
        const bodies = document.querySelectorAll(
          ".rec__text > .prose:not(.rec__lead), .rec__page .bodyedit .cm-content",
        );
        const visible = [...bodies].some(
          (el) => getComputedStyle(el).visibility === "visible" && el.textContent?.includes("Начало"),
        );
        if (!visible) document.body.dataset.blankTurn = "";
        requestAnimationFrame(probe);
      };
      document.body.dataset.watchTurn = "";
      requestAnimationFrame(probe);
    });
    await pencil(page).click();
    await same(edit);
    await expect(page.getByRole("button", { name: "Готово", exact: true })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Enter");
    await same(read);
    const blank = await page.evaluate(() => {
      document.body.removeAttribute("data-watch-turn");
      return document.body.hasAttribute("data-blank-turn");
    });
    expect(blank).toBe(false);
  });

const LONG = {
  ru: "Сезонный обход тропы вдоль реки с проверкой настила, перил, указателей и мест для отдыха после весеннего паводка и сильного ветра",
};

test("a long title breaks at the same words in reading and in writing", async ({ page }) => {
  await open(page, "light", "Начало маршрута.", { payload: { label: LONG } });
  const height = (at: string) =>
    page.locator(`${note} ${at}`).evaluate((el) => Math.round(el.getBoundingClientRect().height));
  const read = await height(".rec__title");
  expect(read).toBeGreaterThan(80);
  await pencil(page).click();
  await expect(page.locator(editor)).toBeVisible();
  expect(await height(".title--edit")).toBe(read);
});

test("the title leaves the place of the tools free beside the button of the folded chat", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "a phone has no such button");
  // a wide left column leaves the page the room of a phone
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.addInitScript(() => localStorage.setItem("amemo.col--folders-w", "400"));
  await open(page, "light", "Начало маршрута.", { payload: { label: LONG } });
  await expect(page.locator(".rec")).toHaveAttribute("data-room", "phone");
  await expect(page.getByRole("button", { name: "Развернуть панель: Каталист" })).toBeVisible();
  const free = (title: string) =>
    page.locator(note).evaluate((el, at) => {
      const line = el.querySelector(at) as HTMLElement;
      const tools = el.querySelector(".rec__tools") as HTMLElement;
      const words =
        line.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(line).paddingRight);
      return tools.getBoundingClientRect().left - words;
    }, title);
  expect(await free(".rec__title")).toBeGreaterThanOrEqual(0);
  await pencil(page).click();
  await expect(page.locator(editor)).toBeVisible();
  await expect(page.getByRole("button", { name: "Готово", exact: true })).toBeVisible();
  expect(await free(".title--edit")).toBeGreaterThanOrEqual(0);
});

test("the keyboard keeps the line in view and returns to the same caret", async ({ page }) => {
  const lines = Array.from({ length: 60 }, (_, i) => `Параграф ${i + 1}`);
  await open(page, "light", lines.join("\n\n"));
  const at = (body: string) => page.locator(body).getByText("Параграф 31", { exact: true });
  await page.evaluate(async () => void (await document.fonts.ready));
  // the text is drawn once more when its links are known: a line taken before that is not on the page any more
  await expect(async () => {
    await at(reader).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(at(reader)).toBeInViewport({ timeout: 500 });
  }).toPass();
  const y = (body: string) => at(body).evaluate((el) => el.getBoundingClientRect().top);
  const before = await y(reader);
  await page.keyboard.press("ControlOrMeta+e");
  await expect(page.locator(editor)).toBeFocused();
  expect(Math.abs((await y(editor)) - before)).toBeLessThan(1);
  await at(editor).click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(at(reader)).toBeVisible();
  expect(Math.abs((await y(reader)) - before)).toBeLessThan(1);
  await page.keyboard.press("ControlOrMeta+e");
  await expect(page.locator(editor)).toBeFocused();
  await page.keyboard.insertText("!");
  await expect(page.locator(editor)).toContainText("Параграф 3!1");
});

test("plain and formatted paragraphs keep the same ink in a replaced record", async ({ page }) => {
  await open(page, "dark", "Тропа\n\n**Река**", { status: "superseded" });
  let ink = "";
  // the text is drawn once more when its links are known: a line taken before that has no colour
  await expect(async () => {
    const line = page.locator(reader).getByText("Тропа");
    ink = await line.evaluate((el) => getComputedStyle(el).color);
    expect(ink).toMatch(/^rgb/);
  }).toPass();
  await pencil(page).click();
  for (const word of ["Тропа", "Река"])
    await expect(page.locator(editor).getByText(word)).toHaveCSS("color", ink);
});

async function keepLine(page: Page, word: string) {
  const at = (body: string) => page.locator(body).getByText(word, { exact: true });
  const y = (body: string) => at(body).evaluate((el) => el.getBoundingClientRect().top);
  await page.evaluate(() => document.fonts.ready.then(() => {}));
  // the text is drawn once more when its links are known: a line taken before that is no longer on the page
  await expect(async () => {
    await at(reader).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(100);
    await expect(at(reader)).toBeInViewport({ timeout: 100 });
  }).toPass();
  const before = await y(reader);
  await page.keyboard.press("ControlOrMeta+e");
  await expect(page.locator(editor)).toBeFocused();
  await expect(at(editor)).toBeInViewport();
  expect(Math.abs((await y(editor)) - before)).toBeLessThan(1);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(at(reader)).toBeVisible();
  await expect(at(reader)).toBeInViewport();
  expect(Math.abs((await y(reader)) - before)).toBeLessThan(1);
}

for (const kind of ["note", "deviation"])
  test(`source lines survive a hidden title or a named body, ${kind}`, async ({ page }) => {
    const label = { ru: "Дорога к реке 🛶" };
    const lines = Array.from({ length: 44 }, (_, i) => `Пункт маршрута ${i + 1}`);
    const payload = { kind, label, description: kind === "deviation" ? { ru: "В обход" } : null };
    if (kind === "note") lines.unshift(label.ru);
    await open(page, "light", lines.join("\n\n"), { payload });
    await keepLine(page, "Пункт маршрута 25");
  });

test("a text made of two fields keeps its pane scroll without guessing a block", async ({ page }) => {
  const lines = Array.from({ length: 60 }, (_, i) => `Стоянка ${i + 1}`);
  await open(page, "light", lines.join("\n\n"), { payload: { description: { ru: "Продолжение" } } });
  // the text is drawn once more when its links are known: a line taken before that is no longer on the page
  const line = page.locator(reader).getByText("Стоянка 30");
  await expect(async () => {
    await line.evaluate((el) => el.scrollIntoView());
    await page.waitForTimeout(100);
    await expect(line).toBeInViewport({ timeout: 100 });
  }).toPass();
  const scroll = () => page.locator(note).evaluate((el) => el.scrollTop + document.body.scrollTop);
  const before = await scroll();
  expect(before).toBeGreaterThan(0);
  await page.keyboard.press("ControlOrMeta+e");
  await expect(page.locator(editor)).toBeFocused();
  expect(await scroll()).toBe(before);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(reader).getByText("Продолжение")).toBeVisible();
  expect(await scroll()).toBe(before);
});

test("a deep list and table stay in view when the editor draws only part of the text", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize({ width: isMobile ? 390 : 1280, height: 800 });
  const parts = Array.from({ length: 60 }, (_, i) =>
    [
      `Участок ${i} со **спуском** к озеру.`,
      `- Сосна ${i}\n- Ель ${i}\n- Ива ${i}`,
      `| Путь | Часы |\n|---|---|\n| Обход ${i} | 2 |\n| Брод ${i} | 3 |`,
    ].join("\n\n"),
  );
  await open(page, "light", parts.join("\n\n"));
  await keepLine(page, "Обход 48");
});

/** A text typed over the record that amemo did not take. */
const refused = (label: string, body: string, why: string, issues = {}) => {
  const at = Date.now();
  const who = { id: "refused-field", by: "", crystal: null, base: null, began: at, at };
  const empty = { fields: {}, other: [], sources: {} };
  return JSON.stringify({
    target: "atom",
    kind: "note",
    label,
    summary: "",
    body,
    whole: true,
    revision: 1,
    values: {},
    extra: [],
    sources: [],
    session: { ...who, state: "refused", why, issues: { ...empty, ...issues } },
  });
};
const DRAFT = `amemo.draft:edit:${REF}`;
const lay = (page: Page, text: string) =>
  page.addInitScript(({ key, text }) => localStorage.setItem(key, text), { key: DRAFT, text });

test("what is said of a typed text takes one line, and no letter moves for it", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "on a phone the place and the words take a line each");
  const body = "По тропе к реке";
  await open(page, "light", body, { payload: { summary_plain: undefined } });
  const text = page.locator(reader);
  await expect(text.getByText(body)).toBeVisible();
  const look = async () => {
    const at: { width: number; line: number; text?: number }[] = [];
    for (const width of [1440, 1024, 860, 760]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(300);
      const line = await page.locator(".rec__meta").boundingBox();
      at.push({ width, line: line?.height ?? 0, text: (await text.boundingBox())?.y });
    }
    return at;
  };
  const before = await look();
  const title = views[REF].payload.label.ru;
  await lay(page, refused(title, `${body} и назад`, "в источнике нет такой цитаты, проверьте её ещё раз"));
  await page.reload();
  const state = page.locator(".rec__meta .sessline");
  await expect(state.getByText("Не записалось", { exact: true })).toBeVisible();
  await expect(state.getByRole("button", { name: /^В источнике нет такой цитаты/ })).toBeVisible();
  await expect(text.getByText("и назад")).toBeVisible();
  expect(await look()).toEqual(before);
  // two lines are 48 px high
  for (const { width, line } of before) expect(line, `${width} px`).toBeLessThan(30);
});

for (const field of ["label", "body"])
  test(`Correct focuses the refused ${field} on the first opening of the editor`, async ({ page }) => {
    await lay(page, refused("Маршрут", "К реке", "нужно уточнить", { [field]: "Уточните" }));
    await open(page, "light", "По тропе");
    await expect(page.locator(reader).getByText("К реке")).toBeVisible();
    await page.getByRole("button", { name: "Исправить" }).click();
    const name = field === "label" ? "Название" : "Текст записи";
    await expect(page.getByRole("textbox", { name, exact: true })).toBeFocused();
  });

test("a drawn list and paragraph accept the menu and a mouse selection", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop mouse interaction");
  const source = "Длинный **переход** до воды.\n\n- Роща\n- Берег\n\n**Ива**";
  await open(page, "light", source);
  await pencil(page).click();
  const body = page.locator(editor);
  const item = body.getByText("Берег", { exact: true });
  await expect(item).toBeVisible();
  const point = await item.evaluate((el) => {
    const range = document.createRange();
    range.setStart(el.firstChild ?? el, 2);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y, { button: "right" });
  await expect(page.getByRole("menu", { name: "Оформление" })).toBeVisible();
  await page.getByRole("menuitem", { name: /Добавить ссылку/ }).click();
  await expect(body).toContainText("Бе[[]]рег");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(body).toContainText("Берег");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(body).toContainText("Бе[[]]рег");
  await page.keyboard.press("ControlOrMeta+z");

  const paragraph = body.locator(".cm-block p").filter({ hasText: "Длинный" });
  const box = await paragraph.boundingBox();
  if (!box) throw new Error("Missing paragraph");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 48, y, { steps: 4 });
  await page.mouse.up();
  const selected = () => page.evaluate(() => window.getSelection()?.toString());
  expect(await selected()).toMatch(/^Дли/);
  await item.click({ position: { x: 12, y: 12 }, modifiers: ["Shift"] });
  expect(await selected()).toContain("Роща");
  await body.getByText("Ива", { exact: true }).dblclick();
  expect(await selected()).toBe("Ива");
  await page.keyboard.press("ControlOrMeta+a");
  const copied = await body.evaluate((el) => {
    const clipboardData = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }));
    return clipboardData.getData("text/plain");
  });
  expect(copied).toBe(source);
});

test("the picture button opens the picture without exposing its source", async ({ page }) => {
  await open(page, "light", "В пути.\n\n![Схема](https://example.org/map.png)");
  await pencil(page).click();
  const body = page.locator(editor);
  await body.getByRole("button", { name: "Показать" }).click();
  await expect(body.locator(".cm-block .pic__box img")).toBeVisible();
  await expect(body).not.toContainText("![Схема]");
});

test("reduced motion keeps the copy still and the rendered words remain searchable", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.removeItem("amemo.motion"));
  await open(page, "light", "Идём через **перевал**.");
  await expect(page.locator(reader).getByText("перевал")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-move", "fade");
  const pane = page.locator(".rec");
  await pane.evaluate((el) => {
    const observer = new MutationObserver(() => {
      const copy = el.querySelector(".rec__page--still .rec__text > .prose:not(.rec__lead)");
      if (!copy) return;
      const style = getComputedStyle(copy);
      (el as HTMLElement).dataset.held = [style.animationName, style.transitionProperty].join("/");
      observer.disconnect();
    });
    observer.observe(el, { childList: true });
  });
  await pencil(page).click();
  const body = page.locator(editor);
  await expect(body.locator("strong")).toBeVisible();
  await expect(pane).toHaveAttribute("data-held", "none/none");
  await expect(pane.locator(".rec__page--still")).toHaveCount(0);
  const found = await body.evaluate((el) => {
    const browser = window as typeof window & { find(text: string): boolean };
    const selection = window.getSelection();
    selection?.removeAllRanges();
    return browser.find("перевал") && el.contains(selection?.anchorNode ?? null);
  });
  expect(found).toBe(true);
});
