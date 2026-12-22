// Settings → Tags on the sample (spec 2026-12-21-amemo-tag-management-design): rename, merge through the window,
// no sideways scroll on a phone, no axe violations in either theme, the same words in English.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import records from "../src/mocks/fixtures/records.json" with { type: "json" };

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

async function openTags(page: Page, name = "Теги", sections = "Разделы настроек") {
  await page.goto("./settings");
  await page.getByRole("navigation", { name: sections }).getByRole("button", { name, exact: true }).click();
  return page.getByRole("region", { name, exact: true });
}

const noSideScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("rename a tag, then merge it into one that exists", async ({ page }) => {
  await seed(page);
  const tags = await openTags(page);
  await tags.getByRole("button", { name: "Переименовать #метео" }).click();
  const field = tags.getByRole("textbox", { name: "Новое имя тега #метео" });
  await field.fill("погода");
  await field.press("Enter");
  await expect(tags.getByRole("status")).toContainText(/#метео → #погода\. Изменено записей: \d+/);
  await expect(tags.getByRole("button", { name: "Переименовать #погода" })).toBeFocused();

  await tags.getByRole("button", { name: "Переименовать #погода" }).click();
  await tags.getByRole("textbox", { name: "Новое имя тега #погода" }).fill("Зима");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Объединить #погода с #зима?");
  await expect(dialog.getByRole("button", { name: "Отмена" })).toBeFocused();
  await dialog.getByRole("button", { name: "Объединить" }).click();
  await expect(dialog).toBeHidden();
  await expect(tags.getByRole("status")).toContainText(/#погода → #зима\. Изменено записей: \d+/);
  await expect(tags.getByRole("list", { name: "Теги" }).getByRole("listitem")).toHaveCount(1);
  // the focus goes to the merged tag once the dialog is gone, not back to the page
  await expect(tags.getByRole("button", { name: "Переименовать #зима" })).toBeFocused();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("no sideways scroll in the list, the edit and the merge window", async ({ page }) => {
    await seed(page);
    const tags = await openTags(page);
    await expect(tags.getByRole("listitem").first()).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
    await tags.getByRole("button", { name: "Переименовать #метео" }).click();
    await tags.getByRole("textbox").fill("зима");
    expect(await noSideScroll(page)).toBe(true);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alertdialog")).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
  });
});

for (const theme of ["light", "dark"]) {
  test(`no axe violations in the Tags section, ${theme} theme`, async ({ page }) => {
    await seed(page, { "amemo.theme": theme });
    const tags = await openTags(page);
    await tags.getByRole("button", { name: "Переименовать #метео" }).click();
    const r = await new AxeBuilder({ page }).include(".setview__body").analyze();
    const bad = r.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  });
}

test("the same section in English", async ({ page }) => {
  await seed(page, { "amemo.locale": "en" });
  const tags = await openTags(page, "Tags", "Settings sections");
  await tags.getByRole("button", { name: "Rename #метео" }).click();
  await tags.getByRole("textbox", { name: "New name for #метео" }).fill("зима");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alertdialog").getByRole("button", { name: "Merge" })).toBeVisible();
});
