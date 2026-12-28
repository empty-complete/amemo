// lit-20: «Заполнить Каталистом» of a document against the real service. The line before «Спросить» comes from the
// service (no model); the answer of «Спросить» is given inside the browser, so no page goes to a model provider (П11.5).
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addByPath, filesFolder, openDocument } from "./documents";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

test("«Каталист» says the first pages go to the model and sends them only on «Спросить»", async ({
  page,
}) => {
  const asked: unknown[] = [];
  await page.route("**/api/v1/documents/fill", async (route) => {
    const body = route.request().postDataJSON() as { cards: string[]; ask?: boolean };
    if (!body.ask) return route.continue();
    asked.push(body);
    return route.fulfill({ json: { written: ["publisher"], proposal: null } });
  });
  const name = `fill-${randomUUID().slice(0, 6)}`;
  const file = join(filesFolder("fill"), `${name}.pdf`);
  writeFileSync(file, Buffer.from(`${PDF}%${randomUUID()}\n`));
  await page.goto("./documents");
  await addByPath(page, file);
  await openDocument(page, name);

  await page.locator(".rec__tools").getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Заполнить Каталистом" }).click();
  const dialog = page.getByRole("dialog", { name: "Каталист" });
  await expect(dialog.getByText("Первые страницы уйдут модели.")).toBeVisible();
  expect(asked).toEqual([]);
  await dialog.getByRole("button", { name: "Спросить" }).click();
  await expect(dialog).toHaveCount(0);
  expect(asked).toHaveLength(1);
});
