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

test("фильтр вида попадает в URL, меню остаётся открытым и возвращает ← и Esc", async ({
  page,
  isMobile,
}) => {
  await page.goto("./search?q=погрешность");
  const filters = page.getByRole("main").getByRole("button", { name: "Фильтры", exact: true });
  await page.locator("#search-title").focus();
  await page.keyboard.press("Tab");
  await expect(filters).toBeFocused();
  expect(await filters.innerText()).toBe(isMobile ? "" : "Фильтры");
  await expect(filters).toHaveCSS("outline-style", "none");
  await expect(filters).not.toHaveCSS("box-shadow", "none");
  await filters.press("Enter");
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

test("a draft from search keeps its words and leaves the crystal filter behind", async ({ page }) => {
  const crystal = "0193b000-0000-7000-8000-000000000001";
  await page.goto(`./search?q=нет+такого&crystal=${crystal}`);
  await expect(page.getByRole("main").getByText("Ничего не нашлось")).toBeVisible();
  const field = await openSearch(page);
  await expect(field).toHaveValue("нет такого");
  await page.getByRole("option", { name: /^Новая запись: «нет такого»/ }).click();
  await expect(page).toHaveURL(/\/new\?draft=[0-9a-f]+$/);
});

test("клавиша / открывает поиск", async ({ page, isMobile }) => {
  test.skip(isMobile, "клавиатура — на компьютере");
  await page.goto("./records");
  await expect(page.getByRole("link", { name: /Диапазон температуры Т-1/ })).toBeVisible();
  await page.keyboard.press("/");
  await expect(searchField(page)).toBeFocused();
});

test("unfiltered results and changes keep the space above their rows", async ({ page }) => {
  // At 50 hits the search no longer gives a count.
  await page.addInitScript(() => {
    const before = window.fetch;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const answer = await before(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.pathname !== "/api/v1/search" || !answer.ok) return answer;
      return Response.json({ ...(await answer.json()), candidate_count: 50 });
    };
  });
  await page.goto("./search?q=погрешность");
  await expect(page.locator(".sres .rowgrid")).toBeVisible();
  await expect(page.locator(".sres__sub:empty")).toBeVisible();
  await page.goto("./changes");
  await expect(page.locator(".change-count")).toBeVisible();
  await expect(page.locator(".change-chips:empty")).toHaveCSS("display", "flex");
});

test("an empty list and a read failure start at the same place below the title", async ({ page }) => {
  for (const route of ["drafts", "search?q=нет+такого", "search?q=ошибка"]) {
    await page.goto(`./${route}`);
    const words = page.locator("main .region-msg > p");
    await expect(words).toBeVisible();
    const title = await page.locator("main .sheet-head h1").boundingBox();
    const message = await words.boundingBox();
    if (!title || !message) throw new Error("Missing title or message");
    expect(message.x).toBeCloseTo(title.x, 0);
    expect(message.y - title.y - title.height).toBeCloseTo(12, 0);
  }
});

test("ошибка службы: что сломалось и «Повторить»", async ({ page }) => {
  await page.goto("./search?q=ошибка");
  await expect(page.getByRole("alert")).toContainText("Не получилось найти");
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
  await page.getByRole("option", { name: "Вид" }).click();
  await page.getByRole("option", { name: "Факт", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/kind=/);
  await expect(count).not.toHaveText(all ?? "");
  const filtered = await count.textContent();
  await page.reload();
  await expect(page.locator(".recfilters .uifilter__chip")).toHaveText(/Вид: Факт/);
  await expect(count).toHaveText(filtered ?? "");
  await page.getByRole("button", { name: "Убрать фильтр «Вид: Факт»" }).click();
  await expect(count).toHaveText(all ?? "");
});

test("отмена снятия фильтра автора возвращает выбор и в библиотеке", async ({ page, isMobile }) => {
  test.skip(isMobile, "колонка открыта на компьютере");
  await page.goto("./records");
  const all = page.getByRole("button", { name: "Чьи записи: Все" });
  const mine = page.getByRole("button", { name: "Чьи записи: Я" });
  const chip = page.getByRole("main").getByRole("button", { name: "Убрать фильтр «Я»" });
  await all.click();
  // the menu stays: several authors are chosen at once
  await page.getByRole("menuitemcheckbox", { name: "Я" }).click();
  await page.keyboard.press("Escape");
  await expect(mine).toBeVisible();
  await chip.click();
  await expect(all).toBeVisible();
  await expect(page).not.toHaveURL(/author=/);
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(page).toHaveURL(/author=mine/);
  await expect(chip).toBeVisible();
  await expect(mine).toBeVisible();
});

/** A deed of the bar of a choice: on a phone what does not fit into the bar stands under «Ещё». */
async function deed(bar: Locator, name: string) {
  await expect(bar).toBeVisible();
  const button = bar.getByRole("button", { name, exact: true });
  if (await button.isVisible()) return button.click();
  await bar.getByRole("button", { name: "Ещё" }).click();
  await bar.page().getByRole("menuitem", { name, exact: true }).click();
}

test("a dialog keeps its two buttons together on desktop and phone", async ({ page }) => {
  await page.goto("./records");
  await page.locator(".record-list .rowgrid__open").first().press("Shift+F10");
  await page.getByRole("menuitem", { name: "Тег", exact: true }).click();
  const foot = page.locator(".modal__foot");
  const cancel = foot.getByRole("button", { name: "Отмена" });
  await expect(cancel).toHaveCSS("border-top-width", "1px");
  for (const width of [1100, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(foot).toHaveCSS("column-gap", "8px");
    // the window takes its new width over a few frames
    await expect(async () => {
      const room = await foot.evaluate((el) => {
        const css = getComputedStyle(el);
        return el.clientWidth - Number.parseFloat(css.paddingLeft) - Number.parseFloat(css.paddingRight);
      });
      const expected = width > 704 ? 168 : (room - 8) / 2;
      for (const button of [cancel, foot.getByRole("button", { name: "Добавить" })])
        expect((await button.boundingBox())?.width).toBeCloseTo(expected, 0);
    }).toPass();
  }
});

test("все отобранные — в папку одним запросом, одна строка «Отменить»; те же — в подборку", async ({
  page,
}) => {
  await page.goto("./records?status=needs_review");
  await expect(page.locator(".recfilters .uifilter__chip")).toHaveCount(0);
  const count = page.locator(".page-head .count");
  await expect(count).toHaveText(/^[1-9]\d* /);
  const n = Number((await count.textContent())?.match(/\d+/)?.[0]);
  await page.getByRole("button", { name: "Выбрать записи" }).click();
  await page
    .getByRole("checkbox", { name: /^Выбрать «/ })
    .first()
    .check();
  const bar = page.getByRole("toolbar", { name: "Выбранные записи" });
  if (n > 1) await deed(bar, `Выбрать все ${n}`);
  const moves: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/records/move")) moves.push(r.postData() ?? "");
  });
  await deed(bar, "В папку");
  await page.getByRole("treegrid").getByRole("row", { name: "Архив", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Перенести", exact: true }).click();
  await expect(page.getByRole("button", { name: "Отменить" })).toHaveCount(1);
  await expect(bar).toBeHidden();
  await expect.poll(() => moves.length).toBe(1);
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(bar).toContainText(`Выбрано ${n}`);
  const selected = page.locator(".record-list [data-selected][data-row]");
  const refs = await selected.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-row")));
  expect(refs).toHaveLength(n);
  await deed(bar, "Скачать");
  const dialog = page.getByRole("dialog", { name: "Скачать" });
  const download = dialog.getByRole("button", { name: `Скачать ${n}` });
  await expect(download).toBeVisible();
  await expect(download).toHaveCSS("min-width", "168px");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(bar).toContainText(`Выбрано ${n}`);
  await expect(selected).toHaveCount(n);
  await deed(bar, "Скачать");
  const files = dialog.getByRole("switch", { name: "Вместе с документами" });
  await expect(files).not.toBeChecked();
  await files.click();
  const request = page.waitForRequest((r) => r.url().endsWith("/bundles/export"));
  await download.click();
  expect((await request).postDataJSON()).toMatchObject({
    format: "bundle",
    selection: { refs },
    with_files: true,
  });
  await expect(dialog.getByRole("heading", { name: "Подборка собрана" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(bar).toBeHidden();
  await expect(selected).toHaveCount(0);
  await expect(page.locator("#records-title")).toBeFocused();
});
