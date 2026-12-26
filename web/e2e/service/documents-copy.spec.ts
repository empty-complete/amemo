// lit-10a: a copy only by a press. On the page of a document «Ещё» → «Хранить копию» keeps the file in amemo («Копия
// сохранена.», the state reads «Копия»); the settings count it and «Убрать копии» shows its count first (lit-10b);
// «Убрать копию» takes it away again when the file still lies at a place that counts.
import { mkdtempSync, writeFileSync } from "node:fs";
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

test("«Хранить копию» and «Убрать копию» on the page of a document", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "amemo-copy-"));
  const file = join(folder, "glazing-test.pdf");
  writeFileSync(file, pdf("Glazing unit test report, thermal resistance"));
  await page.goto("./documents");
  await page.getByLabel("Путь").fill(file);
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Добавлено: 1")).toBeVisible();
  // the row shows the card: its title is the largest text of the first page (lit-20), not the file name
  await page.getByRole("link", { name: "Glazing unit test report, thermal resistance", exact: true }).click();
  const block = page.getByRole("region", { name: "Файл" });
  await block.getByRole("button", { name: "Ещё", exact: true }).click();
  const kept = page.waitForResponse(
    (r) => r.url().endsWith("/copy") && r.request().method() === "POST" && r.ok(),
  );
  await block.getByRole("button", { name: "Хранить копию" }).click();
  expect((await (await kept).json()).state).toBe("copy");
  await expect(block.getByText("Копия сохранена.")).toBeVisible();
  await expect(block.getByText("Копия", { exact: true })).toBeVisible();
  // the settings count the copy; «Убрать копии» first says how many go and how many exist nowhere else
  await page
    .getByRole("navigation", { name: "Разделы" })
    .getByRole("button", { name: /Профиль$/ })
    .click();
  const settings = page.getByRole("dialog", { name: "Настройки" });
  await settings.getByRole("button", { name: "Документы и поиск", exact: true }).press("Enter");
  await expect(settings.getByText(/^Копии: 1 файл/)).toBeVisible();
  await settings.getByRole("button", { name: "Убрать копии" }).click();
  await expect(settings.getByText(/^Уберём \d+\.$/)).toBeVisible();
  await page.keyboard.press("Escape");
  const dropped = page.waitForResponse((r) => r.url().endsWith("/copy") && r.request().method() === "DELETE");
  await block.getByRole("button", { name: "Убрать копию" }).click();
  const answer = await dropped;
  // the service may treat the test's temporary folder as one that does not count: then the refusal is the plain line
  if (answer.ok()) await expect(block.getByText("На месте", { exact: true })).toBeVisible();
  else await expect(block.getByText("Больше нигде нет.")).toBeVisible();
});
