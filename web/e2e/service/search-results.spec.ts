import { expect, test } from "@playwright/test";
import { searchField } from "../frame";

const query = "датчик";
const text = {
  ru: {
    filters: "Фильтры",
    scope: "Чьи записи",
    crystal: "Кристалл",
    fact: "Факт",
    decision: "Решение",
    verified: "Проверено",
    draft: "Черновик",
    reset: "Сбросить фильтры",
    empty: "Под эти фильтры ничего не подходит.",
  },
  en: {
    filters: "Filters",
    scope: "Whose records",
    crystal: "Crystal",
    fact: "Fact",
    decision: "Decision",
    verified: "Verified",
    draft: "Draft",
    reset: "Clear filters",
    empty: "Nothing matches these filters.",
  },
};

for (const locale of ["ru", "en"] as const) {
  test(`ordinary results and exact filters survive keyboard navigation (${locale})`, async ({ page }) => {
    const labels = text[locale];
    await page.setViewportSize({ width: locale === "en" ? 390 : 1280, height: 700 });
    await page.addInitScript((lang) => localStorage.setItem("amemo.locale", lang), locale);
    await page.goto(`./search?q=${query}&limit=7`);
    const main = page.getByRole("main");
    const rows = main.getByRole("list").getByRole("link");
    const title = "МС-1 поставляется с мачтой М-2 и тремя датчиками";
    const row = rows.filter({ has: page.getByText(title, { exact: true }) });
    const snippet = "В комплекте станции мачта, три датчика и блок питания.";
    await expect(row).toContainText(snippet);
    await expect(rows.getByText(labels.verified, { exact: true })).toHaveCount(0);
    // the filters open in the panel of the «Фильтры» pill; chosen ones stand beside it as chips
    const disclosure = main.getByRole("button", { name: new RegExp(`^${labels.filters}`) });
    const chips = main.locator(".search-tools");
    const fact = page.getByRole("button", { name: labels.fact, exact: true });
    await expect(disclosure).toBeVisible();
    await expect(fact).toBeHidden();
    await main.getByRole("heading", { level: 1 }).focus();
    await page.keyboard.press("Tab");
    await expect(main.getByRole("button", { name: new RegExp(labels.scope) })).toBeFocused();
    await page.keyboard.press("Tab");
    // the crystal switcher stands next to the author filter
    await expect(main.getByRole("button", { name: new RegExp(labels.crystal) })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(disclosure).toBeFocused();
    await page.keyboard.press("Enter");
    await fact.press("Space");
    await page.getByRole("button", { name: labels.verified, exact: true }).press("Space");
    await expect(row).toBeVisible();
    await expect(rows).toHaveCount(1);
    await page.getByRole("button", { name: labels.decision, exact: true }).press("Space");
    await page.getByRole("button", { name: labels.draft, exact: true }).press("Space");
    await page.keyboard.press("Escape");
    await expect(disclosure).toBeFocused();
    await expect(rows).toHaveCount(2);
    await expect(chips).toContainText(labels.fact);
    await expect(chips).toContainText(labels.verified);
    const url = page.url();
    const search = new URL(url).searchParams;
    expect(search.getAll("kind")).toEqual(["fact", "decision"]);
    expect(search.getAll("status")).toEqual(["verified", "draft"]);
    expect(search.get("q")).toBe(query);
    expect(search.get("limit")).toBe("7");
    await page.reload();
    await expect(chips).toContainText(labels.fact);
    await expect(chips).toContainText(labels.verified);
    await expect(chips).toContainText(labels.decision);
    await expect(chips).toContainText(labels.draft);
    await row.press("Enter");
    await expect(main.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(url);
    await expect(row).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.goto(`./search?q=${query}&kind=fact&kind=decision&status=rejected&status=deprecated&limit=7`);
    await expect(main.getByText(labels.empty)).toBeVisible();
    await expect(rows).toHaveCount(0);
    await expect(main.getByRole("button", { name: labels.reset, exact: true })).toBeVisible();
    await main.getByRole("button", { name: labels.reset, exact: true }).click();
    await expect(row).toBeVisible();
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ q: query, limit: "7" });
    await page.goBack();
    await expect(main.getByRole("button", { name: labels.reset, exact: true })).toBeVisible();
    const restored = new URL(page.url()).searchParams;
    expect(restored.getAll("kind")).toEqual(["fact", "decision"]);
    expect(restored.getAll("status")).toEqual(["rejected", "deprecated"]);
  });
}

test("an empty or unmatched query returns the keyboard to search", async ({ page }) => {
  for (const path of ["./search", "./search?q=zzzzz-no-such-sample-record"]) {
    await page.goto(path);
    const action = page.getByRole("main").getByRole("button", { name: "Найти в памяти" });
    await action.press("Enter");
    const input = searchField(page);
    await expect(input).toBeFocused();
    await input.fill(query);
    await input.press("Enter");
    await expect(page.getByRole("main").getByRole("list").getByRole("link").first()).toBeVisible();
  }
});
