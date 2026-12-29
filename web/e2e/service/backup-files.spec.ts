// lit-10b: only a tick on «С файлами» adds the bytes of a file kept in place to the snapshot.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addByPath, filesFolder } from "./documents";

const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );

test("«С файлами» and «Сделать бэкап» on the page of the crystal", async ({ page }) => {
  // amemo keeps a copy of the bytes of a file under the temporary folder
  const file = join(filesFolder("backup"), "facade-load.pdf");
  writeFileSync(file, pdf(`Facade wind load, calculation sheet ${Date.now().toString(36)}`));
  await page.goto("./documents");
  await addByPath(page, file);

  await page.goto("./base");
  await page.getByRole("button", { name: "Бэкапы", exact: true }).click();
  await expect(page.getByText(/^Файлов вне бэкапа:/)).toBeVisible();
  const files = page.getByRole("checkbox", { name: "С файлами" });
  await expect(files).not.toBeChecked();
  await page.getByText("С файлами", { exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "С файлами" })).toBeChecked();
  await expect(page.getByText("В бэкапе есть текст документов.")).toBeVisible();
  const made = page.waitForResponse((r) => r.url().endsWith("/backups/snapshot") && r.ok());
  await page.getByRole("button", { name: "Сделать бэкап" }).click();
  const answer = await (await made).json();
  expect(answer.carried).toBeGreaterThanOrEqual(1);
  expect(answer.outside_files).toBe(0);
  // the next snapshot requires its own consent
  await page.goto("./base");
  await page.getByRole("button", { name: "Бэкапы", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "С файлами" })).not.toBeChecked();
});
