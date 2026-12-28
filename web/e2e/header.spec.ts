import { expect, test } from "@playwright/test";
import { column, columnButton, openSearch, searchField } from "./frame";
import { closeSettings, openPlace } from "./settings";

const labels = {
  en: {
    menu: "Menu",
    find: "Find",
    field: "Find in memory",
    quick: "Quick note",
    collapse: "Collapse sidebar",
    expand: "Expand sidebar",
    back: "Back",
    review: "Open review",
    changes: "Changes",
    headings: { review: /^Review(?:\s*\d+)?$/, changes: "Changes" },
  },
  ru: {
    menu: "Меню",
    find: "Найти",
    field: "Найти в памяти",
    quick: "Быстрая запись",
    collapse: "Свернуть панель",
    expand: "Развернуть панель",
    back: "Назад",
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
      const button = (name: string) => bar.getByRole("button", { name, exact: true });
      const fold = button(isMobile ? copy.expand : copy.collapse);
      await expect(fold).toBeInViewport({ ratio: 1 });
      await expect(bar.getByRole("link")).toHaveText("amemo");
      // tabs and arrows are the browser's own, and so is the menu of a phone; while the column is seen, the search
      // and the field stand there
      await expect(bar.getByRole("tablist")).toHaveCount(0);
      await expect(button(copy.back)).toHaveCount(0);
      await expect(button(copy.menu)).toHaveCount(isMobile ? 0 : 1);
      for (const name of [copy.find, copy.quick]) await expect(button(name)).toHaveCount(isMobile ? 1 : 0);
      if (!isMobile) {
        // an icon button: its name shows as a hint under it
        await expect(fold).toHaveText("");
        await page.mouse.move(400, 400);
        await fold.hover();
        await expect(page.locator(".frametip")).toHaveText(copy.collapse);
        await page.mouse.move(400, 400);
        await expect(page.locator(".frametip")).toHaveCount(0);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(0);
      await bar.screenshot({ path: testInfo.outputPath("header.png"), scale: "css" });

      if (isMobile) {
        await button(copy.quick).click();
        await expect(page.getByRole("dialog").getByRole("textbox")).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(button(copy.quick)).toBeFocused();
      } else {
        await button(copy.menu).click();
        await expect(page.getByRole("menu", { name: copy.menu })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(button(copy.menu)).toBeFocused();
      }

      const find = (isMobile ? bar : column(page)).getByRole("button", { name: copy.find, exact: true });
      await find.click();
      const search = searchField(page);
      await expect(search).toBeFocused();
      await expect.soft(search).toHaveAttribute("placeholder", copy.field);
      await expect.soft(search).toHaveAccessibleName(copy.field);
      expect(
        await search.evaluate((el: HTMLInputElement) => {
          const ctx = document.createElement("canvas").getContext("2d");
          if (!ctx) throw new Error("Cannot measure the search label");
          ctx.font = getComputedStyle(el).font;
          return el.clientWidth >= ctx.measureText(el.placeholder).width;
        }),
      ).toBe(true);
      await page.keyboard.press("Escape");
      await expect(find).toBeFocused();
    });
  }

  test(`both secondary destinations open through the keyboard palette in ${locale}`, async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "Desktop keyboard navigation");
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), locale);
    await page.goto("./");
    for (const route of ["changes", "review"] as const) {
      const search = await openSearch(page);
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
      const command = list
        .locator(".palette__opt:not(.palette__opt--record)")
        .filter({ hasText: copy[route] });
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

test("the head of the program zoomed far in keeps all its buttons in reach", async ({ page, isMobile }) => {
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
  const place = await openPlace(page, "updates", "./records");
  await place.getByRole("button", { name: "Обновить", exact: true }).click();
  await expect(place.getByText("amemo ставит новую версию и перезапустится")).toBeVisible();
  await closeSettings(page);
  const bar = page.getByRole("banner");
  await bar.scrollIntoViewIfNeeded();
  await expect(bar).toHaveAttribute("data-tauri-drag-region", "");
  for (const width of [375, 640]) {
    await page.setViewportSize({ width, height: 450 });
    for (const name of ["Развернуть панель", "Меню", "Найти", "Свернуть", "Развернуть", "Закрыть"])
      await expect(bar.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    expect(await bar.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(width);
  }
  // the field of a thought comes over the search and leaves it as it was
  const search = await openSearch(page);
  await page.keyboard.press("Control+n");
  await expect(page.getByRole("dialog").getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
});

test("a window without the column has the quick note in its head, on every page but «Запись»", async ({
  page,
  isMobile,
}) => {
  if (!isMobile) await page.setViewportSize({ width: 900, height: 700 });
  const bar = page.getByRole("banner");
  const write = bar.getByRole("button", { name: "Быстрая запись" });
  const find = bar.getByRole("button", { name: "Найти", exact: true });
  await page.goto("./");
  await expect(page.locator("textarea[data-home-input]")).toBeVisible();
  await expect(write).toBeHidden();
  const at = await find.boundingBox();
  for (const path of ["./records", "./search?q=датчик", "./?view=map"]) {
    await page.goto(path);
    await expect(write).toBeVisible();
    // its place is kept where it is not seen: nothing beside it moves
    expect(await find.boundingBox()).toEqual(at);
  }
  await columnButton(page).click();
  await expect(write).toBeHidden();
});

test("the head and the icons of the column stand still when the column folds", async ({ page, isMobile }) => {
  test.skip(isMobile, "the strip of icons belongs to a wide window");
  await page.addInitScript(() => {
    Object.assign(window, { __TAURI__: { window: { getCurrentWindow: () => ({}) } } });
  });
  /** Where the parts of the head and the icons of the column begin. */
  const places = () =>
    page.evaluate(() => {
      const head = ".wordmark, .bar__dots, .bar__fold, .bar__step, .bar__tabs";
      const rows = ".sidebar__find > svg, .sidebar__main > li > * > :first-child, .profile-initial";
      const seen = [...document.querySelectorAll(`${head}, ${rows}`)].filter(
        (el) => el.getClientRects().length && !el.closest(".sidebar__library-rail"),
      );
      return seen.map((el) => {
        const { x, y } = el.getBoundingClientRect();
        return `${el.getAttribute("class")} ${x} ${y}`;
      });
    });
  for (const width of [180, 248, 520]) {
    await page.goto("./records");
    await page.evaluate((px) => localStorage.setItem("amemo.col--folders-w", String(px)), width);
    await page.reload();
    await expect(column(page).getByRole("button", { name: "Раскрыть «Архив»" })).toBeVisible();
    expect((await column(page).boundingBox())?.width).toBe(width);
    const open = await places();
    // the sign, «…», the button, two arrows, the tab; «Найти», the places and the name
    expect(open.length, `at ${width}`).toBeGreaterThan(10);
    await columnButton(page).click();
    await expect.poll(async () => (await column(page).boundingBox())?.width).toBe(64);
    expect(await places(), `folded from ${width}`).toEqual(open);
    await columnButton(page).click();
    await expect.poll(async () => (await column(page).boundingBox())?.width).toBe(width);
    expect(await places(), `open again at ${width}`).toEqual(open);
  }
});
