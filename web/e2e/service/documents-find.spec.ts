// lit-9: a file that moved. Its page shows «Не найден» with «Указать» and «Найти»; «Указать» with a file of other
// bytes answers «Это другой файл.», «Найти» with the folder it moved to binds it: «Найдено 1 из 1». «Проверить файлы»
// under «Ещё» answers «Не найдено: … · Изменилось: …».
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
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

test("a moved file: «Указать» refuses another file, «Найти» binds it; «Проверить файлы»", async ({
  page,
}) => {
  const root = mkdtempSync(join(tmpdir(), "amemo-moved-"));
  const name = `survey-${randomUUID().slice(0, 8)}`;
  mkdirSync(join(root, "old"));
  const file = join(root, "old", `${name}.pdf`);
  writeFileSync(file, pdf(`Survey ${name}`));
  await page.goto("./documents");
  await page.getByLabel("Путь").fill(file);
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Добавлено: 1")).toBeVisible();
  // it moves far away, under another name: the search on opening does not reach it
  mkdirSync(join(root, "far", "deep"), { recursive: true });
  renameSync(file, join(root, "far", "deep", `${name}-moved.pdf`));
  renameSync(join(root, "old"), join(root, "gone"));
  // the card is named by the largest text of its first page (lit-20)
  await page.getByRole("link", { name: `Survey ${name}`, exact: true }).click();
  const block = page.getByRole("region", { name: "Файл" });
  await expect(block.getByText("Не найден")).toBeVisible();

  const other = join(root, "other.pdf");
  writeFileSync(other, pdf("Another survey"));
  await block.getByRole("button", { name: "Указать" }).first().click();
  await block.getByLabel("Путь").fill(other);
  await block.getByRole("button", { name: "Указать" }).last().click();
  await expect(block.getByText("Это другой файл.")).toBeVisible();

  await block.getByRole("button", { name: "Найти" }).first().click();
  await block.getByLabel("Путь").fill(join(root, "far"));
  await block.getByRole("button", { name: "Найти" }).last().click();
  await expect(block.getByText(/^Найдено 1 из \d+$/)).toBeVisible();

  await page.goto("./documents");
  await page.locator(".docs-page__head").getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("button", { name: "Проверить файлы" }).click();
  await expect(page.getByText(/^Не найдено: \d+ · Изменилось: \d+$/)).toBeVisible();
});
