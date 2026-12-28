import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, test } from "@playwright/test";

const holdsFocus = (box: Locator) => box.evaluate((el) => el.contains(document.activeElement));

test("«Импорт»: preview, cards with their labels, the same file adds nothing, undo", async ({ page }) => {
  const tag = randomUUID().slice(0, 6);
  const bib =
    `@article{imp${tag},\n  author = {M{\\"u}ller, Hans},\n  title = {Import road ${tag}},\n  year = {2019},\n` +
    `  keywords = {facade}\n}\n\n@article{broken${tag}, title = {Never closed\n\n` +
    `@book{book${tag},\n  author = {{Иванов И. И.}},\n  title = {{Книга ${tag}}},\n  year = {2015}\n}\n`;
  const file = { name: `list-${tag}.bib`, mimeType: "application/x-bibtex", buffer: Buffer.from(bib) };

  await page.goto("./documents");
  const open = async () => {
    await page.getByRole("button", { name: "Добавить", exact: true }).click();
    const picker = page.waitForEvent("filechooser");
    await page.getByRole("menuitem", { name: "Импорт…" }).click();
    await (await picker).setFiles(file);
  };
  await open();
  const dialog = page.getByRole("dialog", { name: "Импорт" });
  await expect(dialog.getByText("Не прочитано")).toBeVisible();
  expect(await holdsFocus(dialog)).toBe(true);
  const audit = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(audit.violations.map((v) => v.id)).toEqual([]);
  const row = page.locator(".docs-list").getByText(`Import road ${tag}`);
  await expect(row).toHaveCount(0);
  await dialog.getByRole("button", { name: "Добавить 2" }).click();
  await expect(row).toBeVisible();
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await expect(row).toHaveCount(0);
  await open();
  await dialog.getByRole("button", { name: "Добавить 2" }).click();
  await expect(row).toBeVisible();
  await open();
  await expect(dialog.getByText("Уже есть")).toBeVisible();
  await expect(dialog.getByText("Нет", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Готово" }).click();
});
