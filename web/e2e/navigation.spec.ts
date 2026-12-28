import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { columnButton, openColumn } from "./frame";

const column = (page: Page) => page.getByRole("navigation", { name: "Разделы" });
const screens = [
  ["./", /^Запись$/],
  ["./?view=map", /^Карта памяти$/],
  // the number of the records stands at the end of its row
  ["./records", /^Все записи/],
] as const;
/** The strip of icons. */
const RAIL = 64;

async function axe(page: Page) {
  const r = await new AxeBuilder({ page }).analyze();
  const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(
    bad.map(
      (v) =>
        `${v.id}: ${v.nodes
          .map((n) => n.target.join(" "))
          .slice(0, 3)
          .join(", ")}`,
    ),
  ).toEqual([]);
}

test("one column on the capture home, the map and the records list", async ({ page, isMobile }) => {
  test.skip(isMobile, "a phone keeps the column behind its button");
  let width: number | undefined;
  for (const [path, current] of screens) {
    await page.goto(path);
    const nav = column(page);
    await expect(nav).toBeVisible();
    await expect(page.locator("#folders, .capture-nav")).toHaveCount(0);
    await expect(nav.getByRole("link", { name: current })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("button", { name: "Найти", exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Запись", exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Карта памяти", exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Каталист", exact: true })).toBeVisible();
    await expect(nav.getByRole("region", { name: "Библиотека" })).toBeVisible();
    await expect(nav.getByRole("button", { name: /Профиль$/ })).toBeInViewport({ ratio: 1 });
    // what the agent changed and what it asks about have their pages, but no place in the column
    await expect(nav.locator('a[href$="/changes"], a[href$="/review"]')).toHaveCount(0);
    await expect(page.getByRole("banner").getByRole("button", { name: "Каталист" })).toHaveCount(0);
    await expect(page.locator(".sbar__catalyst")).toHaveAttribute("aria-haspopup", "dialog");
    const box = await nav.boundingBox();
    expect(box?.x).toBe(0);
    width ??= box?.width;
    expect(box?.width).toBe(width);
  }
});

test("«Запись» returns from the map in one click", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop column");
  await page.goto("./?view=map&tag=метео");
  await expect(page.getByRole("application")).toBeVisible();
  await column(page).getByRole("link", { name: "Запись", exact: true }).click();
  await expect(page.locator("textarea[data-home-input]")).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname.endsWith("/ui/") && url.search === "");
  await expect(column(page).getByRole("link", { name: "Запись", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("a folder opens inline and its name opens the list, never a second panel", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "desktop column");
  await page.goto("./?view=map");
  const nav = column(page);
  await nav.getByRole("button", { name: "Раскрыть «Архив»" }).click();
  await expect(nav.getByRole("link", { name: "Станция 2024 1" })).toBeVisible();
  await nav.getByRole("link", { name: "Архив 1", exact: true }).click();
  await expect(page).toHaveURL(
    (url) => url.pathname.endsWith("/records") && url.searchParams.get("folder") === "Архив",
  );
  await expect(page.locator("#folders")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(nav).toBeVisible();
  await nav.getByRole("link", { name: /^Все записи/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Все записи" })).toBeVisible();
});

test("the rail is remembered and identical on every screen", async ({ page, isMobile }) => {
  test.skip(isMobile, "the rail is a desktop layout");
  await page.goto("./");
  const fold = columnButton(page);
  await expect(fold).toHaveAccessibleName("Свернуть панель");
  await fold.click();
  await expect(fold).toHaveAccessibleName("Развернуть панель");
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  for (const path of ["./?view=map", "./records", "reload"]) {
    if (path === "reload") await page.reload();
    else await page.goto(path);
    const nav = column(page);
    await expect(fold).toHaveAccessibleName("Развернуть панель");
    expect((await nav.boundingBox())?.width).toBe(RAIL);
    await expect(nav.getByRole("region", { name: "Библиотека" })).toBeHidden();
    for (const name of ["Запись", "Карта памяти", "Библиотека"])
      await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
    for (const name of ["Найти", "Каталист"])
      await expect(nav.getByRole("button", { name, exact: true })).toBeVisible();
  }
  // the key does what the button does
  await page.keyboard.press("Control+b");
  await expect(column(page).getByRole("region", { name: "Библиотека" })).toBeVisible();
  await page.goto("./");
  await expect(fold).toHaveAttribute("aria-expanded", "true");
});

test("on touch the author chip has a larger target and the search hides its keys", async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, "touch column");
  await page.goto("./records");
  const nav = await openColumn(page);
  await expect(nav.locator(".sidebar__find small")).toBeHidden();
  await nav.getByRole("button", { name: "Чьи записи: Все" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Я" }).click();
  await page.keyboard.press("Escape");
  const chip = nav.locator(".library__filter");
  await expect(chip).toHaveCSS("height", "28px");
  expect(
    await chip.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return [r.top - 7, r.bottom + 7].every((y) => el.contains(document.elementFromPoint(r.x + 12, y)));
    }),
  ).toBe(true);
});

test("the column works from the keyboard, expanded and as a rail", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop keyboard");
  await page.goto("./records");
  const nav = column(page);
  const fold = columnButton(page);
  const find = nav.getByRole("button", { name: "Найти", exact: true });
  const capture = nav.getByRole("link", { name: "Запись", exact: true });
  const map = nav.getByRole("link", { name: "Карта памяти", exact: true });
  const keeper = nav.getByRole("button", { name: "Каталист", exact: true });
  await fold.focus();
  for (const next of [find, capture, map, keeper]) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  }
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Каталист", exact: true })).toBeVisible();
  await expect(keeper).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "Свернуть панель: Каталист" }).press("Enter");
  // folded, the panel leaves its button in the corner of the sheet
  await expect(page.getByRole("button", { name: "Развернуть панель: Каталист" })).toBeFocused();
  await expect(keeper).toHaveAttribute("aria-expanded", "false");
  // the foot as drawn: the profile, then the author filter at the row's right end
  const profile = nav.getByRole("button", { name: /Профиль$/ });
  await profile.focus();
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("button", { name: /^Чьи записи/ })).toBeFocused();

  await fold.press("Enter");
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(fold).toBeFocused();
  const library = nav.getByRole("link", { name: "Библиотека", exact: true });
  await page.keyboard.press("Tab");
  await expect(find).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(capture).toBeFocused();
  // in the strip of icons the name stands beside the one with the focus
  await expect(page.locator(".frametip")).toHaveText("Запись");
  for (const next of [
    map,
    keeper,
    nav.getByRole("link", { name: /^Новое/ }),
    nav.getByRole("link", { name: "Документы", exact: true }),
    library,
    profile,
  ]) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  }
  await library.press("Enter");
  await expect(page).toHaveURL(/\/records$/);
  await map.press("Enter");
  await expect(page.getByRole("application")).toBeVisible();
  await expect(map).toHaveAttribute("aria-current", "page");
  await fold.press("Enter");
  await expect(nav.getByRole("region", { name: "Библиотека" })).toBeVisible();
});

test("a phone keeps the column behind its button and ignores a saved rail", async ({ page, isMobile }) => {
  test.skip(!isMobile, "phone layout");
  await page.addInitScript(() => localStorage.setItem("amemo.sidebar.rail", "1"));
  await page.goto("./?view=map");
  const button = columnButton(page);
  const nav = column(page);
  await expect(button).toHaveAccessibleName("Развернуть панель");
  await expect(nav).toBeHidden();
  await button.click();
  await expect(nav).toBeFocused();
  await expect(button).toHaveAccessibleName("Свернуть панель");
  await expect(nav.getByRole("region", { name: "Библиотека" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Карта памяти", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // the menu «…» is not drawn on a phone: the tone of the pages is changed at the end of the column
  await expect(nav.getByRole("switch", { name: "Тёмная тема" })).toBeAttached();
  // the input itself has no size, the row around it is what is seen
  const dark = nav.locator(".sidebar__theme");
  await dark.scrollIntoViewIfNeeded();
  await expect(dark).toBeInViewport({ ratio: 0.95 });
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await expect(nav).toBeHidden();
  await button.click();
  await nav.getByRole("link", { name: "Запись", exact: true }).click();
  await expect(nav).toBeHidden();
  await expect(page.locator("textarea[data-home-input]")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("the pages of a phone leave 16 px on both sides", async ({ page, isMobile }) => {
  test.skip(!isMobile, "phone layout");
  for (const [path, part] of [
    ["./", ".capture-center"],
    ["./records", ".record-list > .rowgrid"],
    ["./atom/atm:0193b7c2-5e1a-7d40-9f2e-00000000000b", "#rec-title"],
  ] as const) {
    await page.goto(path);
    await expect(page.locator(part)).toBeVisible();
    const gaps = await page.locator(part).evaluate((el) => {
      const box = el.getBoundingClientRect();
      return [Math.round(box.left), Math.round(innerWidth - box.right)];
    });
    expect(gaps, path).toEqual([16, 16]);
  }
});

for (const theme of ["light", "dark"] as const) {
  for (const rail of [false, true]) {
    for (const [path] of screens) {
      test(`axe: column ${rail ? "rail" : "expanded"} on ${path}, ${theme}`, async ({ page, isMobile }) => {
        test.skip(isMobile && rail, "no rail on a phone");
        await page.addInitScript(
          ({ theme, rail }) => {
            localStorage.setItem("amemo.theme", theme);
            if (rail) localStorage.setItem("amemo.sidebar.rail", "1");
            else localStorage.removeItem("amemo.sidebar.rail");
          },
          { theme, rail },
        );
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await openColumn(page);
        if (rail) await column(page).getByRole("link", { name: "Запись", exact: true }).focus();
        await axe(page);
      });
    }
  }
}
