import { expect, test } from "@playwright/test";
import { openSearch, searchButton, searchField } from "./find";
import { closeSettings, openPlace } from "./settings";

const labels = {
  en: {
    menu: "Menu",
    search: "Find",
    write: "Remember",
    review: "Open review",
    changes: "Changes",
    headings: { review: /^Review(?:\s*\d+)?$/, changes: "Changes" },
  },
  ru: {
    menu: "Меню",
    search: "Найти",
    write: "Запомнить",
    review: "Открыть проверку",
    changes: "Изменения",
    headings: { review: /^Проверка(?:\s*\d+)?$/, changes: "Изменения" },
  },
};

for (const locale of ["en", "ru"] as const) {
  const copy = labels[locale];
  for (const theme of ["light", "dark"] as const) {
    test(`global header in ${locale}, ${theme}`, async ({ page, isMobile }, testInfo) => {
      if (isMobile) await page.setViewportSize({ width: 375, height: 812 });
      await page.addInitScript(
        ({ locale, theme }) => {
          localStorage.setItem("amemo.locale", locale);
          localStorage.setItem("amemo.theme", theme);
        },
        { locale, theme },
      );
      await page.goto("./?view=map");
      const bar = page.getByRole("banner");
      const menu = bar.getByRole("button", { name: copy.menu, exact: true });
      if (isMobile) await expect(menu).toBeInViewport({ ratio: 1 });
      else await expect(menu).toBeHidden();
      const search = bar.getByRole("button", { name: copy.search, exact: true });
      const write = bar.getByRole("button", { name: copy.write, exact: true });
      await expect(search).toBeVisible();
      await expect.soft(search).toContainText(copy.search);
      await expect.soft(bar.locator('a[href$="/review"], a[href$="/changes"]')).toHaveCount(0);
      // an icon button: the name is the aria-label, the same text shows as a tooltip on hover and focus
      await expect(write).toHaveText("");
      await expect(write).toHaveAttribute("aria-label", copy.write);
      if (!isMobile) {
        // React Aria opens a hover tooltip once the page has seen the pointer move, as a real mouse does
        await page.mouse.move(400, 400);
        await write.hover();
        await expect(page.getByRole("tooltip")).toHaveText(copy.write);
        await page.mouse.move(0, 400);
      }
      await expect(write).toBeInViewport({ ratio: 1 });
      await expect(search).toBeInViewport({ ratio: 1 });
      await expect(bar.getByRole("button", { name: locale === "en" ? "Catalyst" : "Каталист" })).toHaveCount(
        0,
      );
      expect(
        await search.locator("span").evaluate((el) => el.scrollWidth - el.clientWidth),
        "the word on the button is seen whole",
      ).toBeLessThanOrEqual(0);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(0);
      await bar.screenshot({ path: testInfo.outputPath("header.png"), scale: "css" });
      if (isMobile) {
        await menu.click();
        await expect(menu).toHaveAttribute("aria-expanded", "true");
      }
      await write.click();
      await expect(page.getByRole("dialog").getByRole("textbox")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(write).toBeFocused();
      if (isMobile) await expect(menu).toHaveAttribute("aria-expanded", "true");
      await openSearch(page);
    });
  }

  test(`the search opens both secondary destinations by their names in ${locale}`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "Desktop keyboard navigation");
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), locale);
    await page.goto("./");
    await expect(searchButton(page)).toBeVisible();
    const search = searchField(page);
    for (const route of ["changes", "review"] as const) {
      await page.keyboard.press("Control+k");
      await expect(search).toBeFocused();
      await page.keyboard.insertText(copy[route]);
      // a name typed whole stands above all that was found, and Enter takes it
      const first = page.getByRole("option").first();
      await expect(first).toHaveAccessibleName(copy[route]);
      await expect(first).toHaveAttribute("aria-selected", "true");
      await search.press("Enter");
      await expect(page).toHaveURL(new RegExp(`/${route}(?:/|\\?|$)`));
      await expect(
        page.getByRole("main").getByRole("heading", { level: 1, name: copy.headings[route], exact: true }),
      ).toBeVisible();
    }
  });
}

test("zoomed desktop header keeps search, Write, update and window controls reachable", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "Desktop window");
  // 750 physical pixels at 200% zoom give the webview 375 CSS pixels.
  await page.setViewportSize({ width: 375, height: 450 });
  await page.addInitScript(() => {
    // the app installs the new version itself; here the service of the sample does it and says it is ready
    const invoke = async (op: string) => {
      if (op !== "update_now") return null;
      const answer = await fetch("/api/v1/updates/install", { method: "POST" });
      return ((await answer.json()) as { latest: { version: string } }).latest.version;
    };
    Object.assign(window, { __TAURI__: { core: { invoke }, window: { getCurrentWindow: () => ({}) } } });
  });
  // not over «Запись»: the bar has no «Запомнить» there, the page itself is the field
  const place = await openPlace(page, "updates", "./records");
  await place.getByRole("button", { name: "Обновить", exact: true }).click();
  await expect(place.getByText("amemo ставит новую версию и перезапустится")).toBeVisible();
  await closeSettings(page);
  const bar = page.getByRole("banner");
  const update = bar.getByRole("button", { name: "Обновление установлено" });
  await expect(update).toBeVisible();
  await bar.scrollIntoViewIfNeeded();
  await expect(bar).toHaveAttribute("data-tauri-drag-region", "");
  const search = searchButton(page);
  for (const width of [375, 640]) {
    await page.setViewportSize({ width, height: 450 });
    for (const name of ["Запомнить", "Свернуть", "Развернуть", "Закрыть"]) {
      await expect(bar.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    await expect(update).toBeInViewport({ ratio: 1 });
    expect(await search.evaluate((el) => el.clientWidth)).toBeGreaterThan(100);
    expect(await bar.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await (await openSearch(page)).press("Control+n");
  await expect(page.getByRole("dialog").getByRole("textbox")).toBeFocused();
  await expect(searchField(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
});

test("the capture button stays in the header on every screen but the capture home, settings open or not", async ({
  page,
  isMobile,
}) => {
  const write = page.locator(".bar .bar__write");
  // the capture home has its own «Запомнить» under the field: the header one steps aside there, as before
  await page.goto("./");
  await expect(page.locator("textarea[data-home-input]")).toBeVisible();
  await expect(write).toBeHidden();
  for (const path of ["./records", "./search?q=датчик", "./?view=map"]) {
    await page.goto(path);
    await expect(write).toBeVisible();
    await expect(write).toHaveAttribute("aria-label", "Запомнить");
  }
  await page.goto("./records");
  if (isMobile) await page.locator(".bar__menu").click();
  await page.locator(".profile-link").click();
  await expect(page.locator(".setwin .setview")).toBeVisible();
  await expect(write).toBeVisible();
});
