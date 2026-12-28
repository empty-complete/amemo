import { expect, test } from "@playwright/test";
import { searchField } from "./find";

const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";

test("от поиска к записи: заголовок, формула, цитата подсвечена на странице PDF", async ({ page }) => {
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
  const panel = page.getByRole("complementary", { name: "Источник" });
  await expect(panel).toContainText("Цитата найдена");
  await expect(panel.locator(".textLayer mark.q").first()).toBeAttached({ timeout: 15_000 });
  await expect(panel.locator(".pdf__note")).toHaveCount(0);
});

test("режимы записи: исходник и вид для агента", async ({ page }) => {
  await page.goto(`./atom/${A3}`);
  await page.getByRole("button", { name: "Исходник" }).click();
  await expect(page).toHaveURL(/view=source/);
  await expect(page.getByLabel("Исходник записи")).toContainText("kind: parameter");
  await page.getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("menuitem", { name: "Как видит агент" }).click();
  await expect(page.getByRole("region", { name: "Запись, как её получает агент" })).toContainText(
    "verdict: ok",
  );
});

test("от записи к объекту: полнота, «Нужно», расхождение раскрывается", async ({ page }) => {
  await page.goto(`./atom/${A3}`);
  await page.getByLabel("Свойства").getByRole("link", { name: "Датчик влажности В-2" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Датчик влажности В-2" })).toBeVisible();
  await expect(page.getByRole("img", { name: /Известно 2 из 7/ })).toBeVisible();
  await expect(page.getByText("Нужно", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /2 значения/ }).click();
  await expect(page.getByRole("list", { name: "Кандидаты" })).toContainText("расхождение до 12 %");
});

test("от записи к источнику: лист с цитируемыми ячейками", async ({ page }) => {
  await page.goto("./atom/atm:0193b7c2-5e1a-7d40-9f2e-000000000016");
  const panel = page.getByRole("complementary", { name: "Источник" });
  await panel.getByRole("radio", { name: "Источник 2" }).click();
  await panel.getByRole("link", { name: "Страница источника" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Наблюдения ноябрь" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Лист В-2" }).locator("td[data-cited]")).toHaveCount(12);
});

test("изменения: дни и фильтр «Люди»", async ({ page }) => {
  await page.goto("./changes");
  await expect(page.getByRole("region", { name: "Сегодня" })).toBeVisible();
  await page.getByRole("radio", { name: "Люди" }).click();
  await expect(page).toHaveURL(/who=person/);
  await expect(page.getByText("(агент)")).toHaveCount(0);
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

test("страница PDF в тёмной теме: перекрашена под палитру, «Как в файле» возвращает цвета и запоминается", async ({
  page,
}) => {
  await page.goto("./atom/atm:0193b7c2-5e1a-7d40-9f2e-00000000000b");
  const btn = page.getByRole("button", { name: "Как в файле" });
  const canvas = page.locator(".pdf__inner canvas").first();
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  await expect(btn).toBeHidden();
  const filter = () => canvas.evaluate((c) => getComputedStyle(c).filter);
  expect(await filter()).toBe("none");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expect(btn).toBeVisible();
  expect(await filter()).toContain("invert");
  await btn.click();
  await expect(btn).toHaveAttribute("aria-pressed", "true");
  expect(await filter()).not.toContain("invert");
  await page.reload();
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
  });
  await expect(page.getByRole("button", { name: "Как в файле" })).toHaveAttribute("aria-pressed", "true");
});

test("PDF целиком: открыт на странице цитаты, листается и переходит к странице; на весь экран", async ({
  page,
}) => {
  await page.goto("./atom/atm:0193b7c2-5e1a-7d40-9f2e-00000000000b");
  const panel = page.getByRole("complementary", { name: "Источник" });
  await expect(panel.locator(".textLayer mark.q").first()).toBeAttached({ timeout: 15_000 });
  const where = panel.getByText(/^Стр\. \d+ из 2$/);
  await expect(where).toBeVisible();
  await expect(panel.locator(".pdf__sheet")).toHaveCount(2);
  const go = panel.getByRole("textbox", { name: "Перейти к странице" });
  await go.fill("1");
  await go.press("Enter");
  await expect(where).toHaveText("Стр. 1 из 2");
  await go.fill("2");
  await go.press("Enter");
  await expect(where).toHaveText("Стр. 2 из 2");
  await panel.getByRole("button", { name: "На весь экран" }).click();
  await expect(panel.locator(".pdf[data-full]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel.locator(".pdf[data-full]")).toHaveCount(0);
});

test("a low window with a long quote still shows the page of the PDF, and the panel scrolls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 640 });
  await page.goto("./atom/atm:0193b7c2-5e1a-7d40-9f2e-00000000000b");
  const panel = page.getByRole("complementary", { name: "Источник" });
  await expect(panel.locator(".textLayer mark.q").first()).toBeAttached({ timeout: 15_000 });
  const doc = await panel.locator(".pdf__doc").boundingBox();
  expect(doc?.height ?? 0).toBeGreaterThan(150);
  await panel.getByRole("link", { name: "Страница источника" }).scrollIntoViewIfNeeded();
  await expect(panel.getByRole("link", { name: "Страница источника" })).toBeInViewport();
});

test("a tag on the record leads to the records with this tag", async ({ page }) => {
  await page.goto(`./atom/${A3}`);
  await page.getByLabel("Свойства").getByRole("link", { name: "#метео", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname.endsWith("/records") && url.searchParams.has("tag"));
  const main = page.getByRole("main");
  await expect(main.getByText("#метео", { exact: true }).first()).toBeVisible();
  await expect(main.getByRole("link", { name: /Погрешность влажности В-2/ }).first()).toBeVisible();
  await expect(main.locator(".rowgrid__title").filter({ hasText: /^Мачта М-2$/ })).toHaveCount(0);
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
  await page.keyboard.press("Escape");
  await expect(page.locator(".record-list__choose")).toBeFocused();
  const width = await page.locator(".record-list").evaluate((el) => el.clientWidth);
  const head = page.locator(".record-list > .page-head");
  expect(await head.evaluate((el) => el.clientWidth)).toBe(width);
  const inset = width < 640 ? "16px" : "48px";
  await expect(head).toHaveCSS("padding-left", inset);
  await expect(head).toHaveCSS("padding-right", inset);
  await expect(row).toHaveCSS("min-height", width < 640 ? "56px" : "40px");
  await expect(list.locator(".rowgrid__about").first()).toHaveCSS("display", width < 944 ? "none" : "block");
});
