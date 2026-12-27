// lit-27: «Импорт» of «Документы» against the real service (literature 8.2). A .bib file chosen under «Ещё» shows the
// counts and the first entries before anything is written; «Импортировать» adds the cards; the same file again adds
// nothing; «Отменить» takes the whole import back. A broken entry is named by its line. A file the list names is
// linked only by «Привязать файлы».
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, test } from "@playwright/test";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

const holdsFocus = (box: Locator) => box.evaluate((el) => el.contains(document.activeElement));

test("«Импорт»: preview, cards with their labels, the same file adds nothing, undo", async ({ page }) => {
  const tag = randomUUID().slice(0, 6);
  const bib =
    `@article{imp${tag},\n  author = {M{\\"u}ller, Hans},\n  title = {Import road ${tag}},\n  year = {2019},\n` +
    `  keywords = {facade}\n}\n\n@article{broken${tag}, title = {Never closed\n\n` +
    `@book{book${tag},\n  author = {{Иванов И. И.}},\n  title = {{Книга ${tag}}},\n  year = {2015}\n}\n`;
  const file = { name: `list-${tag}.bib`, mimeType: "application/x-bibtex", buffer: Buffer.from(bib) };

  await page.goto("./documents");
  await page.locator(".docs-page__head").getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("button", { name: "Импорт", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Импорт" });
  await dialog.getByLabel("Выбрать").setInputFiles(file);
  await expect(dialog.getByText("Записей: 2")).toBeVisible();
  await expect(dialog.getByText("Новых: 2")).toBeVisible();
  await expect(dialog.getByText("Уже есть: 0")).toBeVisible();
  await expect(dialog.getByText(`Import road ${tag}`)).toBeVisible();
  await expect(dialog.getByText("Не прочитано: 1")).toBeVisible();
  await expect(dialog.getByText("строка 8")).toBeVisible();
  const audit = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(audit.violations.map((v) => v.id)).toEqual([]);
  // nothing is written before «Импортировать»
  await expect(page.locator(".docs-list").getByText(`Import road ${tag}`)).toHaveCount(0);

  await dialog.getByRole("button", { name: "Импортировать" }).click();
  await expect(dialog.getByText("Добавлено: 2 · Предложений: 0")).toBeVisible();
  // the pressed button is gone with its focus: it stays in the window, so Escape closes it
  await expect.poll(() => holdsFocus(dialog)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator(".docs-list").getByText(`Import road ${tag}`)).toBeVisible();

  // the same file once more: everything is known, nothing is added
  await page.getByRole("button", { name: "Импорт", exact: true }).click();
  const again = page.getByRole("dialog", { name: "Импорт" });
  await again.getByLabel("Выбрать").setInputFiles(file);
  await expect(again.getByText("Уже есть: 2")).toBeVisible();
  await again.getByRole("button", { name: "Импортировать" }).click();
  await expect(again.getByText("Добавлено: 0 · Предложений: 0")).toBeVisible();
  await expect.poll(() => holdsFocus(again)).toBe(true);
  await page.keyboard.press("Escape");

  // a second file names a PDF; «Привязать файлы» links it, then «Отменить»: its cards leave as one
  const pdf = join(mkdtempSync(join(tmpdir(), "amemo-import-")), `paper-${tag}.pdf`);
  writeFileSync(pdf, `${PDF}%${tag}\n`);
  const other = `@misc{other${tag}, title = {Undo me ${tag}}, year = {2020}, file = {${pdf}}}\n`;
  await page.getByRole("button", { name: "Импорт", exact: true }).click();
  const third = page.getByRole("dialog", { name: "Импорт" });
  await third
    .getByLabel("Выбрать")
    .setInputFiles({ ...file, name: `other-${tag}.bib`, buffer: Buffer.from(other) });
  await third.getByRole("button", { name: "Импортировать" }).click();
  await expect(third.getByText("Добавлено: 1 · Предложений: 0")).toBeVisible();
  await third.getByRole("button", { name: "Привязать файлы" }).click();
  await expect(third.getByText("Файлы: 1 из 1")).toBeVisible();
  await third.getByRole("button", { name: "Отменить" }).click();
  await expect(third.getByText("Отменено")).toBeVisible();
  await expect.poll(() => holdsFocus(third)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator(".docs-list").getByText(`Undo me ${tag}`)).toHaveCount(0);
});
