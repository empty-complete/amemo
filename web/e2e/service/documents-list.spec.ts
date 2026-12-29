// lit-17a: the list of «Документы» against the real service: documents of any kind in one list, the filters, the
// search, and «Создать» for the files of the sample, which came before cards and have none.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addByPath, expandCare } from "./documents";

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

test("documents of any kind in one list: search, a link without a file, «Создать»", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "amemo-list-"));
  const letter = join(folder, "supply-letter.pdf");
  const catalogue = join(folder, "anchor-catalogue.pdf");
  writeFileSync(letter, pdf(LETTER));
  writeFileSync(catalogue, pdf(CATALOGUE));
  await page.goto("./documents");
  for (const file of [letter, catalogue]) await addByPath(page, file);
  await page.getByRole("button", { name: "Добавить" }).click();
  await page.getByRole("menuitem", { name: "По ссылке или DOI…" }).click();
  const dialog = page.getByRole("dialog", { name: "Добавить документ" });
  await dialog.getByLabel("Ссылка или DOI").fill("https://example.org/wind");
  await dialog.getByRole("button", { name: "Найти" }).click();
  await dialog.getByRole("button", { name: "Добавить" }).click();
  await expect(page.locator(".docs-row", { hasText: "example.org/wind" })).toContainText("Без файла");
  await expect(page.getByRole("link", { name: LETTER, exact: true })).toBeVisible();
  await page.getByRole("searchbox", { name: "Найти документ" }).fill("anchor");
  await expect(page.getByRole("link", { name: CATALOGUE, exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: LETTER, exact: true })).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Найти документ" }).fill("");
  // the files of the sample have no card until «Создать»
  await expandCare(page);
  const top = page.locator(".docs-task", { hasText: "без карточки" });
  await expect(top).toBeVisible();
  const create = top.getByRole("button", { name: "Создать" });
  const add = page.getByRole("button", { name: "Добавить", exact: true });
  await expect(create).toHaveCSS("width", "168px");
  await expect(add).toHaveCSS("width", "168px");
  expect((await create.boundingBox())?.x).toBe((await add.boundingBox())?.x);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(top.locator(".docs-task__label")).toHaveCSS("white-space", "nowrap");
  await create.click();
  await expect(top).toHaveCount(0);
});

test("care buttons share a column until a phone needs the empty menu space", async ({ page }) => {
  await page.route("**/api/v1/documents/care", (route) =>
    route.fulfill({
      json: {
        lines: [
          { code: "no_card", count: 1 },
          { code: "duplicates", count: 1 },
        ],
        filters: { drafts: 0, proposals: 0, copy: 0, removed: 0 },
        checked_at: null,
        partial: false,
        due: false,
        jobs: [],
      },
    }),
  );
  await page.goto("./documents");
  const care = page.locator(".docs-care");
  const create = care.getByRole("button", { name: "Создать" });
  const see = care.getByRole("button", { name: "Посмотреть" });
  const right = (el: Element) => el.getBoundingClientRect().right;
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(create).toBeVisible();
    await expect(see).toBeVisible();
    expect(await see.evaluate(right)).toBe(await create.evaluate(right));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await see.evaluate(right)).toBe(await care.evaluate(right));
});
