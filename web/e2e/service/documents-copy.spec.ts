import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addByPath, filesFolder, openDocument, openFile } from "./documents";

const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );

test("«Хранить копию» and «Убрать копию» on the page of a file", async ({ page }) => {
  // a folder that counts: «Убрать копию» takes the copy away only while the file lies at such a place
  const file = join(filesFolder("copy"), "glazing-test.pdf");
  // a title of its own on each run: the row shows the card, named by the largest text of page 1 (lit-20)
  const title = `Glazing unit test report ${randomUUID().slice(0, 6)}`;
  writeFileSync(file, pdf(title));
  await page.goto("./documents");
  await addByPath(page, file);
  await openDocument(page, title);
  await openFile(page, "glazing-test.pdf");
  const block = page.getByRole("region", { name: "Файл" });
  await page.locator(".rec__tools").getByRole("button", { name: "Ещё" }).click();
  const kept = page.waitForResponse(
    (r) => r.url().endsWith("/copy") && r.request().method() === "POST" && r.ok(),
  );
  await page.getByRole("menuitem", { name: "Хранить копию" }).click();
  expect((await (await kept).json()).state).toBe("copy");
  await expect(block.getByText("Копия сохранена.")).toBeVisible();
  await expect(block.locator(".rec__from")).toHaveAttribute("data-state", "copy");
  const dropped = page.waitForResponse((r) => r.url().endsWith("/copy") && r.request().method() === "DELETE");
  await page.locator(".rec__tools").getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("menuitem", { name: "Убрать копию" }).click();
  expect((await dropped).ok()).toBe(true);
  await expect(block.locator(".rec__from")).toHaveAttribute("data-state", "in_place");
});
