import { expect, type Locator, test } from "@playwright/test";
import { openSearch, searchAll, searchButton, searchField } from "./find";

test("Shift+Enter in the search window opens the page of all results", async ({ page }) => {
  await page.goto("./records");
  await searchAll(page, "погрешность");
  await expect(page).toHaveURL(/\/search\?.*q=/);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1 })).toHaveText("Поиск: погрешность");
  await expect(main.getByRole("link").first()).toContainText("Погрешность влажности В-2");
});

test("окно поиска одного размера, что бы ни нашлось; на телефоне это весь экран", async ({
  page,
  isMobile,
}) => {
  await page.goto("./records");
  const field = await openSearch(page);
  const box = () => page.locator(".fwin").boundingBox();
  const size = await box();
  if (isMobile) expect(size).toEqual({ x: 0, y: 0, ...page.viewportSize() });
  else expect(size).toMatchObject({ width: 640, height: 576 });
  await field.fill("погрешность");
  await expect(page.getByRole("option", { name: /^Погрешность влажности В-2/ })).toBeVisible();
  expect(await box()).toEqual(size);
  await field.fill("нет такого");
  await expect(page.locator(".fwin__say")).toHaveText("Ничего не нашлось");
  expect(await box()).toEqual(size);
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(searchButton(page)).toBeFocused();
});

test("фильтр вида попадает в URL, меню остаётся открытым и возвращает ← и Esc", async ({ page }) => {
  await page.goto("./search?q=погрешность");
  const filters = page.getByRole("main").getByRole("button", { name: "Фильтры", exact: true });
  await filters.click();
  await page.getByRole("option", { name: "Вид", exact: true }).click();
  await page.getByRole("option", { name: "Урок", exact: true }).click();
  await expect(page).toHaveURL(/kind=lesson(&|$)/);
  await expect(page.getByRole("option", { name: "Урок, выбрано" })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("option", { name: "Кристалл", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(filters).toBeFocused();
  await expect(page.getByRole("main").getByRole("link")).toHaveCount(1);
});

test("клавиша / открывает поиск", async ({ page, isMobile }) => {
  test.skip(isMobile, "клавиатура — на компьютере");
  await page.goto("./records");
  await expect(page.getByRole("link", { name: /Диапазон температуры Т-1/ })).toBeVisible();
  await page.keyboard.press("/");
  await expect(searchField(page)).toBeFocused();
});

test("ошибка службы: что сломалось и «Повторить»", async ({ page }) => {
  await page.goto("./search?q=ошибка");
  await expect(page.getByRole("alert")).toContainText("База не отвечает");
  await expect(page.getByRole("button", { name: "Повторить" })).toBeVisible();
});

test("фильтр списка записей живёт в адресе: перезагрузка оставляет тот же набор", async ({ page }) => {
  await page.goto("./records");
  const count = page.locator(".page-head .count");
  const all = await count.textContent();
  // the choices are in the panel of the «Фильтры» pill; a chosen one stands beside it as a chip
  await page
    .getByRole("main")
    .getByRole("button", { name: /^Фильтры/ })
    .click();
  await page.getByRole("button", { name: /Статус$/ }).click();
  await page.getByRole("option", { name: "Проверено", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/status=/);
  await expect(count).not.toHaveText(all ?? "");
  const filtered = await count.textContent();
  await page.reload();
  await expect(page.locator(".recfilters .uifilter__chip")).toHaveText(/Проверено/);
  await expect(count).toHaveText(filtered ?? "");
  await page.getByRole("button", { name: "Убрать фильтр «Проверено»" }).click();
  await expect(count).toHaveText(all ?? "");
});

/** A deed of the bar of a choice: on a phone what does not fit into the bar stands under «Ещё». */
async function deed(bar: Locator, name: string) {
  await expect(bar).toBeVisible();
  const button = bar.getByRole("button", { name, exact: true });
  if (await button.isVisible()) return button.click();
  await bar.getByRole("button", { name: "Ещё" }).click();
  await bar.page().getByRole("menuitem", { name, exact: true }).click();
}

test("все отобранные — в папку одним запросом, одна строка «Отменить»; те же — в подборку", async ({
  page,
}) => {
  await page.goto("./records?status=needs_review");
  await expect(page.locator(".recfilters .uifilter__chip")).toHaveText(/Ждёт проверки/);
  const count = page.locator(".page-head .count");
  await expect(count).toHaveText(/^3 /);
  const n = Number((await count.textContent())?.match(/\d+/)?.[0]);
  await page
    .getByRole("checkbox", { name: /^Выбрать «/ })
    .first()
    .check();
  const bar = page.getByRole("toolbar", { name: "Выбранные записи" });
  if (n > 1) await deed(bar, `Все ${n}`);
  await deed(bar, "Экспорт");
  const dlg = page.getByRole("dialog", { name: "Выгрузить подборкой" });
  await expect(dlg.getByText(new RegExp(`^В подборке ${n} запис`))).toBeVisible();
  await page.keyboard.press("Escape");
  const moves: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/records/move")) moves.push(r.postData() ?? "");
  });
  await deed(bar, "В папку");
  await page.getByRole("radio", { name: "Архив" }).check({ force: true });
  await page.getByRole("dialog").getByRole("button", { name: "Перенести в папку" }).click();
  await expect(page.getByRole("button", { name: "Отменить" })).toHaveCount(1);
  await expect(bar).toBeHidden();
  await expect.poll(() => moves.length).toBe(1);
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(count).toHaveText(new RegExp(`^${n} `));
});
