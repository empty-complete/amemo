// The way through the pages (src/app/tabs): in the program the window keeps one entry and amemo walks its own
// tab; a browser walks its own history. Both find the page where it was left.
import { expect, type Page, test } from "@playwright/test";
import views from "../src/mocks/fixtures/records-b.json" with { type: "json" };
import { MOCK_APP, stillProfile } from "./russian-profile";

const list = (page: Page) => page.getByRole("heading", { name: "Все записи", level: 1 });
const capture = (page: Page) => page.locator("textarea[data-home-input]");

test.describe("the program", () => {
  test.use({ storageState: stillProfile(MOCK_APP) });

  test("the arrows and Alt+← stay in amemo, a new start opens the last page with its way back", async ({
    page,
    context,
    isMobile,
  }) => {
    test.skip(isMobile, "the program has a desktop window");
    await context.addInitScript(() => {
      Object.assign(window, { __TAURI__: { window: { getCurrentWindow: () => ({}) } } });
    });
    const bar = page.getByRole("banner");
    await page.goto("./#setup-lang=ru");
    await expect(capture(page)).toBeVisible();
    const before = await page.evaluate(() => window.history.length);
    await page
      .getByRole("navigation", { name: "Разделы" })
      .getByRole("link", { name: "Все записи", exact: true })
      .click();
    await expect(list(page)).toBeVisible();
    await page.getByRole("main").locator(".rowgrid a").first().click();
    await expect(page).toHaveURL(/\/atom\//);
    await bar.getByRole("button", { name: "Назад" }).click();
    await expect(list(page)).toBeVisible();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect(capture(page)).toBeVisible();
    await bar.getByRole("button", { name: "Вперёд" }).click();
    await expect(list(page)).toBeVisible();
    expect(await page.evaluate(() => window.history.length)).toBe(before);
    await page.reload();
    await expect(list(page)).toBeVisible();

    // the program always starts at the plain address, with the language of the setup
    const again = await context.newPage();
    await again.goto("./#setup-lang=ru");
    await expect(list(again)).toBeVisible();
    await again.getByRole("banner").getByRole("button", { name: "Назад" }).click();
    await expect(capture(again)).toBeVisible();
  });
});

test("a page begins at its top and is found again where it was left", async ({ page, isMobile }) => {
  await page.setViewportSize({ width: isMobile ? 412 : 1280, height: 500 });
  await page.goto("./records");
  // a phone scrolls the page itself, a wide window its pane
  const top = () =>
    page.evaluate(() => Math.max(document.body.scrollTop, document.getElementById("main")?.scrollTop ?? 0));
  // the last row whose record the sample holds in full
  const rows = page.getByRole("main").locator(".rowgrid a");
  await expect(rows.first()).toBeVisible();
  const hrefs = await rows.evaluateAll((all) =>
    all.map((a) => decodeURIComponent(a.getAttribute("href") ?? "")),
  );
  const full = Object.keys(views);
  await rows.nth(hrefs.findLastIndex((href) => full.some((ref) => href.includes(ref)))).focus();
  const left = await top();
  expect(left).toBeGreaterThan(100);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/atom\//);
  await expect(page.getByRole("main").getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect.poll(top).toBe(0);
  await page.goBack();
  await expect(list(page)).toBeVisible();
  await expect.poll(top).toBeCloseTo(left, 0);
  await expect(page.locator(".record-list__return")).toBeFocused();
});
