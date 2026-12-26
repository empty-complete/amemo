// lit-8: files without a path. «Выбрать» in a browser gives bytes: amemo looks for the file on the disk and, not
// finding it, holds the bytes («Без места»). «Указать папку» binds a held file found there, «Сохранить» puts one into
// «Загрузки», «Удалить» erases the held bytes after its question. Nothing goes to the store of copies.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

const bytes = () => Buffer.from(`${PDF}%${randomUUID()}\n`);

async function choose(page: Page, name: string, buffer: Buffer) {
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Выбрать", exact: true }).click();
  await (await picker).setFiles({ name, mimeType: "application/pdf", buffer });
}

// a chosen file gets a card at once: the row reads its label, the file name without the extension (5.5)
const row = (page: Page, name: string) =>
  page
    .locator(".docs-row")
    .filter({ has: page.locator(".docs-row__label").getByText(name.replace(/\.pdf$/, ""), { exact: true }) });

test("a chosen file is held until a place is known; «Указать папку», «Сохранить» and «Удалить»", async ({
  page,
}) => {
  const state = process.env.AMEMO_E2E_STATE;
  if (!state) throw new Error("AMEMO_E2E_STATE is not set by playwright.service.config.ts");
  const docs = join(dirname(state), "docs");
  await page.goto("./documents");

  // «Удалить»: the question, then the held bytes are gone
  await choose(page, "черновик.pdf", bytes());
  await expect(row(page, "черновик.pdf")).toContainText("Без места");
  const held = page.getByRole("region", { name: "Где лежат файлы?" });
  await expect(held).toBeVisible();
  await row(page, "черновик.pdf").getByRole("button", { name: "Удалить" }).first().click();
  await expect(row(page, "черновик.pdf")).toContainText("Удалить 1 файл?");
  await row(page, "черновик.pdf").getByRole("button", { name: "Удалить" }).last().click();
  await expect(row(page, "черновик.pdf")).not.toContainText("Без места");

  // «Указать папку»: the same bytes lie in a folder the person names
  const found = bytes();
  await choose(page, "протокол.pdf", found);
  await expect(row(page, "протокол.pdf")).toContainText("Без места");
  const folder = join(docs, `протоколы-${randomUUID().slice(0, 8)}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "протокол.pdf"), found);
  await held.getByRole("button", { name: "Указать папку" }).click();
  await held.getByLabel("Путь").fill(folder);
  await held.getByRole("button", { name: "Указать папку" }).last().click();
  await expect(row(page, "протокол.pdf")).toContainText("На месте");

  // «Сохранить»: into «Загрузки» of the documents folder
  await choose(page, "акт.pdf", bytes());
  await expect(row(page, "акт.pdf")).toContainText("Без места");
  await held.getByRole("button", { name: "Сохранить" }).click();
  await expect(row(page, "акт.pdf")).toContainText("На месте");
  await expect(held).toHaveCount(0);
});
