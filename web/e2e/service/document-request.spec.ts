// lit-16. An agent asks for two files outside the documents folder. Only the one given in New is added.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

test("give a file in New and refuse the other request", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "amemo-request-"));
  const wanted = join(folder, "paper.pdf");
  const other = join(folder, "other.pdf");
  try {
    writeFileSync(wanted, PDF);
    execFileSync(
      process.env.AMEMO_PYTHON ?? "python",
      [resolve("e2e/service/seed-request.py"), wanted, other],
      {
        encoding: "utf8",
      },
    );
    await page.goto("./news");
    const requests = page.locator('[data-question^="file:"]');
    await expect(requests.first()).toBeVisible();
    const group = page.locator('[data-question^="file:g:"]').filter({ hasText: "paper.pdf" });
    if (await group.count()) await group.locator(".need-title").first().click();
    const files = page.locator('[data-question^="file:"]:not([data-group])').filter({ hasText: folder });
    const first = files.filter({ hasText: "paper.pdf" });
    const second = files.filter({ hasText: "other.pdf" });
    await first.getByRole("button", { name: /^Дать,/ }).click();
    await expect(first.getByText("Файл дан")).toBeVisible();
    await second.getByRole("button", { name: /^Отказать,/ }).click();
    await expect(second.getByText("Отказано")).toBeVisible();

    await page.goto("./documents");
    await expect(page.getByRole("link", { name: "paper", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "other", exact: true })).toHaveCount(0);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
