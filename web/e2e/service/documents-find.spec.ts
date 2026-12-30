// lit-9: a file that moved. «Указать файл» opens the path field; «Указать» with a file of other
// bytes answers «Это другой файл», and «Ещё файл» adds that file to the card. «Найти» with the folder
// it moved to binds it: «Найдено 1 из 1». «Проверить файлы» under «Ещё» checks the files.
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addByPath, filesFolder, openDocument, openFile } from "./documents";

const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );

test("a moved file: «Указать» refuses another file, «Найти» binds it; «Проверить файлы»", async ({
  page,
}) => {
  // outside the temporary folder: there amemo holds the bytes, and a file whose bytes it holds is never «Не найден»
  const root = filesFolder("moved");
  const name = `survey-${randomUUID().slice(0, 8)}`;
  mkdirSync(join(root, "old"));
  const file = join(root, "old", `${name}.pdf`);
  writeFileSync(file, pdf(`Survey ${name}`));
  await page.goto("./documents");
  await addByPath(page, file);
  // it moves far away, under another name: the search on opening does not reach it
  mkdirSync(join(root, "far", "deep"), { recursive: true });
  renameSync(file, join(root, "far", "deep", `${name}-moved.pdf`));
  renameSync(join(root, "old"), join(root, "gone"));
  // the card is named by the largest text of its first page (lit-20)
  await openDocument(page, `Survey ${name}`);
  // the line of the file on the page of its document says it, and its own page has the ways to find it
  await expect(page.locator(".rec__sources").getByText("Не найден", { exact: true })).toBeVisible();
  const card = page.url();
  const ref = decodeURIComponent(new URL(card).pathname).split("/").at(-1);
  await openFile(page, `${name}.pdf`);
  const block = page.getByRole("region", { name: "Файл" });
  await expect(block.getByText("Файл не найден", { exact: true })).toBeVisible();
  await block.getByRole("button", { name: "Указать файл" }).click();

  // in a folder of its own: a folder with a known file is searched on opening, and root holds the moved one
  const other = join(filesFolder("other"), "other.pdf");
  writeFileSync(other, pdf("Another survey"));
  await block.getByLabel("Путь").fill(other);
  await block.getByRole("button", { name: "Указать", exact: true }).click();
  await expect(block.getByText("Это другой файл", { exact: true })).toBeVisible();
  const refreshed = page.waitForResponse(
    (r) => r.ok() && decodeURIComponent(new URL(r.url()).pathname) === `/api/v1/records/${ref}`,
  );
  await block.getByRole("button", { name: "Ещё файл" }).click();
  await refreshed;
  await expect(block.getByRole("status")).toHaveText("Добавлен «other.pdf»");
  await expect(block.getByText("Это другой файл", { exact: true })).toHaveCount(0);

  // The page still belongs to the missing original.
  await expect(block.getByRole("button", { name: `${name}.pdf`, exact: true })).toBeVisible();
  await expect(block.getByText("Файл не найден", { exact: true })).toBeVisible();
  await expect(block.getByRole("button", { name: "Указать файл" })).toBeVisible();
  await block.getByRole("button", { name: "Найти" }).click();
  await block.getByLabel("Путь").fill(join(root, "far"));
  await block.getByRole("button", { name: "Найти" }).click();
  await expect(block.getByText(/^Найдено 1 из \d+$/)).toBeVisible();

  await page.goto(card);
  const sources = page.locator(".rec__sources");
  await expect(sources.getByRole("button", { name: `${name}.pdf`, exact: true })).toBeVisible();
  await expect(sources.getByRole("button", { name: "other.pdf", exact: true })).toBeVisible();

  await page.goto("./documents");
  await page.locator(".docs-page__head").getByRole("button", { name: "Ещё" }).click();
  const checking = page.waitForResponse("**/api/v1/documents/care/look");
  await page.getByRole("menuitem", { name: "Проверить файлы" }).click();
  expect((await checking).ok()).toBe(true);
  await expect(page.getByText("Смотрим…")).toHaveCount(0, { timeout: 30_000 });
});
