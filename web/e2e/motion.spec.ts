import { expect, type Page, test } from "@playwright/test";
import { openSearch } from "./find";
import { column, openColumn } from "./frame";

// The one scenario that looks at the motion of the page: the others work on a page that stands still.
test.skip(({ isMobile }) => isMobile, "the button that opens the settings is in the side bar");

const nav = (page: Page) => page.getByRole("navigation", { name: "Разделы" });
const opener = (page: Page) => nav(page).getByRole("button", { name: /, Профиль$/ });

/** The page moves as it does for a person; the returned call makes everything on it faster or slower. */
async function open(page: Page) {
  await page.addInitScript(() => localStorage.removeItem("amemo.motion"));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Animation.enable");
  await page.goto("./");
  await expect(opener(page)).toBeVisible();
  return (playbackRate: number) => cdp.send("Animation.setPlaybackRate", { playbackRate });
}

/** What is moving now: on the dimmed page and on the window over it. */
const moves = (page: Page) =>
  page.locator(".modal-overlay:has(.setwin)").evaluate((back) => {
    const names = (el: Element) => el.getAnimations().map((a) => (a as CSSTransition).transitionProperty);
    return [back, ...back.children].map(names);
  });

const LOOK = ["opacity", "scale", "transform", "translate"];

/** What changes now on the parts of the page that fit, by a style and by a script alike. */
const plays = (page: Page, css: string) =>
  page.evaluate(
    ({ css, look }) => {
      const names = new Set<string>();
      for (const { effect } of document.getAnimations()) {
        if (!(effect instanceof KeyframeEffect) || !effect.target?.matches(css)) continue;
        for (const frame of effect.getKeyframes())
          for (const name of look) if (name in frame) names.add(name);
      }
      return [...names].sort();
    },
    { css, look: LOOK },
  );

/** Whether these stand as on a page that never moved: whole, of their size and in their place. */
const stand = (page: Page, css: string) =>
  page.locator(css).evaluateAll((all) => {
    const still = all.filter((el) => {
      const { opacity, scale, transform, translate } = getComputedStyle(el);
      return opacity === "1" && ["none", "1"].includes(scale) && transform === "none" && translate === "none";
    });
    return all.length > 0 && still.length === all.length;
  });

/** The pictures of the two themes lie over the page. */
const fades = (page: Page) =>
  page.evaluate(() => {
    const drawn = (effect: unknown) => (effect instanceof KeyframeEffect ? effect.pseudoElement : null);
    return document.getAnimations().some((a) => drawn(a.effect)?.startsWith("::view-"));
  });

/** «Эффекты» are off from the next page on: nothing goes anywhere, things only fade. */
const calmDown = (page: Page) => page.evaluate(() => localStorage.setItem("amemo.effects", "off"));

test("a window that leaves gives the focus back at once and lets the page work", async ({ page }) => {
  const speed = await open(page);
  await opener(page).click();
  const win = page.locator(".setwin");
  await expect(page.getByRole("dialog", { name: "Настройки" })).toBeVisible();
  // it stands before the page slows down: a press waits for a button that still moves
  await expect.poll(() => moves(page)).toEqual([[], []]);
  // 120 ms become 12 s
  await speed(0.01);
  await win.getByRole("button", { name: "Закрыть" }).click();
  await expect(win).toHaveAttribute("data-exiting", "true");
  await expect(opener(page)).toBeFocused();
  await nav(page).getByRole("link", { name: "Карта памяти", exact: true }).click();
  await expect(page).toHaveURL(/view=map/);
  await expect(win).toHaveCount(1);
  await speed(1);
  await expect(win).toHaveCount(0);
});

test("a window grows out of the press; with the effects off it only fades in", async ({ page }) => {
  const speed = await open(page);
  await speed(0.01);
  await opener(page).click();
  const win = page.locator(".setwin");
  await expect(win).toBeVisible();
  expect(await moves(page)).toEqual([["opacity"], ["scale"]]);
  // the button is to the left of the window
  const from = await win.evaluate((el) => el.style.getPropertyValue("--from-x"));
  expect(Number.parseFloat(from)).toBeLessThan(0);
  await page.evaluate(() => localStorage.setItem("amemo.effects", "off"));
  await page.reload();
  await speed(0.01);
  await opener(page).click();
  await expect(win).toBeVisible();
  expect(await moves(page)).toEqual([["opacity"], []]);
});

test("a settings page slides, the folder window leaves and the rows trade places", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("amemo.effects", "calm");
    const kept = {
      root: "/work/kept",
      crystal: "0193b000-0000-7000-8000-000000000001",
      crystal_name: "Основной",
      state: "trusted",
      requested_at: "2026-12-14T10:00:00Z",
      decided_at: "2026-12-14T10:05:00Z",
    };
    sessionStorage.setItem("amemo.mock.db", JSON.stringify({ session: { local: true }, projects: [kept] }));
  });
  const speed = await open(page);
  await opener(page).click();
  const win = page.locator(".setwin");
  await win.getByRole("button", { name: "Кристаллы", exact: true }).click();
  await win.getByRole("button", { name: "Основной", exact: true }).click();
  const folders = win.getByRole("button", { name: /^Папки/ });
  await expect(folders).toBeVisible();
  await expect.poll(() => plays(page, ".setview__page, .setwin")).toEqual([]);
  await speed(0.01);
  await folders.click();
  await expect.poll(() => plays(page, ".setview__page")).toEqual(["opacity", "translate"]);
  expect(await plays(page, ".setview__nav")).toEqual([]);
  await speed(1);
  await expect.poll(() => stand(page, ".setview__page")).toBe(true);

  const items = win.getByRole("list", { name: "Проекты" }).getByRole("listitem");
  const kept = items.filter({ hasText: "kept" });
  const top = () => kept.evaluate((el) => Math.round(el.getBoundingClientRect().top));
  const rows = ".crystals-set__projects li";
  const first = await top();
  const add = win.getByRole("button", { name: "Добавить", exact: true });
  await add.click();
  const dialog = page.getByRole("dialog", { name: "Папка для агентов" });
  await dialog.getByRole("textbox", { name: "Папка" }).fill("/work/added");
  await expect.poll(() => plays(page, ".modal")).toEqual([]);
  await speed(0.01);
  await dialog.getByRole("button", { name: "Привязать" }).click();
  const leaving = page.locator(".modal-overlay[data-exiting]");
  await expect(leaving).toHaveAttribute("inert", "");
  await expect(leaving).toHaveCSS("pointer-events", "none");
  await expect(add).toBeFocused();
  await expect(items).toHaveCount(2);
  await expect.poll(() => plays(page, rows)).toEqual(["opacity", "translate"]);
  const adding = await top();
  await speed(1);
  await expect(leaving).toHaveCount(0);
  await expect.poll(() => plays(page, rows)).toEqual([]);
  const last = await top();
  expect(last).toBeGreaterThan(adding);

  await speed(0.01);
  const added = items.filter({ hasText: "added" });
  await added.getByRole("button", { name: "Отвязать" }).click();
  await expect.poll(() => plays(page, rows)).toEqual(["translate"]);
  expect(await top()).toBeGreaterThan(first);
  await speed(1);
  await expect.poll(top).toBe(first);

  // With motion off even the slow clock holds nothing on the screen.
  await page.evaluate(() => {
    document.documentElement.dataset.move = "still";
  });
  await speed(0.01);
  await add.click();
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await expect(win).toBeVisible();
  await expect(page.locator(".modal:not(.setwin)")).toHaveCount(0);
});

test("a fold opens and closes by its height with what is in it", async ({ page }) => {
  const speed = await open(page);
  await page.goto("./base");
  const fold = page.locator(".vault-details");
  const button = fold.getByRole("button", { name: "Служебные сведения", exact: true });
  const body = fold.locator(".vault-details__body");
  const height = () => fold.locator(".uifold__panel").evaluate((el) => el.getBoundingClientRect().height);
  await expect(button).toBeVisible();
  expect(await height()).toBe(0);
  await speed(0.01);
  await button.click();
  await expect(body).toHaveCount(1);
  expect(await height()).toBeLessThan(20);
  await speed(1);
  await expect.poll(height).toBeGreaterThan(100);
  await speed(0.01);
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(body).toHaveCount(1);
  await speed(1);
  await expect(body).toHaveCount(0);
  await expect.poll(height).toBe(0);
});

test("rows slide, a number and a line with «Отменить» come, and a press does not wait", async ({ page }) => {
  const speed = await open(page);
  // all the rows are on the screen
  await page.setViewportSize({ width: 1280, height: 1600 });
  const row = page.locator(".record-list .rowgrid__open").first();
  const tops = () =>
    page
      .locator(".record-list .rowgrid__row")
      .evaluateAll((rows) => rows.map((el) => Math.round(el.getBoundingClientRect().top)));
  const drop = async () => {
    await speed(1);
    await page.goto("./records?kind=fact");
    await expect(row).toBeVisible();
    await expect.poll(() => plays(page, ".record-list, .record-list *")).toEqual([]);
    await speed(0.01);
    await page.getByRole("button", { name: /^Убрать фильтр/ }).click();
  };
  await drop();
  await expect.poll(() => plays(page, ".rowgrid__row")).toEqual(["opacity", "translate"]);
  await expect.poll(() => plays(page, ".record-list .swap__was")).toEqual(["opacity"]);
  expect(await plays(page, ".undo")).toEqual(["opacity", "translate"]);
  await speed(1);
  await expect.poll(() => plays(page, ".rowgrid__row")).toEqual([]);
  const last = await tops();
  // the old number is gone, and the line has come to its place
  await expect(page.locator(".record-list .swap__was")).toHaveCount(0);
  await expect.poll(() => stand(page, ".record-list .swap > span, .rowgrid__row, .undo")).toBe(true);
  await drop();
  await expect.poll(() => plays(page, ".rowgrid__row")).not.toEqual([]);
  await row.click({ force: true });
  await expect(page).toHaveURL(/\/atom\//);

  await calmDown(page);
  await drop();
  await expect.poll(() => plays(page, ".rowgrid__row")).toEqual(["opacity"]);
  expect(await plays(page, ".undo")).toEqual(["opacity"]);
  await expect.poll(tops).toEqual(last);
});

test("a tick opens in its box, and the mark of the chosen name slides to lie under it", async ({ page }) => {
  const speed = await open(page);
  const box = page.locator(".rowgrid__chk").first();
  const names = page.locator(".fwin__tabs");
  const name = (words: string) => names.getByRole("tab", { name: words, exact: true });
  /** How far the mark lies from the chosen name. */
  const apart = () =>
    names.evaluate((el) => {
      const at = (css: string) => el.querySelector(css)?.getBoundingClientRect() ?? new DOMRect();
      const [mark, chosen] = [at(".chosen-mark"), at('[aria-selected="true"]')];
      return Math.max(Math.abs(mark.left - chosen.left), Math.abs(mark.width - chosen.width));
    });
  const look = async () => {
    await speed(1);
    await page.goto("./records");
    await expect(box).toBeAttached();
    await speed(0.01);
    await box.click();
    const tick = await plays(page, ".uicheck__box > svg");
    // the second press comes while the tick still opens
    await box.click();
    await expect(box).not.toBeChecked();
    await speed(1);
    await box.click();
    await expect.poll(() => stand(page, ".rowgrid__chk:checked + .uicheck__box > svg")).toBe(true);
    await box.click();
    await openSearch(page);
    await expect.poll(() => plays(page, ".modal-overlay, .modal-overlay *")).toEqual([]);
    await speed(0.01);
    await name("Записи").click();
    return { tick, mark: await plays(page, ".chosen-mark"), apart: await apart() };
  };
  const moved = await look();
  expect(moved).toMatchObject({ tick: ["opacity", "scale"], mark: ["transform"] });
  expect(moved.apart).toBeGreaterThan(10);
  await name("Всё").click();
  await expect(name("Всё")).toHaveAttribute("aria-selected", "true");
  await speed(1);
  await expect.poll(apart).toBeLessThanOrEqual(1);

  await calmDown(page);
  const calm = await look();
  expect(calm).toMatchObject({ tick: ["opacity"], mark: [] });
  expect(calm.apart).toBeLessThanOrEqual(1);
  // what only shows does so here too
  await page.locator(".fwin__filter").click();
  await expect.poll(() => plays(page, ".fwin__rows")).toEqual(["opacity"]);
});

test("a page rises; another theme fades over all of it, and a press finds its button", async ({ page }) => {
  const speed = await open(page);
  const toRecords = nav(page).getByRole("link", { name: /^Все записи/ });
  await speed(0.01);
  await toRecords.click();
  await expect.poll(() => plays(page, "#main > *")).toEqual(["opacity", "translate"]);
  await speed(1);
  await expect.poll(() => plays(page, "#main > *")).toEqual([]);
  expect(await stand(page, "#main > *")).toBe(true);

  await page.getByRole("banner").getByRole("button", { name: "Меню", exact: true }).click();
  const dark = page.getByRole("menuitemcheckbox", { name: "Тёмная тема" });
  await expect(dark).toBeVisible();
  await expect.poll(() => plays(page, ".fmenu")).toEqual([]);
  await speed(0.01);
  await dark.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => fades(page)).toBe(true);
  await page.locator("#sidebar a", { hasText: "Карта памяти" }).click({ force: true });
  await expect(page).toHaveURL(/view=map/);
  expect(await fades(page)).toBe(false);
  await speed(1);
  // the menu that asked for the theme was still closing
  await expect(page.locator(".fmenu")).toHaveCount(0);

  await calmDown(page);
  await page.goto("./");
  await expect(toRecords).toBeVisible();
  await speed(0.01);
  await toRecords.click();
  await expect.poll(() => plays(page, "#main > *")).toEqual(["opacity"]);
});

test("the theme switch pressed again in the fade gives the first theme back", async ({ page }) => {
  const speed = await open(page);
  // the switch stands in the column of a narrow window
  await page.setViewportSize({ width: 600, height: 900 });
  await expect(column(page)).toBeHidden();
  const side = await openColumn(page);
  const dark = side.locator(".sidebar__theme");
  await dark.scrollIntoViewIfNeeded();
  await expect.poll(() => plays(page, "#sidebar")).toEqual([]);
  await speed(0.01);
  await dark.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => fades(page)).toBe(true);
  await dark.click({ force: true });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(side).toBeVisible();
  await speed(1);
  await expect.poll(() => fades(page)).toBe(false);
});
