import { expect, test } from "@playwright/test";
import { closeSettings, openPlace } from "./settings";

const labels = {
  en: {
    menu: "Menu",
    search: "Find in memory",
    write: "Remember",
    review: "Open review",
    changes: "Open changes",
    headings: { review: /^Review(?:\s*\d+)?$/, changes: "Changes" },
  },
  ru: {
    menu: "Меню",
    search: "Найти в памяти",
    write: "Запомнить",
    review: "Открыть проверку",
    changes: "Открыть изменения",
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
      const search = bar.getByRole("combobox");
      const write = bar.getByRole("button", { name: copy.write, exact: true });
      await expect(search).toBeVisible();
      await expect.soft(search).toHaveAttribute("placeholder", copy.search);
      await expect.soft(search).toHaveAccessibleName(copy.search);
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
        await search.evaluate((el: HTMLInputElement) => {
          const ctx = document.createElement("canvas").getContext("2d");
          if (!ctx) throw new Error("Cannot measure the search label");
          ctx.font = getComputedStyle(el).font;
          return el.clientWidth >= ctx.measureText(el.placeholder).width;
        }),
      ).toBe(true);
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
      await search.click();
      await expect(search).toBeFocused();
    });
  }

  test(`both secondary destinations open through the keyboard palette in ${locale}`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "Desktop keyboard navigation");
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), locale);
    await page.goto("./");
    const search = page.getByRole("search").getByRole("combobox");
    await expect(search).toBeVisible();
    for (const route of ["changes", "review"] as const) {
      await page.keyboard.press("Control+k");
      await expect(search).toBeFocused();
      const [response] = await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.pathname === "/api/v1/search" && url.searchParams.get("q") === copy[route];
        }),
        page.keyboard.insertText(copy[route]),
      ]);
      expect(response.ok()).toBe(true);
      await search.press("ArrowDown");
      const list = page.getByRole("listbox");
      // Wait until any matching records are present before navigating past them to the named command.
      const { items }: { items: { label?: string; snippet: string }[] } = await response.json();
      const firstRecord = items[0]?.label || items[0]?.snippet;
      if (firstRecord)
        await expect(list.getByRole("option").filter({ hasText: firstRecord }).first()).toBeVisible();
      const command = list.getByRole("option", { name: new RegExp(copy[route]) });
      await expect(command).toBeVisible();
      const id = await command.getAttribute("id");
      if (!id) throw new Error("Missing command option id");
      const count = await list.getByRole("option").count();
      for (
        let step = 0;
        step < count && (await search.getAttribute("aria-activedescendant")) !== id;
        step++
      ) {
        await search.press("ArrowDown");
      }
      await expect(search).toHaveAttribute("aria-activedescendant", id);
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
  const search = bar.getByRole("combobox");
  for (const width of [375, 640]) {
    await page.setViewportSize({ width, height: 450 });
    for (const name of ["Запомнить", "Свернуть", "Развернуть", "Закрыть"]) {
      await expect(bar.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    await expect(update).toBeInViewport({ ratio: 1 });
    expect(await search.evaluate((el) => el.clientWidth)).toBeGreaterThan(100);
    expect(await bar.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.keyboard.press("Control+k");
  await expect(search).toBeFocused();
  await page.keyboard.press("Control+n");
  await expect(page.getByRole("dialog").getByRole("textbox")).toBeFocused();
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
