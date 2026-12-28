// lit-26: «Экспорт» of chosen rows of «Документы» against the real service (literature 8.1). The window opens on
// «LaTeX · .bib»; «Сохранить файл» gives the file; «Указать, где лежат файлы» puts the path in; a file remembered in
// a folder is written only by «Обновить», and one edited elsewhere asks «Заменить» or «Сохранить рядом».
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { chooseValue, selectButton } from "../select";
import { addByPath, chooseRow, filesFolder } from "./documents";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

test("«Экспорт»: a file at once, with paths, and a remembered file that is never written over", async ({
  page,
}) => {
  await page.goto("./documents");
  const tag = randomUUID().slice(0, 6);
  const file = join(filesFolder("export"), `export-${tag}.pdf`);
  writeFileSync(file, `${PDF}%${tag}\n`);
  await addByPath(page, file);
  // the app's Check and Radios keep the input under the drawn box: the label is pressed, as a person does
  await chooseRow(page, `export-${tag}`);
  await page.locator(".docs-select").getByRole("button", { name: "Экспорт" }).click();
  const dialog = page.getByRole("dialog", { name: "Экспорт" });
  const format = selectButton(dialog, "Формат");
  await expect(format).toContainText("LaTeX · .bib");
  const audit = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(audit.violations.map((v) => v.id)).toEqual([]);

  // no path until the person switches it on
  let saved = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Сохранить файл" }).click();
  let got = await saved;
  expect(got.suggestedFilename()).toBe("references.bib");
  expect(readFileSync((await got.path()) as string, "utf8")).not.toContain(file);
  await chooseValue(page, format, "ris");
  await expect(format).toContainText("EndNote, Mendeley · .ris");
  const paths = dialog.getByRole("switch", { name: "Указать, где лежат файлы" });
  await paths.check();
  saved = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Сохранить файл" }).click();
  got = await saved;
  expect(got.suggestedFilename()).toBe("references.ris");
  expect(readFileSync((await got.path()) as string, "utf8")).toContain(`L1  - ${file}`);
  await paths.uncheck();

  // a remembered file in a folder: amemo names it; «Обновить» writes it, a hand edit is kept
  const folder = mkdtempSync(join(tmpdir(), "amemo-export-to-"));
  await dialog.getByRole("button", { name: "Обновлять файл в папке…" }).click();
  await dialog.getByLabel("Путь").fill(folder);
  await dialog.getByRole("button", { name: "В папку" }).click();
  const remembered = join(folder, "references.ris");
  await expect(dialog.getByText("references.ris", { exact: true })).toHaveAttribute("data-tip", remembered);
  expect(existsSync(remembered)).toBe(true);
  // the hand edit comes after the first «Обновить» has ended, not into the middle of its write
  const written = page.waitForResponse((r) => r.url().endsWith("/refresh"));
  await dialog.getByRole("button", { name: "Обновить" }).click();
  await written;
  writeFileSync(remembered, `${readFileSync(remembered, "utf8")}N1  - mine\r\n`);
  await dialog.getByRole("button", { name: "Обновить" }).click();
  await expect(dialog.getByText("Файл изменён не amemo.")).toBeVisible();
  await dialog.getByRole("button", { name: "Сохранить рядом" }).click();
  await expect(dialog.getByText("Файл изменён не amemo.")).toHaveCount(0);
  expect(readFileSync(remembered, "utf8")).toContain("N1  - mine");
  expect(existsSync(join(folder, "references-2.ris"))).toBe(true);
  writeFileSync(join(folder, "references-2.ris"), "edited");
  await dialog.getByRole("button", { name: "Обновить" }).click();
  await dialog.getByRole("button", { name: "Заменить" }).click();
  await expect.poll(() => readFileSync(join(folder, "references-2.ris"), "utf8")).toContain("TY  - ");

  // «Экспорт» under «Ещё»: the same window for every card, with the remembered file, no row chosen
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  const head = page.locator(".docs-page__head");
  await head.getByRole("button", { name: "Ещё" }).click();
  await head.getByRole("button", { name: "Экспорт" }).click();
  await expect(dialog.getByText("references-2.ris")).toBeVisible();
});
