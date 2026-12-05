import { expect, test } from "@playwright/test";

test("the Memory Map opens folders from navigation and keeps the selected record in place", async ({
  page,
  isMobile,
}) => {
  await page.goto("./?view=map");
  const nav = page.getByRole("navigation", { name: "Папки" });
  const toggle = page.getByRole("button", { name: "Меню", exact: true });
  const map = page.getByRole("application");
  const canvas = map.locator("canvas").first();
  await expect(canvas).toBeVisible();
  await expect(nav).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(await canvas.boundingBox()).toMatchObject({ x: 0, width: page.viewportSize()?.width });

  const filters = page.getByRole("button", { name: "Фильтры", exact: true });
  await filters.click();
  const highlight = page.locator('.home__chip[data-family="work"]');
  await highlight.click();
  await highlight.press("Escape");
  await map.press("ArrowRight");
  const selected = page.locator(".home__card h3");
  await expect(selected).toBeVisible();
  const title = await selected.textContent();
  if (!title) throw new Error("Missing title for the selected map record");
  const url = page.url();
  expect(new URL(url).searchParams.get("f")).toBe("work");
  const bounds = await canvas.boundingBox();

  await toggle.press("Enter");
  await expect(nav).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByRole("link", { name: "Импорт" })).toBeInViewport({ ratio: 1 });
  await expect(nav.getByRole("button", { name: "Настройки" })).toBeInViewport({ ratio: 1 });
  if (!isMobile) expect(await canvas.boundingBox()).toEqual(bounds);
  const archive = nav.getByRole("link", { name: "Архив 2", exact: true });
  await nav.getByRole("button", { name: "Раскрыть «Архив»" }).click();
  await archive.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(nav).toBeHidden();
  expect(await canvas.boundingBox()).toEqual(bounds);
  await expect(page).toHaveURL(url);
  await expect(selected).toHaveText(title);

  await toggle.click();
  const station = nav.getByRole("link", { name: "Станция 2024 2" });
  await expect(station).toBeVisible();
  await toggle.click();
  await expect(station).toBeHidden();
  await toggle.click();
  await station.click();
  await expect(page).toHaveURL(
    (url) => url.pathname.endsWith("/records") && url.searchParams.get("folder") === "Архив/Станция 2024",
  );
  if (isMobile) {
    await expect(nav).toBeHidden();
    await expect(toggle).toBeFocused();
  } else {
    await expect(nav).toBeVisible();
    await expect(toggle).toBeHidden();
  }
});

for (const locale of ["en", "ru"] as const) {
  test(`folder names navigate and disclosures stay on the current route (${locale})`, async ({
    page,
    isMobile,
  }) => {
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), locale);
    await page.goto("./changes");
    const nav = page.getByRole("navigation", { name: locale === "en" ? "Folders" : "Папки" });
    const menu = page.getByRole("button", { name: locale === "en" ? "Menu" : "Меню", exact: true });
    if (isMobile) await menu.click();
    const archive = nav.getByRole("link", { name: "Архив 2", exact: true });
    const station = nav.getByRole("link", { name: "Станция 2024 2", exact: true });
    const expand = nav.getByRole("button", { name: locale === "en" ? "Expand Архив" : "Раскрыть «Архив»" });
    const collapse = nav.getByRole("button", {
      name: locale === "en" ? "Collapse Архив" : "Свернуть «Архив»",
    });
    await expect(archive.getByText("2", { exact: true })).toBeVisible();
    await expect(archive).toHaveAccessibleDescription(locale === "en" ? "2 records" : "2 записи");
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expand.press("Space");
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await expect(station).toBeVisible();
    await expect(page).toHaveURL(/\/changes$/);
    await collapse.click();
    await expect(station).toHaveCount(0);
    await archive.click();
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "Архив", level: 1 })).toBeVisible();
    await expect(page).toHaveURL(
      (url) => url.pathname.endsWith("/records") && url.searchParams.get("folder") === "Архив",
    );
    if (isMobile) await menu.click();
    await expect(archive).toHaveAttribute("aria-current", "page");
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expand.press("Enter");
    await page.keyboard.press("Tab");
    await expect(archive).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(station).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(
      (url) => url.pathname.endsWith("/records") && url.searchParams.get("folder") === "Архив/Станция 2024",
    );
    await expect(main.getByRole("link", { name: /Корпус МС-1 из алюминия/ })).toBeVisible();
  });
}

test("папки: запись из дерева, папка списком из меню", async ({ page, isMobile }) => {
  await page.goto("./records");
  await expect(page.getByRole("heading", { level: 1, name: "Все записи" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Диапазон температуры Т-1/ })).toBeVisible();
  const menu = page.getByRole("button", { name: "Меню" });
  if (isMobile) {
    // на телефоне папки за кнопкой меню, первый экран — список
    await expect(page.getByRole("navigation", { name: "Папки" })).toBeHidden();
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
  } else {
    await expect(menu).toBeHidden();
  }
  const nav = page.getByRole("navigation", { name: "Папки" });
  // папка раскрывается в панели; запись открывается из неё, а в центре — запись, не список
  await nav.getByRole("button", { name: "Раскрыть «Архив»" }).click();
  await nav.getByRole("button", { name: "Раскрыть «Станция 2024»" }).click();
  await nav.getByRole("link", { name: /Корпус МС-1 из алюминия/ }).click();
  await expect(page).toHaveURL(/\/(atom|entity)\//);
  // в центре — запись, а не список папки
  await expect(page.locator(".page-head")).toHaveCount(0);
  if (isMobile) {
    await expect(nav).toBeHidden();
    await menu.click();
  }
  // широкий список — правой кнопкой по папке, «Открыть списком»
  await nav.getByRole("link", { name: "Архив 2", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Открыть списком" }).click();
  await expect(page).toHaveURL(/folder=/);
  await expect(page.getByRole("heading", { level: 1, name: "Архив" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: /Корпус МС-1 из алюминия/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Ставим мачту/ })).toHaveCount(0);
});

test("длинное дерево прокручивается между шапкой и закреплёнными действиями", async ({
  page,
  isMobile,
}, testInfo) => {
  await page.addInitScript(() => {
    const folders = Array.from({ length: 60 }, (_, i) => `Папка ${i + 1}`);
    folders.push("Ресурсы", "Ресурсы/Астралит");
    sessionStorage.setItem("amemo.mock.db", JSON.stringify({ folders }));
    localStorage.setItem("amemo.folders.open", JSON.stringify(["Ресурсы/Астралит"]));
  });
  await page.goto("./records");
  if (isMobile) await page.getByRole("button", { name: "Меню" }).click();
  const nav = page.getByRole("navigation", { name: "Папки" });
  const tree = nav.locator(".ftree");
  const actions = nav.locator(".folders__actions");
  const statusBar = page.getByRole("contentinfo");
  const resources = nav.getByRole("button", { name: "Раскрыть «Ресурсы»" });
  await expect(resources).toHaveAttribute("aria-expanded", "false");
  for (const height of isMobile ? [800, 540, 360] : [800, 540]) {
    await page.setViewportSize({ width: isMobile ? 412 : 1280, height });
    const footer = await actions.boundingBox();
    if (!footer) throw new Error("нет нижней панели");
    await expect(statusBar).toBeInViewport({ ratio: 1 });
    const status = await statusBar.boundingBox();
    if (!status) throw new Error("нет строки состояния");
    const gap = status.y - (footer.y + footer.height);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(32);
    await expect(actions.getByRole("link")).toBeInViewport({ ratio: 1 });
    await expect(actions.getByRole("button")).toBeInViewport({ ratio: 1 });
    const scroll = await tree.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return { top: el.scrollTop, height: el.clientHeight, content: el.scrollHeight };
    });
    expect(scroll.height).toBeGreaterThanOrEqual(
      await resources.evaluate((el) => el.getBoundingClientRect().height),
    );
    expect(scroll.top).toBeGreaterThan(0);
    await expect(tree.locator(".frec, .ftoggle").last()).toBeInViewport({ ratio: 1 });
    await actions.getByRole("link", { name: "Импорт" }).click({ trial: true });
    await actions.getByRole("button", { name: "Настройки" }).click({ trial: true });
    expect(await actions.boundingBox()).toEqual(footer);
    expect(await nav.evaluate((el) => el.scrollTop)).toBe(0);
    await testInfo.attach(`sidebar-${height}`, {
      body: JSON.stringify({ viewport: page.viewportSize(), footer, scroll }),
      contentType: "application/json",
    });
  }
  await expect(nav.getByRole("button", { name: "Свернуть «Астралит»" })).toHaveCount(0);
  await resources.click();
  await expect(nav.getByRole("button", { name: "Свернуть «Астралит»" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
});

test("в низком узком окне действия закреплены при прокрутке папок и разделов", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 240 });
  await page.addInitScript(() => {
    const folders = Array.from({ length: 60 }, (_, i) => `Папка ${i + 1}`);
    sessionStorage.setItem("amemo.mock.db", JSON.stringify({ folders, records: [] }));
  });
  await page.goto("./records");
  await page.getByRole("button", { name: "Меню" }).click();
  const nav = page.getByRole("navigation", { name: "Папки" });
  const actions = nav.locator(".folders__actions");
  const settings = actions.getByRole("button", { name: "Настройки" });
  const importLink = actions.getByRole("link", { name: "Импорт" });
  await expect(nav.getByRole("button", { name: "Настройки", exact: true })).toHaveCount(1);
  const content = nav.locator(".folders__content");
  const initial = await actions.boundingBox();
  const snapshot = async (position: string) => {
    await expect(settings).toBeInViewport({ ratio: 1 });
    await expect(importLink).toBeInViewport({ ratio: 1 });
    const footer = await actions.boundingBox();
    const scroll = await content.evaluate((el) => ({
      top: el.scrollTop,
      height: el.clientHeight,
      max: el.scrollHeight - el.clientHeight,
    }));
    expect(footer).toEqual(initial);
    await testInfo.attach(`compact-${position}`, {
      body: JSON.stringify({
        viewport: page.viewportSize(),
        footer,
        scroll,
        settings: await settings.boundingBox(),
        importLink: await importLink.boundingBox(),
      }),
      contentType: "application/json",
    });
    return scroll;
  };
  expect((await snapshot("initial")).top).toBe(0);
  const first = nav.getByRole("button", { name: "Раскрыть «Папка 1»", exact: true });
  const last = nav.getByRole("button", { name: "Раскрыть «Папка 60»", exact: true });
  await expect(first).toBeInViewport({ ratio: 1 });
  const firstY = await first.evaluate((el) => el.getBoundingClientRect().top);
  const lastY = await last.evaluate((el) => el.getBoundingClientRect().top);
  await first.hover();
  const middle = nav.getByRole("button", { name: "Раскрыть «Папка 30»", exact: true });
  const middleY = await middle.evaluate((el) => el.getBoundingClientRect().top);
  await page.mouse.wheel(0, middleY - firstY);
  await expect(middle).toBeInViewport({ ratio: 1 });
  const midway = await snapshot("middle");
  expect(midway.top).toBeGreaterThan(0);
  expect(midway.top).toBeLessThan(midway.max);
  await page.mouse.wheel(0, lastY - middleY);
  await expect(last).toBeInViewport({ ratio: 1 });
  await last.click();
  const expanded = nav.getByRole("button", { name: "Свернуть «Папка 60»" });
  await expect(expanded).toHaveAttribute("aria-expanded", "true");

  await expanded.hover();
  await page.mouse.wheel(0, 480);
  await expect(nav.getByRole("link", { name: "Подборки" })).toBeInViewport({ ratio: 1 });
  const end = await snapshot("end");
  expect(Math.abs(end.top - end.max)).toBeLessThanOrEqual(1);
  await settings.click();
  const dialog = page.getByRole("dialog", { name: "Настройки" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await importLink.click();
  await expect(page).toHaveURL(/\/bundles\?tab=import/);
});

test("на телефоне меню ведёт в разделы и страница не шире экрана", async ({ page, isMobile }) => {
  test.skip(!isMobile, "только телефон");
  await page.goto("./atom/atm:0193b7c2-5e1a-7d40-9f2e-00000000000b");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide).toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: "Меню" }).click();
  await page
    .getByRole("navigation", { name: "Папки" })
    .getByRole("link", { name: /^Проверка/ })
    .click();
  await expect(page).toHaveURL(/\/review/);
});

test("страница не прокручивается, прокручивается панель", async ({ page, isMobile }) => {
  test.skip(isMobile, "на телефоне страница прокручивается целиком");
  await page.goto("./records");
  await expect(page.getByRole("link", { name: /Диапазон температуры Т-1/ })).toBeVisible();
  const page_scroll = await page.evaluate(
    () => document.documentElement.scrollHeight <= document.documentElement.clientHeight,
  );
  expect(page_scroll).toBe(true);
  const main_scroll = await page.locator("main").evaluate((m) => m.scrollHeight > m.clientHeight);
  expect(main_scroll).toBe(true);
});

test("язык меняется в настройках и переживает перезагрузку", async ({ page }) => {
  await page.goto("./settings");
  await page.getByRole("combobox", { name: "Язык" }).selectOption("en");
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
});

test("окно настроек: Ctrl+, разделы и поиск; карту можно отключить отдельно от записи мысли", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "клавиши — на компьютере");
  await page.goto("./");
  const mapEntry = page.getByRole("link", { name: "Карта памяти", exact: true });
  await mapEntry.click();
  await expect(page.getByRole("application")).toBeVisible();
  // клавиши оболочки — после первой отрисовки
  await expect(page.getByRole("button", { name: "Меню", exact: true })).toBeVisible();
  await page.keyboard.press("Control+Comma");
  const win = page.getByRole("dialog", { name: "Настройки" });
  await expect(win.getByRole("button", { name: "Общие" })).toHaveAttribute("aria-current", "page");
  await win.getByRole("searchbox", { name: "Поиск по настройкам" }).fill("папк");
  // поле пути с подсказками папок (datalist) — для доступности это combobox
  await expect(win.getByRole("combobox", { name: "Куда класть новые записи" })).toBeVisible();
  await win.getByRole("searchbox", { name: "Поиск по настройкам" }).fill("");
  await win.getByRole("button", { name: "Плагины ядра" }).click();
  await win.getByRole("switch", { name: "Карта памяти", exact: true }).uncheck();
  await win.getByRole("button", { name: "Закрыть" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Все записи" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Папки" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Все записи" })).toBeVisible();
  await page.getByRole("link", { name: "amemo, на главную" }).click();
  await expect(page.getByPlaceholder("Какую мысль хотите сохранить?")).toBeVisible();
  await expect(mapEntry).toHaveCount(0);
});
