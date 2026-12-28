import { expect, test } from "@playwright/test";

test("an old bookmark leads to the matching question", async ({ page }) => {
  await page.goto("./review/0194a3c0-0000-7000-8000-000000015000?needs=edit");
  await expect(page).toHaveURL(/\/news\?item=/);
  await expect(page.locator(".need")).toBeFocused();
  await expect(page.locator(".needs [title]")).toHaveCount(0);
});

test("an old bookmark opens the group that holds its question", async ({ page }) => {
  await page.goto("./review/0194a3c0-0000-7000-8000-000000018001?needs=import");
  await expect(page.locator(".need-child").nth(1)).toBeFocused();
  await expect(page.locator("button.need-title")).toHaveAttribute("aria-expanded", "true");
});

test("a cut name has an in-app hint with the whole title", async ({ page, isMobile }) => {
  test.skip(isMobile, "pointer on the desktop");
  await page.goto("./news?needs=long");
  const title = page.locator(".need-title");
  await title.hover();
  await expect(page.locator(".frametip[data-whole]")).toHaveText(
    "Расстояние от первой опоры до верхней станции по проекту канатной дороги",
  );
  await expect(page.locator(".needs [title]")).toHaveCount(0);
});

test("at 1024 a group keeps its heading and answers in place while opening", async ({ page, isMobile }) => {
  test.skip(isMobile, "pointer on the desktop");
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto("./news?needs=doubles");
  const group = page.locator(".need[data-group]");
  const title = group.locator("button.need-title");
  const actions = group.locator(":scope > .need-actions");
  await expect(title).toBeVisible();
  const before = [await title.boundingBox(), await actions.boundingBox()];
  await title.hover();
  expect([await title.boundingBox(), await actions.boundingBox()]).toEqual(before);
  await title.click();
  const child = group.locator(".need-child").first();
  await expect(child).toBeVisible();
  await child.locator(".news-word").last().hover();
  expect([await title.boundingBox(), await actions.boundingBox()]).toEqual(before);
  await expect(group.locator(".need-items")).toHaveCSS("margin-top", "12px");
  await expect(group.locator(".need-items")).toHaveCSS("border-top-width", "1px");
});

test("one answer stays on Back and leaves on a new visit", async ({ page }) => {
  await page.goto("./news?needs=edit");
  const row = page.locator(".need");
  await row.locator(".news-btn").last().click();
  await expect(row.getByRole("button", { name: "Отменить" })).toBeFocused();
  await page.locator(".news-lines a").click();
  await page.goBack();
  await expect(row).toHaveAttribute("data-done", "true");
  await page.goto("./news");
  await expect(page.locator(".news-empty")).toBeVisible();
});

test("a failed answer keeps the facts and height of a row and its open group", async ({ page }) => {
  await page.goto("./news?needs=import&refuse=yes");
  const group = page.locator(".need[data-group]");
  await group.locator(".need-title").first().click();
  const child = page.locator(".need-child").first();
  await expect(child).toBeVisible();
  for (const width of [390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    if (width !== 390) {
      await page.reload();
      await group.locator(".need-title").first().click();
      await expect(child).toBeVisible();
    }
    for (const row of [child, group]) {
      const facts = row.locator(":scope > .need-text .need-facts");
      const height = await facts.evaluate((el) => (el as HTMLElement).offsetHeight);
      await row.locator(":scope > .need-actions button").last().click();
      await expect(facts.getByRole("alert")).toBeVisible();
      expect(await facts.evaluate((el) => (el as HTMLElement).offsetHeight)).toBe(height);
      await expect(child).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test("a document link keeps the line spacing of plain facts and its full tap target", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./news?needs=three");
  const row = page.locator('[data-question^="refuted:"], [data-question^="two_values:"]').first();
  const facts = row.locator(".need-fact > [data-name]");
  await expect(facts).toHaveCount(2);
  const gap = () =>
    facts.evaluateAll(([first, second]) => {
      if (!first || !second) throw new Error("Missing facts");
      return second.getBoundingClientRect().top - first.getBoundingClientRect().bottom;
    });
  const cite = row.locator(".news-cite");
  expect(await gap()).toBeCloseTo(0, 0);
  expect((await cite.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await cite.locator(".news-short").evaluate((el) => {
    el.textContent = "SP_50.13330.2012_Teplovaya_zaschita_zdaniy.pdf";
  });
  expect(await gap()).toBeCloseTo(0, 0);
  expect(await cite.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect((await cite.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  // The citation can come first. Only two actual links share the shorter target height.
  await page.goto("./news?needs=two_values");
  await expect(facts).toHaveCount(2);
  expect(await gap()).toBeCloseTo(0, 0);
  expect((await cite.boundingBox())?.height).toBeGreaterThanOrEqual(44);
});

test("each citation opens its own document and Escape returns to its name", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./news?needs=documents");
  for (const [name, words] of [
    ["Приказ", "до 12 м/с"],
    ["Памятка", "остановка при 15 м/с"],
  ] as const) {
    const cite = page.getByRole("button", { name: new RegExp("^" + name) });
    await cite.click();
    const document = page.locator(".news-document");
    await expect(document).toHaveAccessibleName(name);
    await expect(document).toContainText(words);
    await page.keyboard.press("Escape");
    await expect(document).toBeHidden();
    await expect(cite).toBeFocused();
  }
});

test("pressing a choice twice still answers just one question", async ({ page, isMobile }) => {
  test.skip(isMobile, "keyboard on the desktop");
  await page.goto("./news?needs=crowded");
  const group = page.locator('[data-question^="edit:g:"]');
  await group.locator(".need-title").first().click();
  const child = group.locator(".need-child").first();
  await child.focus();
  await page.waitForTimeout(450);
  await page.keyboard.press("2");
  await page.keyboard.press("2");
  await expect(child.getByRole("button", { name: "Отменить" })).toBeFocused();
  await expect(group.locator(".need-child[data-done]")).toHaveCount(1);
  await page.waitForTimeout(450);
  await page.keyboard.press("Control+z");
  await expect(group.locator(".need-child[data-done]")).toHaveCount(0);
});
