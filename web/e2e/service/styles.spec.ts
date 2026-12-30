import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { openPlace } from "../settings";

test("the style list previews references and selects an imported style", async ({ page }) => {
  const set = await openPlace(page, "documents/library/style");
  const row = (name: string) => set.locator(".style-example").filter({ hasText: name }).first();
  await expect(row("IEEE").locator("small")).toContainText("2020");
  await row("IEEE").locator(".uicheck").click();
  await expect(row("IEEE").getByRole("radio")).toBeChecked();
  const picker = page.waitForEvent("filechooser");
  await set.getByRole("button", { name: "Выбрать", exact: true }).click();
  await (await picker).setFiles(resolve("../tests/fixtures/csl/nature.csl"));
  await expect(row("Nature").getByRole("radio")).toBeChecked();
  const another = page.waitForEvent("filechooser");
  await set.getByRole("button", { name: "Выбрать", exact: true }).click();
  const body = readFileSync(resolve("../tests/fixtures/csl/nature.csl"), "utf8");
  await (await another).setFiles({
    name: "mine.csl",
    mimeType: "application/xml",
    buffer: Buffer.from(body.replace("<title>Nature</title>", "<title>Nature, mine</title>")),
  });
  await set.getByRole("button", { name: "Заменить", exact: true }).click();
  await expect(row("Nature, mine")).toBeVisible();
  await row("Nature, mine").getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("menuitem", { name: "Удалить" }).click();
  await expect(row("Nature")).toHaveCount(0);
  await page.getByRole("button", { name: "Вернуть", exact: true }).click();
  await expect(row("Nature")).toBeVisible();
});
