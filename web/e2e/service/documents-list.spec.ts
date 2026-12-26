// lit-17a: the list of «Документы» against the real service: documents of any kind in one list, the filters, the
// search, and «Создать» for the files of the sample, which came before cards and have none.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );

// a card takes its title from the largest text of the first page (lit-20)
const LETTER = "Letter about the terms of supply";
const CATALOGUE = "Catalogue of anchors 2024";

test("documents of any kind in one list: a filter, the search, a DOI without a file, «Создать»", async ({
  page,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "amemo-list-"));
  const letter = join(folder, "supply-letter.pdf");
  const catalogue = join(folder, "anchor-catalogue.pdf");
  writeFileSync(letter, pdf(LETTER));
  writeFileSync(catalogue, pdf(CATALOGUE));
  await page.goto("./documents");
  const path = page.getByLabel("Путь");
  for (const file of [letter, catalogue]) {
    await path.fill(file);
    await page.getByRole("button", { name: "Добавить" }).click();
    await expect(page.getByText("Добавлено: 1")).toBeVisible();
  }
  await path.fill("10.1234/wind.2020.1");
  await page.getByRole("button", { name: "Добавить" }).click();
  const doi = page.locator(".docs-row", { hasText: "10.1234/wind.2020.1" });
  await expect(doi).toBeVisible();
  await expect(doi.getByText("Без файла")).toBeVisible();
  await expect(page.getByRole("link", { name: LETTER, exact: true })).toBeVisible();
  // a filter: nothing of these is lost on disk
  await page.getByRole("button", { name: "Не найдены" }).click();
  await expect(page.getByRole("link", { name: LETTER, exact: true })).toHaveCount(0);
  // «Все» of the filters, not the choice of crystals «Чьи записи: Все»
  await page.getByRole("button", { name: "Все", exact: true }).click();
  // the search
  await page.getByRole("searchbox", { name: "Поиск" }).fill("anchor");
  await expect(page.getByRole("link", { name: CATALOGUE, exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: LETTER, exact: true })).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Поиск" }).fill("");
  // the files of the sample have no card until «Создать»
  const top = page.locator(".docs-top", { hasText: "Без карточки" });
  await expect(top).toBeVisible();
  await top.getByRole("button", { name: "Создать" }).click();
  await expect(top).toHaveCount(0);
});
