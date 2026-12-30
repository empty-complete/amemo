import { expect, test } from "@playwright/test";
import { columnButton, openColumn } from "./frame";
import { chooseValue, selectButton } from "./select";
import { openPlace } from "./settings";

test("после подписи Pass Card кнопки одной ширины, значок сохраняет размер", async ({ page }) => {
  await page.goto("./?show=first");
  const step = page.getByRole("dialog");
  await step.getByRole("button", { name: "Готово", exact: true }).click();
  await expect(step.getByRole("heading", { name: "Подписана" })).toBeVisible();
  for (const name of ["Дальше", "Сохранить ключ"])
    await expect(step.getByRole("button", { name, exact: true })).toHaveCSS("width", "168px");
  await expect(step.getByRole("button", { name: "Почему сохранить" })).toHaveCSS("width", "28px");
});

test("the map keeps the column, opens a folder inline and the list in place", async ({ page, isMobile }) => {
  await page.goto("./?view=map");
  const nav = page.getByRole("navigation", { name: "Разделы" });
  const toggle = columnButton(page);
  const map = page.getByRole("application");
  const canvas = map.locator("canvas").first();
  await expect(canvas).toBeVisible();
  if (isMobile) {
    await expect(nav).toBeHidden();
    await toggle.press("Enter");
    await expect(nav).toBeFocused();
  } else {
    await expect(nav).toBeVisible();
    const column = await nav.boundingBox();
    expect((await canvas.boundingBox())?.x).toBeGreaterThanOrEqual((column?.x ?? 0) + (column?.width ?? 0));
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByRole("link", { name: "Карта памяти", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(nav.getByRole("button", { name: /Профиль$/ })).toBeInViewport({ ratio: 1 });
  await nav.getByRole("button", { name: "Раскрыть «Архив»" }).click();
  const station = nav.getByRole("link", { name: "Станция 2024 1" });
  await expect(station).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  if (isMobile) {
    await station.press("Escape");
    await expect(toggle).toBeFocused();
    await expect(nav).toBeHidden();
    await toggle.click();
  }
  await station.click();
  await expect(page).toHaveURL(
    (url) => url.pathname.endsWith("/records") && url.searchParams.get("folder") === "Архив/Станция 2024",
  );
  if (isMobile) {
    await expect(nav).toBeHidden();
    await expect(toggle).toBeFocused();
  } else {
    await expect(nav).toBeVisible();
    await expect(station).toHaveAttribute("aria-current", "page");
  }
});

for (const locale of ["en", "ru"] as const) {
  test(`folder names navigate and disclosures stay on the current route (${locale})`, async ({
    page,
    isMobile,
  }) => {
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), locale);
    await page.goto("./changes");
    const nav = page.getByRole("navigation", { name: locale === "en" ? "Sections" : "Разделы" });
    await openColumn(page);
    // the number of its records stands at the end of the row
    const archive = nav.getByRole("link", { name: "Архив 1", exact: true });
    const station = nav.getByRole("link", { name: "Станция 2024 1", exact: true });
    const expand = nav.getByRole("button", { name: locale === "en" ? "Expand Архив" : "Раскрыть «Архив»" });
    const collapse = nav.getByRole("button", {
      name: locale === "en" ? "Collapse Архив" : "Свернуть «Архив»",
    });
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
    if (isMobile) await expect(nav).toBeHidden();
    await openColumn(page);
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

test("папки: запись из дерева, папка списком по нажатию", async ({ page, isMobile }) => {
  await page.goto("./records");
  await expect(page.getByRole("heading", { level: 1, name: "Все записи" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Диапазон температуры Т-1/ })).toBeVisible();
  // на телефоне папки за кнопкой колонки, первый экран — список
  const nav = page.getByRole("navigation", { name: "Разделы" });
  if (isMobile) await expect(nav).toBeHidden();
  await openColumn(page);
  // папка раскрывается в панели; запись открывается из неё, а в центре — запись, не список
  await nav.getByRole("button", { name: "Раскрыть «Архив»" }).click();
  await nav.getByRole("button", { name: "Раскрыть «Станция 2024»" }).click();
  await nav.getByRole("link", { name: /Корпус МС-1 из алюминия/ }).click();
  await expect(page).toHaveURL(/\/atom\//);
  // в центре — запись, а не список папки
  await expect(page.locator(".page-head")).toHaveCount(0);
  if (isMobile) await expect(nav).toBeHidden();
  await openColumn(page);
  // список открывает нажатие на имя папки; правая кнопка — её меню
  const archive = nav.getByRole("link", { name: "Архив 1", exact: true });
  await archive.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Новая папка" })).toBeVisible();
  await page.keyboard.press("Escape");
  await archive.click();
  await expect(page).toHaveURL(/folder=/);
  await expect(page.getByRole("heading", { level: 1, name: "Архив" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: /Корпус МС-1 из алюминия/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Ставим мачту/ })).toHaveCount(0);
});

test("длинное дерево прокручивается между шапкой и закреплённым профилем", async ({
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
  const nav = await openColumn(page);
  const tree = nav.locator(".ftree");
  const content = nav.locator(".sidebar__content");
  const actions = nav.locator(".sidebar__foot");
  const statusBar = page.getByRole("contentinfo");
  const resources = nav.getByRole("button", { name: "Раскрыть «Ресурсы»" });
  await expect(resources).toHaveAttribute("aria-expanded", "false");
  for (const height of isMobile ? [800, 540, 360] : [800, 540]) {
    await page.setViewportSize({ width: isMobile ? 412 : 1280, height });
    const footer = await actions.boundingBox();
    if (!footer) throw new Error("нет нижней панели");
    if (!isMobile) await expect(statusBar).toBeInViewport({ ratio: 1 });
    const status = (await statusBar.isVisible()) ? await statusBar.boundingBox() : null;
    const gap = (status?.y ?? height) - (footer.y + footer.height);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(32);
    await expect(actions.getByRole("button", { name: /Профиль$/ })).toBeInViewport({ ratio: 1 });
    // the previous height may have moved a column that does not fit a low window: start from its top
    await content.evaluate((el) => {
      el.scrollTop = 0;
    });
    // a phone and a low window scroll everything between «Найти» and the name, a wide high one the tree alone
    const whole = isMobile || height < 640;
    const scroll = await (whole ? content : tree).evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return {
        top: el.scrollTop,
        height: el.clientHeight,
        content: el.scrollHeight,
        aside: el.scrollWidth - el.clientWidth,
      };
    });
    // where the tree scrolls alone, the places above it stay put; the column never scrolls sideways
    if (!whole) expect(await content.evaluate((el) => el.scrollTop)).toBe(0);
    expect(scroll.aside).toBe(0);
    expect(scroll.height).toBeGreaterThanOrEqual(
      await resources.evaluate((el) => el.getBoundingClientRect().height),
    );
    expect(scroll.top).toBeGreaterThan(0);
    const lastRow = tree.locator(".frec, .ftoggle").last();
    await lastRow.scrollIntoViewIfNeeded();
    await expect(lastRow).toBeInViewport({ ratio: 1 });
    await actions.getByRole("button", { name: /Профиль$/ }).click({ trial: true });
    expect(await actions.boundingBox()).toEqual(footer);
    expect(await nav.evaluate((el) => el.scrollTop)).toBe(0);
    await testInfo.attach(`sidebar-${height}`, {
      body: JSON.stringify({ viewport: page.viewportSize(), footer, scroll }),
      contentType: "application/json",
    });
  }
  await expect(nav.getByRole("link", { name: "Астралит", exact: true })).toHaveCount(0);
  await resources.click();
  // «Астралит» holds nothing: it is shown inside «Ресурсы» and cannot be expanded
  await expect(nav.getByRole("link", { name: "Астралит", exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: /«Астралит»$/ })).toHaveCount(0);
});

test("в низком узком окне профиль закреплён при прокрутке папок и разделов", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 240 });
  await page.addInitScript(() => {
    const folders = Array.from({ length: 60 }, (_, i) => `Папка ${i + 1}`);
    sessionStorage.setItem("amemo.mock.db", JSON.stringify({ folders, records: [] }));
  });
  await page.goto("./records");
  const nav = await openColumn(page);
  const actions = nav.locator(".sidebar__foot");
  const settings = actions.getByRole("button", { name: /Профиль$/ });
  const news = nav.getByRole("link", { name: /^Новое/ });
  // a window this low scrolls the whole column under the name, the search too
  const initial = await actions.boundingBox();
  const snapshot = async (position: string) => {
    await expect(settings).toBeInViewport({ ratio: 1 });
    const footer = await actions.boundingBox();
    const scroll = await nav.evaluate((el) => ({
      top: el.scrollTop,
      height: el.clientHeight,
      max: el.scrollHeight - el.clientHeight,
    }));
    expect(footer).toEqual(initial);
    await testInfo.attach(`compact-${position}`, {
      body: JSON.stringify({ viewport: page.viewportSize(), footer, scroll }),
      contentType: "application/json",
    });
    return scroll;
  };
  expect((await snapshot("initial")).top).toBe(0);
  // the folders hold nothing: each is a row without an expand control
  const last = nav.getByRole("link", { name: "Папка 60", exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  const end = await snapshot("end");
  expect(end.top).toBeGreaterThan(0);
  await expect(nav.getByRole("button", { name: "Раскрыть «Папка 60»", exact: true })).toHaveCount(0);
  // A short window may not fit every section at once: each one is still reached by scrolling the column.
  await news.scrollIntoViewIfNeeded();
  // fractional row heights may leave a sub-pixel sliver under the scroll edge
  await expect(news).toBeInViewport({ ratio: 0.95 });
  await expect(settings).toBeInViewport({ ratio: 1 });
  await settings.click();
  const dialog = page.getByRole("dialog", { name: "Настройки" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await openColumn(page);
  await news.click();
  await expect(page).toHaveURL(/\/news/);
  await expect(page.locator("#news-head")).toHaveText("Новое");
});

test("на телефоне колонка ведёт в разделы и страница не шире экрана", async ({ page, isMobile }) => {
  test.skip(!isMobile, "только телефон");
  await page.goto("./atom/atm:0193b7c2-5e1a-7d40-9f2e-00000000000b");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide).toBeLessThanOrEqual(0);
  const nav = await openColumn(page);
  await nav.getByRole("link", { name: /^Все записи/ }).click();
  await expect(page).toHaveURL(/\/records$/);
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
  await chooseValue(page, selectButton(await openPlace(page, "general"), "Язык"), "en");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await page.goto("./settings");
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
  await expect(page.getByRole("navigation", { name: "Разделы" })).toBeVisible();
  await page.keyboard.press("Control+Comma");
  const win = page.getByRole("dialog", { name: "Настройки" });
  await expect(win.getByRole("button", { name: "Профиль", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await win.getByRole("searchbox", { name: "Найти настройку" }).fill("папка для");
  await win.getByRole("button", { name: "Папка для новых записей" }).click();
  // поле пути с подсказками папок (datalist) — для доступности это combobox
  await expect(win.getByRole("combobox", { name: "Папка для новых записей" })).toBeVisible();
  await win.getByRole("button", { name: "Общие", exact: true }).click();
  await win.getByRole("switch", { name: "Карта на главной", exact: true }).uncheck();
  await win.getByRole("button", { name: "Закрыть" }).click();
  await expect(page.locator(".record-list > .recfilters:first-child")).toHaveCSS("padding-top", "8px");
  await expect(page.getByRole("heading", { level: 1, name: "Все записи" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Разделы" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Все записи" })).toBeVisible();
  await page.getByRole("link", { name: "amemo, на главную" }).click();
  await expect(page.getByPlaceholder("Одна мысль — своими словами")).toBeVisible();
  await expect(mapEntry).toHaveCount(0);
});

test("a low window of the smallest size still leads to the last folder", async ({ page, isMobile }) => {
  test.skip(isMobile, "the smallest window of the program");
  await page.setViewportSize({ width: 720, height: 480 });
  await page.addInitScript(() => {
    const folders = Array.from({ length: 30 }, (_, i) => `Папка ${i + 1}`);
    sessionStorage.setItem("amemo.mock.db", JSON.stringify({ folders }));
  });
  await page.goto("./records");
  const nav = await openColumn(page);
  const box = await nav.boundingBox();
  if (!box) throw new Error("the column has no box");
  // the wheel over the names moves them all, the search above and the profile below stay
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const last = nav.getByRole("link", { name: "Папка 30", exact: true });
  await expect(async () => {
    await page.mouse.wheel(0, 400);
    await expect(last).toBeInViewport({ ratio: 1, timeout: 200 });
  }).toPass();
  await expect(nav.getByRole("button", { name: "Найти", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(nav.getByRole("button", { name: /Профиль$/ })).toBeInViewport({ ratio: 1 });
  await last.click();
  await expect(page).toHaveURL((url) => url.searchParams.get("folder") === "Папка 30");
  // the column over the page goes when the page opens
  await expect(nav).toBeHidden();
});

test("the list of changes, with the undo of an agent's batch, is two keys away", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "desktop keyboard");
  await page.goto("./?view=map");
  await columnButton(page).waitFor();
  await page.keyboard.press("g");
  await page.keyboard.press("c");
  await expect(page).toHaveURL(/\/changes$/);
  await expect(page.getByRole("heading", { name: "Изменения", level: 1 })).toBeVisible();
});
