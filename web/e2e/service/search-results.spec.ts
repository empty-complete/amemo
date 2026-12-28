import { expect, test } from "@playwright/test";
import { searchAll, searchField } from "../find";

const query = "датчик";
const text = {
  ru: {
    filters: "Фильтры",
    kind: "Вид",
    fact: "Факт",
    decision: "Решение",
    away: "Отклонено",
    on: "выбрано",
    reset: "Сбросить фильтры",
    empty: "Ничего не нашлось",
  },
  en: {
    filters: "Filters",
    kind: "Kind",
    fact: "Fact",
    decision: "Decision",
    away: "Rejected",
    on: "on",
    reset: "Clear filters",
    empty: "Nothing found",
  },
};

for (const locale of ["ru", "en"] as const) {
  test(`ordinary results and exact filters survive keyboard navigation (${locale})`, async ({ page }) => {
    const labels = text[locale];
    await page.setViewportSize({ width: locale === "en" ? 390 : 1280, height: 700 });
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), locale);
    await page.goto(`./search?q=${query}`);
    const main = page.getByRole("main");
    const rows = main.locator(".sres .rowgrid a");
    const title = "МС-1 поставляется с мачтой М-2 и тремя датчиками";
    const row = rows.filter({ hasText: title });
    await expect(row.locator("b")).toHaveText(query);
    // the menu stays open while the kinds are ticked; chosen ones stand under the title as chips
    const filters = main.getByRole("button", { name: labels.filters, exact: true });
    const chips = main.locator(".sres__sub");
    const option = (name: string) => page.getByRole("option", { name, exact: true });
    await main.getByRole("heading", { level: 1 }).focus();
    await page.keyboard.press("Tab");
    await expect(filters).toBeFocused();
    await page.keyboard.press("Enter");
    await option(labels.kind).press("Enter");
    await option(labels.fact).press("Enter");
    await expect(option(`${labels.fact}, ${labels.on}`)).toBeVisible();
    const kinds = rows.locator(".rowgrid__kind:not([data-value])");
    await expect(kinds.filter({ hasNotText: labels.fact })).toHaveCount(0);
    await expect(row).toBeVisible();
    await option(labels.decision).press("Enter");
    await page.keyboard.press("Escape");
    await expect(filters).toBeFocused();
    await expect(kinds.filter({ hasText: labels.decision })).not.toHaveCount(0);
    await expect(chips).toContainText(labels.fact);
    await expect(chips).toContainText(labels.decision);
    const url = page.url();
    const search = new URL(url).searchParams;
    expect(search.getAll("kind")).toEqual(["fact", "decision"]);
    expect(search.get("q")).toBe(query);
    await page.reload();
    await expect(chips).toContainText(labels.fact);
    await expect(chips).toContainText(labels.decision);
    await row.press("Enter");
    await expect(main.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(url);
    await expect(row).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // an older address may ask for the records that are put away: their states are chips too
    await page.goto(`./search?q=${query}&kind=fact&kind=decision&status=rejected&status=deprecated`);
    await expect(main.getByText(labels.empty, { exact: true })).toBeVisible();
    await expect(rows).toHaveCount(0);
    await expect(chips).toContainText(labels.away);
    await main.getByRole("button", { name: labels.reset, exact: true }).click();
    await expect(row).toBeVisible();
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ q: query });
    await page.goBack();
    await expect(main.getByRole("button", { name: labels.reset, exact: true })).toBeVisible();
    const restored = new URL(page.url()).searchParams;
    expect(restored.getAll("kind")).toEqual(["fact", "decision"]);
    expect(restored.getAll("status")).toEqual(["rejected", "deprecated"]);
  });
}

test("without words the search opens over all records; unmatched words are searched again", async ({
  page,
}) => {
  const first = page.getByRole("main").locator(".sres .rowgrid a").first();
  await page.goto("./search");
  await expect(page).toHaveURL(/\/records(\?|$)/);
  await expect(searchField(page)).toBeFocused();
  await searchField(page).fill(query);
  await searchField(page).press("Shift+Enter");
  await expect(first).toBeVisible();
  await page.goto("./search?q=zzzzz-no-such-sample-record");
  await expect(page.getByRole("main").getByText("Ничего не нашлось", { exact: true })).toBeVisible();
  // the window opens with the words of the page
  await searchAll(page, query);
  await expect(first).toBeVisible();
});
