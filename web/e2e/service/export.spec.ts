import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { chooseValue, selectButton } from "../select";
import { addByPath, chooseRow, filesFolder } from "./documents";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

test("exporting a selection shares file paths only on request", async ({ page }) => {
  await page.goto("./documents");
  const tag = randomUUID().slice(0, 6);
  const file = join(filesFolder("export"), `export-${tag}.pdf`);
  writeFileSync(file, `${PDF}%${tag}\n`);
  await addByPath(page, file);
  await chooseRow(page, `export-${tag}`);
  const open = async () => {
    await page.locator(".docs-select").getByRole("button", { name: "Ещё" }).click();
    await page.getByRole("menuitem", { name: "Экспорт…" }).click();
  };
  await open();
  const dialog = page.getByRole("dialog", { name: "Экспорт" });
  const format = selectButton(dialog, "Для чего");
  await expect(format).toContainText("LaTeX · .bib");
  const audit = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(audit.violations.map((v) => v.id)).toEqual([]);

  // no path until the person switches it on
  let saved = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Сохранить" }).click();
  let got = await saved;
  expect(got.suggestedFilename()).toBe("documents.bib");
  expect(readFileSync((await got.path()) as string, "utf8")).not.toContain(file);
  await open();
  await chooseValue(page, format, "ris");
  await expect(format).toContainText("EndNote, Mendeley · .ris");
  const paths = dialog.getByRole("switch", { name: "Пути к файлам" });
  await paths.check();
  saved = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Сохранить" }).click();
  got = await saved;
  expect(got.suggestedFilename()).toBe("documents.ris");
  expect(readFileSync((await got.path()) as string, "utf8")).toContain(`L1  - ${file}`);
});
