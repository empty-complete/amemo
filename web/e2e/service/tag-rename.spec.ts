// Settings → Atoms → Tags against the real service (spec 2026-12-21-amemo-tag-management-design): a tag written in a
// note is renamed everywhere — in the tags, in the text and in the map filter remembered here — and a name that
// exists merges.
import { expect, type Page, test } from "@playwright/test";
import { openPlace } from "../settings";

/** A note from the first screen; its ref. */
async function write(page: Page, text: string) {
  await page.goto("./");
  const field = page.locator("textarea[data-home-input]");
  await field.fill(text);
  const response = page.waitForResponse(
    (r) => r.url().endsWith("/api/v1/submit") && r.request().method() === "POST",
  );
  await field.press("Control+Enter");
  const created = await (await response).json();
  return created.records[0].ref as string;
}

async function renameTag(page: Page, from: string, to: string) {
  const tags = await openPlace(page, "atoms/tags");
  await tags.getByRole("searchbox", { name: "Найти тег" }).fill(from);
  await tags.getByRole("button", { name: `Ещё, #${from}` }).click();
  await page.getByRole("menuitem", { name: "Переименовать" }).click();
  const field = page.getByRole("textbox", { name: `Новое имя тега #${from}` });
  await field.fill(to);
  await field.press("Enter");
}

const payload = async (page: Page, ref: string) =>
  (await (await page.request.get(`/api/v1/records/${ref}`)).json()).payload;

test("a tag is renamed in the record and the map filter, and a name that exists merges", async ({ page }) => {
  const n = Date.now() % 1_000_000;
  const [aaa, bbb, ccc] = [`aaa${n}`, `bbb${n}`, `ccc${n}`];
  const first = await write(page, `#${aaa} проверка тегов`);
  await page.evaluate((tag) => localStorage.setItem("amemo.map.scope", JSON.stringify({ tag: [tag] })), aaa);

  await renameTag(page, aaa, bbb);
  await expect(page.locator(".set-message")).toContainText(`#${aaa} теперь #${bbb}`);
  const renamed = await payload(page, first);
  expect(renamed.tags).toEqual([bbb]);
  expect(renamed.body.ru).toBe(`#${bbb} проверка тегов`);
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("amemo.map.scope"))) ?? "{}")).toEqual({
    tag: [bbb],
  });
  await page.goto(`./atom/${encodeURIComponent(first)}`);
  await expect(page.getByRole("main")).toContainText(`#${bbb}`);

  const second = await write(page, `#${ccc} вторая заметка`);
  await renameTag(page, ccc, bbb);
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(`Объединить #${ccc}`);
  await expect(dialog).toContainText(`#${bbb}`);
  await dialog.getByRole("button", { name: "Объединить" }).click();
  await expect(page.locator(".set-message")).toContainText(
    `#${ccc} теперь #${bbb}`,
  );
  expect((await payload(page, first)).tags).toEqual([bbb]);
  expect((await payload(page, second)).tags).toEqual([bbb]);
});
