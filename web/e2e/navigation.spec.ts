import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const column = (page: Page) => page.getByRole("navigation", { name: "Разделы" });
const screens = [
  ["./", "Запись"],
  ["./?view=map", "Карта памяти"],
  ["./records", "Все записи"],
] as const;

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
  test.skip(isMobile, "a phone keeps the column behind «Меню»");
  let width: number | undefined;
  for (const [path, current] of screens) {
    await page.goto(path);
    const nav = column(page);
    await expect(nav).toBeVisible();
    await expect(page.locator("#folders, .capture-nav")).toHaveCount(0);
    await expect(nav.getByRole("link", { name: current, exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(nav.getByRole("link", { name: "Запись", exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Карта памяти", exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Каталист", exact: true })).toBeVisible();
    await expect(nav.getByRole("region", { name: "Библиотека" })).toBeVisible();
    await expect(nav.getByRole("button", { name: /Профиль$/ })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Меню", exact: true })).toBeHidden();
    await expect(page.getByRole("banner").getByRole("button", { name: "Каталист" })).toHaveCount(0);
    // the status bar opens the panel with its own words (the state), not a second «Каталист» button
    await expect(
      page.getByRole("contentinfo").getByRole("button", { name: "Каталист", exact: true }),
    ).toHaveCount(0);
    const box = await nav.boundingBox();
    expect(box?.x).toBe(0);
    width ??= box?.width;
    expect(box?.width).toBe(width);
  }
});

test("«Запись» returns from the map in one click", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop column");
  await page.goto("./?view=map&f=work");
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
  await nav.getByRole("link", { name: "Все записи", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Все записи" })).toBeVisible();
});

test("the rail is remembered and identical on every screen", async ({ page, isMobile }) => {
  test.skip(isMobile, "the rail is a desktop layout");
  await page.goto("./");
  await column(page).getByRole("button", { name: "Свернуть колонку" }).click();
  const expand = column(page).getByRole("button", { name: "Развернуть колонку" });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  const rail = (await column(page).boundingBox())?.width ?? 0;
  expect(rail).toBeLessThan(80);
  for (const path of ["./?view=map", "./records", "reload"]) {
    if (path === "reload") await page.reload();
    else await page.goto(path);
    const nav = column(page);
    await expect(nav.getByRole("button", { name: "Развернуть колонку" })).toBeVisible();
    expect((await nav.boundingBox())?.width).toBe(rail);
    await expect(nav.getByRole("region", { name: "Библиотека" })).toBeHidden();
    for (const name of ["Запись", "Карта памяти", "Библиотека"])
      await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Каталист", exact: true })).toBeVisible();
  }
  await column(page).getByRole("button", { name: "Развернуть колонку" }).click();
  await expect(column(page).getByRole("region", { name: "Библиотека" })).toBeVisible();
  await page.goto("./");
  await expect(column(page).getByRole("button", { name: "Свернуть колонку" })).toBeVisible();
});

test("the column works from the keyboard, expanded and as a rail", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop keyboard");
  await page.goto("./records");
  const nav = column(page);
  const capture = nav.getByRole("link", { name: "Запись", exact: true });
  const map = nav.getByRole("link", { name: "Карта памяти", exact: true });
  const keeper = nav.getByRole("button", { name: "Каталист", exact: true });
  await nav.getByRole("button", { name: "Свернуть колонку" }).focus();
  await page.keyboard.press("Tab");
  await expect(capture).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(map).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(keeper).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Каталист", exact: true })).toBeVisible();
  await expect(keeper).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "Закрыть Каталиста" }).press("Enter");
  await expect(keeper).toBeFocused();
  await expect(keeper).toHaveAttribute("aria-expanded", "false");
  // the foot as drawn: the profile, then the author filter at the row's right end
  await nav.getByRole("button", { name: /Профиль$/ }).focus();
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("button", { name: /^Чьи записи/ })).toBeFocused();

  await nav.getByRole("button", { name: "Свернуть колонку" }).press("Enter");
  const expand = nav.getByRole("button", { name: "Развернуть колонку" });
  await expect(expand).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(capture).toBeFocused();
  expect(await capture.evaluate((el) => getComputedStyle(el, "::after").content)).toBe('"Запись"');
  await page.keyboard.press("Tab");
  await expect(map).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(keeper).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("link", { name: /^Новое/ })).toBeFocused();
  for (const name of ["Изменения", "Документы"]) {
    await page.keyboard.press("Tab");
    await expect(nav.getByRole("link", { name, exact: true })).toBeFocused();
  }
  await page.keyboard.press("Tab");
  const library = nav.getByRole("link", { name: "Библиотека", exact: true });
  await expect(library).toBeFocused();
  // collapsed, the author filter stands above the profile: it comes first, as drawn
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("button", { name: /^Чьи записи/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("button", { name: /Профиль$/ })).toBeFocused();
  await library.press("Enter");
  await expect(page).toHaveURL(/\/records$/);
  await map.press("Enter");
  await expect(page.getByRole("application")).toBeVisible();
  await expect(map).toHaveAttribute("aria-current", "page");
  await expand.press("Enter");
  await expect(nav.getByRole("region", { name: "Библиотека" })).toBeVisible();
});

test("a phone keeps the column behind «Меню» and ignores a saved rail", async ({ page, isMobile }) => {
  test.skip(!isMobile, "phone layout");
  await page.addInitScript(() => localStorage.setItem("amemo.sidebar.rail", "1"));
  await page.goto("./?view=map");
  const menu = page.getByRole("button", { name: "Меню", exact: true });
  const nav = column(page);
  await expect(nav).toBeHidden();
  await menu.click();
  await expect(nav).toBeFocused();
  await expect(nav.getByRole("region", { name: "Библиотека" })).toBeVisible();
  await expect(nav.getByRole("button", { name: /панель$/ })).toBeHidden();
  await expect(nav.getByRole("link", { name: "Карта памяти", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await expect(nav).toBeHidden();
  await menu.click();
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
        if (isMobile) await page.getByRole("button", { name: "Меню", exact: true }).click();
        await expect(column(page)).toBeVisible();
        if (rail) await column(page).getByRole("link", { name: "Запись", exact: true }).focus();
        await axe(page);
      });
    }
  }
}
