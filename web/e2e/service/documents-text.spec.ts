// lit-11: the text of pages. «Забыть текст» on the page of a document takes its text away for good (the box asks
// first); in the settings «Текст документов: …» shows the stored text and «Очистить» forgets the text of versions no record
// cites that are not the newest.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addByPath, filesFolder, openDocument } from "./documents";

const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );

test("«Забыть текст» on a document and «Очистить» in the settings", async ({ page }) => {
  const folder = filesFolder("text");
  const file = join(folder, "wind-survey.pdf");
  writeFileSync(file, pdf("Wind survey of the site, three winter months"));
  await page.goto("./documents");
  await addByPath(page, file);
  // the card is named by the largest text of its first page (lit-20)
  await openDocument(page, "Wind survey of the site, three winter months");
  const block = page.getByRole("region", { name: "Файл" });
  await block.getByRole("button", { name: "Ещё", exact: true }).click();
  await block.getByRole("button", { name: "Забыть текст" }).click();
  const forgotten = page.waitForResponse((r) => r.url().includes("/forget-text") && r.ok());
  await block.getByRole("button", { name: "Забыть", exact: true }).click();
  expect((await (await forgotten).json()).forgotten).toBeGreaterThanOrEqual(0);

  await page
    .getByRole("navigation", { name: "Разделы" })
    .getByRole("button", { name: /Профиль$/ })
    .click();
  const settings = page.getByRole("dialog", { name: "Настройки" });
  await settings.getByRole("button", { name: "Документы и поиск", exact: true }).press("Enter");
  await expect(settings.getByText(/^Текст документов: /)).toBeVisible();
  const unused = page.waitForResponse((r) => r.url().endsWith("/documents/text/forget-unused") && r.ok());
  await settings.getByRole("button", { name: "Очистить", exact: true }).click();
  await unused;
});
