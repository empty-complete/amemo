// lit-10b: the backup from the screen. On the page of the crystal, under «Служебные сведения», the box «С файлами»
// (off by default) and «Сделать бэкап» make a snapshot; the notice «Бэкап без файлов» shows once while a file has no
// copy, «С файлами» in it ticks the same box and «Понятно» closes it. A file added in place has no copy: the notice
// is there, its «С файлами» ticks the box, and the snapshot carries the file.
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
  // not under the temporary folder: amemo keeps a copy of the bytes of a file that lies there, and the notice is
  // about a file without a copy
  const file = join(filesFolder("backup"), "facade-load.pdf");
  writeFileSync(file, pdf(`Facade wind load, calculation sheet ${Date.now().toString(36)}`));
  await page.goto("./documents");
  await addByPath(page, file);

  await page.goto("./base");
  await page.getByRole("button", { name: "Бэкапы", exact: true }).click();
  const notice = page.getByRole("status").filter({ hasText: /^Бэкап без файлов/ });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "С файлами" }).click();
  await expect(notice).toBeHidden();
  await expect(page.getByRole("checkbox", { name: "С файлами" })).toBeChecked();
  await expect(page.getByText("В бэкапе есть текст документов.")).toBeVisible();
  const made = page.waitForResponse((r) => r.url().endsWith("/backups/snapshot") && r.ok());
  await page.getByRole("button", { name: "Сделать бэкап" }).click();
  const answer = await (await made).json();
  expect(answer.carried).toBeGreaterThanOrEqual(1);
  expect(answer.outside_files).toBe(0);
  // closed once, the notice stays away; the box is still there, off again
  await page.goto("./base");
  await page.getByRole("button", { name: "Бэкапы", exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "С файлами" })).not.toBeChecked();
  await expect(page.getByRole("status").filter({ hasText: /^Бэкап без файлов/ })).toHaveCount(0);
  // on another computer (nothing remembered) «Понятно» closes it
  await page.evaluate(() => localStorage.removeItem("amemo.remember.backup-notice"));
  await page.goto("./base");
  await page.getByRole("button", { name: "Бэкапы", exact: true }).click();
  const again = page.getByRole("status").filter({ hasText: /^Бэкап без файлов/ });
  await again.getByRole("button", { name: "Понятно" }).click();
  await expect(again).toHaveCount(0);
});
