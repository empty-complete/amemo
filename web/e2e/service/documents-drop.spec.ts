// lit-8: files without a path. «Выбрать» in a browser gives bytes: amemo looks for the file on the disk and, not
// finding it, holds the bytes («Без папки»). «Указать папку» binds a held file found there, «Сохранить» puts one into
// «Загрузки», «Удалить» erases the held bytes after its question. Nothing goes to the store of copies.
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { docRow, expandCare } from "./documents";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

const bytes = () => Buffer.from(`${PDF}%${randomUUID()}\n`);

async function choose(page: Page, name: string, buffer: Buffer) {
  const picker = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Добавить" }).click();
  await page.getByRole("menuitem", { name: "Файлы…" }).click();
  await (await picker).setFiles({ name, mimeType: "application/pdf", buffer });
}

// a chosen file gets a card at once: the row reads its label, the file name without the extension (5.5)
const row = (page: Page, name: string) => docRow(page, name.replace(/\.pdf$/, ""));

test("a chosen file is held until a place is known; «Указать папку», «Сохранить» and «Удалить»", async ({
  page,
}) => {
  const state = process.env.AMEMO_E2E_STATE;
  if (!state) throw new Error("AMEMO_E2E_STATE is not set by playwright.service.config.ts");
  const docs = join(dirname(state), "docs");
  await page.goto("./documents");

  // «Удалить»: the question, then the held bytes are gone. The line may stay for another file: the documents of the
  // sample lie in a temporary folder, so the background work holds them too, and a file records quote is never erased
  const draft = `черновик-${randomUUID().slice(0, 6)}.pdf`;
  await choose(page, draft, bytes());
  await expect(row(page, draft)).toContainText("Без папки");
  const held = page.locator(".docs-task", { hasText: "без папки" });
  await expandCare(page);
  await held.getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("menuitem", { name: "Удалить…" }).click();
  const question = page.getByRole("alertdialog");
  await expect(question).toContainText(draft);
  await question.getByRole("button", { name: "Удалить" }).click();
  await expect(row(page, draft)).not.toContainText("Без папки");

  // «Указать папку»: the same bytes lie in a folder the person names
  const found = bytes();
  await choose(page, "протокол.pdf", found);
  await expect(row(page, "протокол.pdf")).toContainText("Без папки");
  const folder = join(docs, `протоколы-${randomUUID().slice(0, 8)}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "протокол.pdf"), found);
  await expandCare(page);
  await held.getByRole("button", { name: "Указать папку" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Путь").fill(folder);
  await dialog.getByRole("button", { name: "Найти" }).click();
  await expect(row(page, "протокол.pdf")).not.toContainText("Без папки");

  // «Сохранить»: into «Загрузки» of the documents folder
  await choose(page, "акт.pdf", bytes());
  await expect(row(page, "акт.pdf")).toContainText("Без папки");
  await expandCare(page);
  await held.getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("menuitem", { name: "Сохранить в amemo" }).click();
  await expect(row(page, "акт.pdf")).not.toContainText("Без папки");
});
