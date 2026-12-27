// lit-16: a program cited a file by an absolute path outside the documents folder (literature 6.12). «Документы» show
// «Агент просит: paper.pdf» with the full path; «Добавить» adds the file, «Нет» closes the other request, nothing else.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

test("a request of a program is answered with «Добавить» and «Нет»", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "amemo-request-"));
  const wanted = join(folder, "paper.pdf");
  const other = join(folder, "other.pdf");
  writeFileSync(wanted, PDF);
  execFileSync(
    process.env.AMEMO_PYTHON ?? "python",
    [resolve("e2e/service/seed-request.py"), wanted, other],
    {
      encoding: "utf8",
    },
  );
  await page.goto("./documents");
  const line = page.getByRole("region", { name: "Запросы файлов" });
  await expect(line.getByText("Агент просит: paper.pdf")).toBeVisible();
  await expect(line.getByText(wanted)).toBeVisible();

  const first = line.locator(".docs-request__item", { hasText: "paper.pdf" });
  await first.getByRole("button", { name: "Добавить" }).click();
  await expect(line.getByText("Агент просит: paper.pdf")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "paper", exact: true })).toBeVisible();

  await line
    .locator(".docs-request__item", { hasText: "other.pdf" })
    .getByRole("button", { name: "Нет" })
    .click();
  await expect(page.getByRole("region", { name: "Запросы файлов" })).toHaveCount(0);
  rmSync(folder, { recursive: true, force: true });
});
