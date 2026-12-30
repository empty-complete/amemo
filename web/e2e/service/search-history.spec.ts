import { expect, type Locator, type Page, test } from "@playwright/test";
import { searchAll } from "../find";

const rows = (page: Page) => page.locator(".sres .rowgrid a");

async function search(page: Page, query = "датчик") {
  await searchAll(page, query);
  await expect(page.getByRole("main").getByRole("heading", { name: new RegExp(query) })).toBeVisible();
  await expect(rows(page).first()).toBeVisible();
}

async function position(row: Locator) {
  return row.evaluate((a) => ({
    top: a.getBoundingClientRect().top,
    pane: a.closest("main")?.scrollTop ?? 0,
    body: document.body.scrollTop,
    window: window.scrollY,
  }));
}

for (const input of ["keyboard", "pointer"] as const) {
  test(`Back restores the search row and reading position after ${input} activation`, async ({ page }) => {
    // Both shell layouts scroll: the main pane on desktop and the document on narrow screens.
    await page.setViewportSize({ width: input === "keyboard" ? 1280 : 540, height: 330 });
    await page.goto("./");
    await search(page);
    const url = page.url();
    const title = page.locator(".rowgrid__title", { hasText: /^Датчик температуры Т-1$/ });
    const row = rows(page).filter({ has: title });
    await expect(row).toHaveCount(1);
    const href = await row.evaluate((a: HTMLAnchorElement) => a.href);
    if (input === "keyboard") {
      // the list is one stop of Tab; the arrows walk through its rows
      const inList = () => page.evaluate(() => !!document.activeElement?.closest(".sres .rowgrid"));
      for (let i = 0; i < 200 && !(await inList()); i++) await page.keyboard.press("Tab");
      for (let i = 0; i < 50 && !(await row.evaluate((el) => el === document.activeElement)); i++) {
        await page.keyboard.press("ArrowDown");
      }
      await expect(row).toBeFocused();
    }
    await row.scrollIntoViewIfNeeded();
    await row.hover();
    await page.mouse.wheel(0, 60);
    await expect
      .poll(async () => {
        const { pane, body, window } = await position(row);
        return pane + body + window;
      })
      .toBeGreaterThan(0);
    await expect(row).toBeInViewport({ ratio: 1 });
    const before = await position(row);
    if (input === "keyboard") await page.keyboard.press("Enter");
    else await row.click();
    await expect(page).toHaveURL(href);
    await expect(
      page.getByRole("main").getByRole("heading", { name: "Датчик температуры Т-1" }),
    ).toBeVisible();
    for (let visit = 0; visit < 2; visit++) {
      await page.goBack();
      await expect(page).toHaveURL(url);
      await expect(row).toBeFocused();
      await expect.poll(() => position(row)).toEqual(before);
      await test.info().attach(`back-${visit}`, {
        contentType: "application/json",
        body: JSON.stringify({ url, href, before, after: await position(row), input }),
      });
      if (visit === 0) {
        await page.goForward();
        await expect(page).toHaveURL(href);
        await expect(row).toHaveCount(0);
      }
    }
    await page.goBack();
    await expect(page.locator("textarea[data-home-input]")).toBeFocused();
  });
}

for (const change of ["reordered", "removed", "empty"] as const) {
  test(`Back resolves the opened record after refetch (${change})`, async ({ page }) => {
    await page.goto("./search?q=датчик");
    const source = rows(page).nth(1);
    const url = new URL(await source.evaluate((a: HTMLAnchorElement) => a.href));
    const ref = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf("/") + 1));
    const href = url.pathname + url.search;
    await source.click();
    await expect(page).toHaveURL(
      (current) =>
        current.origin === url.origin &&
        current.pathname === url.pathname &&
        (current.searchParams.get("view") ?? "human") === (url.searchParams.get("view") ?? "human"),
    );
    await expect(source).toHaveCount(0);
    // Age the cached query and change only the next list response from the sample service.
    await page.clock.setFixedTime(new Date(Date.now() + 60_000));
    await page.route("**/api/v1/search?**", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      const others = data.items.filter((hit: { ref: string }) => hit.ref !== ref);
      const items = change === "empty" ? [] : change === "removed" ? others : [data.items[1], ...others];
      await route.fulfill({ response, json: { ...data, items, candidate_count: items.length } });
    });
    const fetched = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/v1/search");
    await page.goBack();
    await fetched;
    if (change === "reordered") {
      await expect(rows(page).first()).toHaveAttribute("href", href);
      await expect(rows(page).first()).toBeFocused();
    } else {
      await expect(page.locator(`main a[href="${href}"]`)).toHaveCount(0);
      await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeFocused();
    }
  });
}

test("two visits to the same search URL keep independent source rows", async ({ page, context }) => {
  await page.goto("./search?q=датчик");
  const first = rows(page).first();
  await first.click();
  await expect(first).toHaveCount(0);
  // Push a fresh search from the record into this tab, with exactly the same URL.
  await search(page);
  await expect(first).not.toBeFocused();
  const second = rows(page).nth(1);
  await second.click();
  await expect(second).toHaveCount(0);
  await page.goBack();
  await expect(second).toBeFocused();
  await page.goBack();
  await expect(second).toHaveCount(0);
  await page.goBack();
  await expect(first).toBeFocused();
  const direct = await context.newPage();
  await direct.goto(page.url());
  await expect(rows(direct).first()).toBeVisible();
  await expect(rows(direct).first()).not.toBeFocused();
});

test("changing the query keeps the new search independent and Back restores the old entry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 330 });
  await page.goto("./search?q=погрешность");
  await expect(rows(page).first()).toBeVisible();
  await search(page);
  const row = rows(page).last();
  const url = page.url();
  await row.click();
  await expect(row).toHaveCount(0);
  await page.goBack();
  await expect(row).toBeFocused();
  expect((await position(row)).pane).toBeGreaterThan(0);
  await search(page, "погрешность");
  await expect(page).not.toHaveURL(url);
  // the keys go on from the page the window has opened
  await expect(page.getByRole("main")).toBeFocused();
  expect((await position(rows(page).first())).pane).toBe(0);
  await page.goBack();
  await expect(page).toHaveURL(url);
  await expect(row).toBeFocused();
});

test("Back keeps a partially visible pointer target at its reading position", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 330 });
  await page.goto("./search?q=датчик");
  const row = rows(page).nth(1);
  const point = await row.evaluate((a) => {
    const pane = a.closest("main");
    if (!pane) throw new Error("Missing results pane");
    const top = pane.getBoundingClientRect().top;
    pane.scrollTop += a.getBoundingClientRect().top - top + 15;
    const rect = a.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: top + 5, clipped: top - rect.top };
  });
  expect(point.clipped).toBeGreaterThan(0);
  const before = await position(row);
  await page.mouse.click(point.x, point.y);
  await expect(row).toHaveCount(0);
  await page.goBack();
  await expect(row).toBeFocused();
  await expect.poll(() => position(row)).toEqual(before);
});
