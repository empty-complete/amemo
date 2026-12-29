import { expect, type Page, test } from "@playwright/test";
import { searchField } from "./find";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
/** The source of that record, as its line names it, and the page of the file itself. */
const MANUAL = "Руководство_МС-1.pdf, стр. 12";
const FILE = "./object/0193b7c2-5e1a-7d40-9f2e-0000000000a1";

/** «Источник» of the panel at the right; on a phone a page of its own, which has the name of the document. */
const sourceBeside = (page: Page, isMobile: boolean, document = "Руководство_МС-1.pdf") =>
  page.getByRole("complementary", { name: isMobile ? document : "Источник", exact: true });

test("от поиска к записи: заголовок, формула, цитата; её страница PDF встаёт рядом", async ({
  page,
  isMobile,
}) => {
  await page.goto("./search?q=погрешность");
  await page
    .getByRole("main")
    .getByRole("link", { name: /Погрешность влажности В-2/ })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Погрешность влажности В-2: ±2 %" }),
  ).toBeVisible();
  await expect(page.locator(".prose .katex-display")).toBeVisible();
  await expect(page.locator(".rec__quote")).toContainText("Погрешность ±2 % в диапазоне от 10 до 90 %");
  // nothing stands beside the text until it is asked for
  await expect(page.locator(".beside")).toHaveCount(0);
  await page.getByRole("button", { name: MANUAL }).click();
  const beside = sourceBeside(page, isMobile);
  await expect(beside.locator(".textLayer mark.q").first()).toBeInViewport({ timeout: 15_000 });
  await page.keyboard.press("Escape");
  await expect(beside).toHaveCount(0);
  await expect(page.getByRole("button", { name: MANUAL })).toBeFocused();
});

test("«Ещё» → «Сведения» → «Исходник»; a view=source address of an old release opens the page itself", async ({
  page,
}) => {
  await page.goto(`./atom/${A3}?view=source`);
  await page.getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Сведения" }).click();
  await page
    .getByRole("complementary", { name: "Сведения" })
    .getByRole("button", { name: "Исходник" })
    .click();
  const text = page.getByRole("complementary", { name: "Исходник" });
  await expect(text).toContainText("kind: parameter");
  await expect(page.getByRole("complementary", { name: "Сведения" })).toHaveCount(0);
});

test("от записи к её вещи: значения ведут каждое в свою запись, упоминания — закрытые строки", async ({
  page,
}) => {
  await page.goto(`./atom/${A3}`);
  await page.locator(".rec__meta").getByRole("link", { name: "Датчик влажности В-2" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Датчик влажности В-2" })).toBeVisible();
  // two records say different things: both stand
  const values = page.locator(".facts");
  await expect(values.getByRole("link", { name: /^(±2|до 12)\s%$/ })).toHaveCount(2);
  const terms = page.getByRole("list", { name: "Термины" });
  await expect(terms).toHaveCount(0);
  await page.getByRole("button", { name: /^Термины 1/ }).click();
  await expect(terms.getByRole("link", { name: "Точка росы" })).toBeVisible();
  await values.getByRole("link", { name: /^±2\s%$/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Погрешность влажности В-2/ })).toBeVisible();
});

test("от записи к источнику: место в таблице, из заголовка — документ с цитируемыми ячейками", async ({
  page,
  isMobile,
}) => {
  await page.goto("./atom/atm:0193b7c2-5e1a-7d40-9f2e-000000000016");
  const table = "Наблюдения_ноябрь.xlsx";
  await page.getByRole("button", { name: `${table}, лист В-2, B4:C9` }).click();
  await sourceBeside(page, isMobile, table).getByRole("link", { name: table, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Наблюдения ноябрь" })).toBeVisible();
  await page.getByRole("button", { name: table, exact: true }).click();
  await expect(page.getByRole("table", { name: "Лист В-2" }).locator("td[data-cited]")).toHaveCount(12);
});

test("изменения: дни и фильтр по автору", async ({ page }) => {
  await page.goto("./changes");
  await expect(page.getByRole("region", { name: "Сегодня" })).toBeVisible();
  await page.locator(".change-filter").click();
  await page.locator(".stepmenu__row").getByText("Автор", { exact: true }).click();
  await page.locator(".stepmenu__row").getByText("Вы", { exact: true }).click();
  await expect(page).toHaveURL(/who=person/);
  await expect(page.getByText("(агент)")).toHaveCount(0);
  const author = page.locator(".change-chips .uifilter__chip");
  await expect(author).toHaveCSS("height", "28px");
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator("html")).toHaveAttribute("data-w", "slim");
  await expect(author).toHaveCSS("height", "28px");
  const point = await author.getByRole("button").evaluate((el) => {
    const { left, top } = el.getBoundingClientRect();
    return { x: left - 6, y: top - 10 };
  });
  await page.mouse.click(point.x, point.y);
  await expect(author).toHaveCount(0);
});

test("⌘K: в окне поиска находится место программы", async ({ page, isMobile }) => {
  test.skip(isMobile, "клавиатура — на компьютере");
  await page.goto("./records");
  await expect(page.getByRole("link", { name: /Диапазон температуры Т-1/ })).toBeVisible();
  // ASCII makes the browser send keydown even before the field has arrived
  await page.keyboard.press("Control+k");
  await page.keyboard.type("changes");
  await expect(searchField(page)).toHaveValue("changes");
  await page.getByRole("option", { name: /^Изменения/ }).click();
  await expect(page).toHaveURL(/\/changes/);
});

test("содержание записи: формула с обозначениями и таблица с единицами", async ({ page }) => {
  await page.goto("./atom/atm:0193b7c2-5e1a-7d40-9f2e-000000000021");
  const formula = page.getByRole("region", { name: "Формула" });
  await expect(formula.locator(".katex").first()).toBeVisible();
  await expect(formula.getByRole("definition").first()).toContainText("точка росы");
  await page.goto("./atom/atm:0193b7c2-5e1a-7d40-9f2e-000000000022");
  const table = page.getByRole("region", { name: "Таблица", exact: true });
  await expect(table.getByRole("columnheader", { name: "В-2, %" })).toBeVisible();
  await expect(table.getByRole("row")).toHaveCount(5);
});

// Контраст чёрной печати на белой бумаге с фильтром страницы и фоном отметки.
async function quoteContrast(page: Page, blend: "multiply" | "screen") {
  const layer = page.locator(".textLayer:has(mark.q)").first();
  await expect(layer).toHaveCSS("mix-blend-mode", blend);
  const ratio = await layer.evaluate((el) => {
    const canvas = el.parentElement?.querySelector("canvas");
    const mark = el.querySelector("mark.q");
    const ctx = document.createElement("canvas").getContext("2d");
    if (!canvas || !mark || !ctx) throw new Error("Missing PDF layer");
    ctx.filter = getComputedStyle(canvas).filter;
    ctx.fillStyle = "black";
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = "white";
    ctx.fillRect(1, 0, 1, 1);
    ctx.filter = "none";
    ctx.globalCompositeOperation = getComputedStyle(el).mixBlendMode as GlobalCompositeOperation;
    ctx.fillStyle = getComputedStyle(mark).backgroundColor;
    ctx.fillRect(0, 0, 2, 1);
    const pixels = ctx.getImageData(0, 0, 2, 1).data;
    const channel = (i: number) => {
      const c = (pixels[i] ?? 0) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const light = (i: number) => 0.2126 * channel(i) + 0.7152 * channel(i + 1) + 0.0722 * channel(i + 2);
    const a = light(0);
    const b = light(4);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
}

test("страница PDF в тёмной теме: перекрашена под палитру, «Как в файле» возвращает цвета и запоминается", async ({
  page,
}) => {
  await page.goto(FILE);
  await page.getByRole("button", { name: "Руководство_МС-1.pdf" }).click();
  const btn = page.getByRole("button", { name: "Как в файле" });
  const canvas = page.locator(".pdf__inner canvas").first();
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  await expect(btn).toBeHidden();
  const filter = () => canvas.evaluate((c) => getComputedStyle(c).filter);
  expect(await filter()).toBe("none");
  await quoteContrast(page, "multiply");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expect(btn).toBeVisible();
  expect(await filter()).toContain("invert");
  await quoteContrast(page, "screen");
  await btn.click();
  await expect(btn).toHaveAttribute("aria-pressed", "true");
  expect(await filter()).not.toContain("invert");
  await quoteContrast(page, "multiply");
  await page.reload();
  await page.getByRole("button", { name: "Руководство_МС-1.pdf" }).click();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expect(page.getByRole("button", { name: "Как в файле" })).toHaveAttribute("aria-pressed", "true");
});

test("PDF целиком: открыт на странице цитаты, листается и переходит к странице; на весь экран", async ({
  page,
  isMobile,
}) => {
  await page.goto(FILE);
  await page.getByRole("button", { name: "Руководство_МС-1.pdf" }).click();
  const pdf = page.locator(".pdf");
  await expect(pdf.locator(".textLayer mark.q").first()).toBeAttached({ timeout: 15_000 });
  await expect(pdf.locator(".pdf__pages")).toHaveText("Стр. из 2");
  await expect(pdf.locator(".pdf__sheet")).toHaveCount(2);
  // Поля листа выходят за край панели, строка помещается целиком.
  const sheet = pdf.locator('.pdf__sheet[data-page="2"]');
  const doc = pdf.locator(".pdf__doc");
  const width = await doc.evaluate((el) => el.clientWidth);
  expect(await sheet.evaluate((el) => el.clientWidth)).toBeGreaterThan(width);
  const box = await doc.boundingBox();
  const line = await sheet.locator(".textLayer mark.q").first().boundingBox();
  expect(line?.x ?? 0).toBeGreaterThanOrEqual(box?.x ?? 0);
  expect((line?.x ?? 0) + (line?.width ?? 0)).toBeLessThanOrEqual((box?.x ?? 0) + (box?.width ?? 0));
  const go = pdf.getByRole("textbox", { name: "Перейти к странице" });
  const sheetWidth = () => sheet.evaluate((el) => el.clientWidth);
  const narrow = await sheetWidth();
  await pdf.getByRole("button", { name: "На весь экран" }).click();
  await expect(page.locator(".pdf[data-full]")).toBeVisible();
  if (!isMobile) await expect.poll(sheetWidth).toBeGreaterThan(narrow);
  await expect(sheet.locator(".textLayer mark.q").first()).toBeInViewport();
  await expect(go).toHaveValue("2");
  await pdf.getByRole("button", { name: "Свернуть", exact: true }).click();
  await expect(page.locator(".pdf[data-full]")).toHaveCount(0);
  await expect.poll(sheetWidth).toBe(narrow);
  await expect(sheet.locator(".textLayer mark.q").first()).toBeInViewport();
  await go.fill("1");
  await go.press("Enter");
  await expect(go).toHaveValue("1");
  await expect(pdf.locator('.pdf__sheet[data-page="1"]')).toBeInViewport();
  await go.fill("2");
  await go.press("Enter");
  await expect(go).toHaveValue("2");
  await expect(pdf.locator('.pdf__sheet[data-page="2"]')).toBeInViewport();
});

test("beside a record a PDF scrolls inside its place, also in a low window; a press on it opens the document", async ({
  page,
  isMobile,
}) => {
  if (!isMobile) await page.setViewportSize({ width: 1200, height: 640 });
  await page.goto(`./atom/${A3}`);
  await page.getByRole("button", { name: MANUAL }).click();
  const beside = sourceBeside(page, isMobile);
  await expect(beside.locator(".textLayer mark.q").first()).toBeInViewport({ timeout: 15_000 });
  const go = beside.getByRole("textbox", { name: "Перейти к странице" });
  await expect(go).toHaveValue("2");
  await expect(beside.locator(".pdf__pages")).toHaveText("Стр. из 2");
  const place = await beside.boundingBox();
  const doc = await beside.locator(".pdf__doc").boundingBox();
  expect(doc?.height ?? 0).toBeGreaterThan(150);
  // the pages have their own window: they do not all stand one under another, drawn at once
  expect(doc?.height ?? 0).toBeLessThan(place?.height ?? 0);
  await beside.getByRole("button", { name: "Предыдущая страница" }).click();
  await expect(go).toHaveValue("1");
  await expect(beside.locator('.pdf__sheet[data-page="1"]')).toBeInViewport();
  await beside.locator('[data-page="1"] .textLayer span', { hasText: "Комплект" }).first().click();
  await expect(page).toHaveURL(/\/object\//);
});

test("a tag on the record leads to the records with this tag", async ({ page }) => {
  await page.goto(`./atom/${A3}`);
  await page.getByRole("main").getByRole("link", { name: "#метео", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname.endsWith("/records") && url.searchParams.has("tag"));
  const main = page.getByRole("main");
  await expect(main.getByText("#метео", { exact: true }).first()).toBeVisible();
  await expect(main.getByRole("link", { name: /Погрешность влажности В-2/ }).first()).toBeVisible();
  await expect(main.locator(".rowgrid__title").filter({ hasText: /^Мачта М-2$/ })).toHaveCount(0);
});

test("the phone shows the menu of both unfinished and discarded drafts before a press", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.addInitScript(() => {
    const id = "a".repeat(32);
    const draft = { id, text: "Сверить замеры", about: null, lang: "ru", updated: new Date().toISOString() };
    localStorage.setItem(`amemo.capture:${id}`, JSON.stringify(draft));
  });
  await page.goto("./drafts");
  const row = page.locator(".drafts .rowgrid__row").filter({ hasText: "Сверить замеры" });
  for (const action of ["Убрать", "Удалить"]) {
    await expect(row.locator(".rowgrid__menu")).toHaveCSS("opacity", "1");
    await row.getByRole("button", { name: "Ещё", exact: true }).click();
    const choice = page.getByRole("menuitem", { name: action, exact: true });
    await expect(choice).toBeVisible();
    if (action === "Убрать") {
      await choice.click();
      await expect(row.getByText("Убран", { exact: true })).toBeVisible();
    }
  }
});

test("the first line of list titles lines up with the panel head", async ({ page }) => {
  for (const route of ["records", "search?q=ветер", "drafts", "?view=map", "changes", "news"]) {
    await page.goto(`./${route}`);
    const title = page.locator("main .sheet-head h1").first();
    await expect(title).toBeVisible();
    const middle = await title.evaluate((el) => {
      const top = el.closest("main")?.getBoundingClientRect().top ?? 0;
      return el.getBoundingClientRect().top - top + Number.parseFloat(getComputedStyle(el).lineHeight) / 2;
    });
    const phone = await page.locator("html").getAttribute("data-w");
    expect(Math.abs(middle - (phone === "slim" ? 32 : 24))).toBeLessThan(1);
  }
});

test("record rows have one Tab stop and a layout set by the width of the page", async ({ page }) => {
  await page.goto("./records");
  const list = page.locator(".record-list .rowgrid");
  const row = list.locator(".rowgrid__open").first();
  await expect(row).toBeVisible();
  await expect(list.locator('a[tabindex="0"]')).toHaveCount(1);
  await row.focus();
  await page.keyboard.press("ArrowDown");
  await expect(list.locator(".rowgrid__open").nth(1)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByRole("toolbar", { name: "Выбранные записи" })).toContainText("Выбрано 1");
  await expect(page.locator(".record-list > .page-head")).not.toHaveCSS("box-shadow", "none");
  const picked = list.locator(".rowgrid__row[data-selected]");
  const shade = await picked.evaluate((el) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--select)";
    el.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  await picked.locator(".rowgrid__tick").hover();
  await expect(picked.locator(".rowgrid__open")).toHaveCSS("background-color", shade);
  const width = await page.locator(".record-list").evaluate((el) => el.clientWidth);
  if (width < 640) {
    await expect(picked.locator(".rowgrid__open")).toHaveCSS("border-radius", "0px");
  } else {
    await expect(list.locator(".rowgrid__kind").first()).toHaveCSS("width", "144px");
  }
  await page.keyboard.press("Escape");
  await expect(page.locator(".record-list__choose")).toBeFocused();
  const head = page.locator(".record-list > .page-head");
  const filters = head.getByRole("button", { name: "Фильтры", exact: true });
  await expect(filters.locator("svg")).toBeVisible();
  await expect(filters.locator("span")).toHaveText("Фильтры");
  if (width < 640) await expect(filters.locator("span")).toBeHidden();
  else await expect(filters.locator("span")).toBeVisible();
  expect(await head.evaluate((el) => el.clientWidth)).toBe(width);
  const inset = width < 640 ? "16px" : "48px";
  await expect(head).toHaveCSS("padding-left", inset);
  await expect(head).toHaveCSS("padding-right", inset);
  await expect(row).toHaveCSS("min-height", width < 640 ? "56px" : "40px");
  await expect(list.locator(".rowgrid__about").first()).toHaveCSS("display", width < 944 ? "none" : "block");
});
