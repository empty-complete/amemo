// Settings → Atoms → Tags on the sample (spec 2026-12-21-amemo-tag-management-design): rename, merge through the
// window, no sideways scroll on a phone, no axe violations in either theme, the same words in English.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import records from "../src/mocks/fixtures/records.json" with { type: "json" };
import { openPlace } from "./settings";

/** The sample as the person of the local app, with one record moved from #метео to #зима. */
async function seed(page: Page, extra: Record<string, string> = {}) {
  const items = structuredClone(records.items) as { tags?: string[] }[];
  const first = items.find((r) => r.tags?.includes("метео"));
  if (first) first.tags = ["зима"];
  await page.addInitScript(
    ([db, more]) => {
      if (!sessionStorage.getItem("amemo.mock.db")) sessionStorage.setItem("amemo.mock.db", db);
      for (const [k, v] of Object.entries(more)) localStorage.setItem(k, v);
    },
    [JSON.stringify({ session: { local: true }, records: items }), extra] as const,
  );
}

async function rename(page: Page, tag: string) {
  await page.getByRole("button", { name: `Ещё, #${tag}` }).click();
  await page.getByRole("menuitem", { name: "Переименовать" }).click();
}

const noSideScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("rename a tag, then merge it into one that exists", async ({ page }) => {
  await seed(page);
  const tags = await openPlace(page, "atoms/tags");
  await expect(tags.getByRole("button", { name: "Ещё, #метео" })).toHaveCSS("translate", /^10px/);
  await rename(page, "метео");
  const field = page.getByRole("textbox", { name: "Новое имя тега #метео" });
  await field.fill("погода");
  await field.press("Enter");
  await expect(page.locator(".set-message")).toContainText("#метео теперь #погода");
  await expect(tags.getByRole("button", { name: "Ещё, #погода" })).toBeFocused();

  await rename(page, "погода");
  await page.getByRole("textbox", { name: "Новое имя тега #погода" }).fill("Зима");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Объединить #погода");
  await expect(dialog).toContainText("#зима");
  await expect(dialog.getByRole("button", { name: "Отмена" })).toBeFocused();
  await dialog.getByRole("button", { name: "Объединить" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".set-message")).toContainText("#погода теперь #зима");
  await expect(tags.getByRole("list", { name: "Теги" }).getByRole("listitem")).toHaveCount(1);
  // the focus goes to the merged tag once the dialog is gone, not back to the page
  await expect(tags.getByRole("button", { name: "Ещё, #зима" })).toBeFocused();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("no sideways scroll in the list, the edit and the merge window", async ({ page }) => {
    await seed(page);
    const tags = await openPlace(page, "atoms/tags");
    await expect(tags.getByRole("listitem").first()).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
    await rename(page, "метео");
    await page.getByRole("textbox", { name: "Новое имя тега #метео" }).fill("зима");
    expect(await noSideScroll(page)).toBe(true);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alertdialog")).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
  });
});

for (const theme of ["light", "dark"]) {
  test(`no axe violations in the edit of a tag, ${theme} theme`, async ({ page }) => {
    await seed(page, { "amemo.theme": theme });
    await openPlace(page, "atoms/tags");
    await rename(page, "метео");
    const r = await new AxeBuilder({ page }).include(".modal__in").analyze();
    const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
}

test("the same page in English", async ({ page }) => {
  await seed(page, { "amemo.locale": "en" });
  const tags = await openPlace(page, "atoms/tags");
  await expect(tags.getByRole("heading", { name: "Tags" })).toBeVisible();
  await tags.getByRole("button", { name: "More, #метео" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "New name for #метео" }).fill("зима");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alertdialog").getByRole("button", { name: "Merge" })).toBeVisible();
});
