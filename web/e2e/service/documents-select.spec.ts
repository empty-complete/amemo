// lit-17b: chosen rows of «Документы» against the real service. «Верно» checks the chosen drafts; «Убрать» asks
// and is refused while records cite the choice (П6.25); a document known only by its file is removed; in a mixed
// choice «Удалить» acts only on the rows «Без места» and names their number.
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
const bytes = () => Buffer.from(`${PDF}%${randomUUID()}\n`);
const row = (page: Page, label: string) => page.locator(".docs-row").filter({ hasText: label });
const bar = (page: Page) => page.locator(".docs-select");

async function addByPath(page: Page, name: string) {
  const file = join(mkdtempSync(join(tmpdir(), "amemo-select-")), name);
  writeFileSync(file, bytes());
  await page.getByLabel("Путь").fill(file);
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Добавлено: 1")).toBeVisible();
}

// the app's checkbox keeps its input under the drawn box: the person presses its label (e2e/check.ts)
const LABEL = "xpath=ancestor::label[1]";

test("«Верно», «Убрать» with a refusal and without, «Удалить» only for rows without a place", async ({
  page,
}) => {
  await page.goto("./documents");
  const tag = randomUUID().slice(0, 6);
  // «Верно»: a new card is a draft; the filter «Черновики» no longer shows it after
  await addByPath(page, `verify-${tag}.pdf`);
  await page
    .getByRole("checkbox", { name: `verify-${tag}` })
    .locator(LABEL)
    .click();
  await bar(page).getByRole("button", { name: "Верно" }).click();
  await expect(bar(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Черновики" }).click();
  await expect(row(page, `verify-${tag}`)).toHaveCount(0);
  await page.getByRole("button", { name: "Все", exact: true }).click();

  // П6.25: the files of the sample are cited by its records; «Создать» gives them cards, «Убрать» is refused
  const top = page.locator(".docs-top", { hasText: "Без карточки" });
  if (await top.count()) {
    await top.getByRole("button", { name: "Создать" }).click();
    await expect(top).toHaveCount(0);
  }
  const cited = page.locator(".docs-row", { hasText: "Записи:" }).first();
  await cited.getByRole("checkbox").locator(LABEL).click();
  await bar(page).getByRole("button", { name: "Убрать" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Убрать 1 документ?");
  await expect(dialog).toContainText("Текст страниц забудется.");
  await dialog.getByRole("button", { name: "Убрать" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Записи:");
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await bar(page).getByRole("button", { name: "Снять" }).click();

  // a document no record cites leaves the list
  await addByPath(page, `spare-${tag}.pdf`);
  await page
    .getByRole("checkbox", { name: `spare-${tag}` })
    .locator(LABEL)
    .click();
  await bar(page).getByRole("button", { name: "Убрать" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Убрать" }).click();
  await expect(row(page, `spare-${tag}`)).toHaveCount(0);

  // a mixed choice: «Удалить» names only the row without a place
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Выбрать", exact: true }).click();
  await (await picker).setFiles({ name: `held-${tag}.pdf`, mimeType: "application/pdf", buffer: bytes() });
  const held = page.locator(".docs-row", { hasText: "Без места" }).first();
  await expect(held).toBeVisible();
  await addByPath(page, `placed-${tag}.pdf`);
  await held.getByRole("checkbox").locator(LABEL).click();
  await page
    .getByRole("checkbox", { name: `placed-${tag}` })
    .locator(LABEL)
    .click();
  await expect(bar(page)).toContainText("Выбрано 2");
  await bar(page).getByRole("button", { name: "Удалить" }).first().click();
  await expect(bar(page)).toContainText("Удалить 1 файл?");
  await bar(page).getByRole("button", { name: "Удалить" }).last().click();
  await expect(bar(page)).toHaveCount(0);
  await expect(row(page, `placed-${tag}`)).toBeVisible();
});

test("«Хранить копию» in the bar keeps a copy of each chosen file", async ({ page }) => {
  await page.goto("./documents");
  const tag = randomUUID().slice(0, 6);
  await addByPath(page, `keep-${tag}.pdf`);
  await expect(row(page, `keep-${tag}`)).toContainText("На месте");
  await page
    .getByRole("checkbox", { name: `keep-${tag}` })
    .locator(LABEL)
    .click();
  await bar(page).getByRole("button", { name: "Хранить копию" }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(row(page, `keep-${tag}`)).toContainText("Копия");
});
