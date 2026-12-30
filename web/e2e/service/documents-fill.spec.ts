// lit-20: the plan comes from the service. Intercept the request that would send page text to the model.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addByPath, filesFolder, openDocument } from "./documents";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

test("the fill window names the pages and waits for confirmation", async ({ page }) => {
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
  const preview = page.waitForResponse("**/api/v1/documents/fill");
  await page.getByRole("menuitem", { name: "Заполнить Каталистом" }).click();
  const dialog = page.getByRole("dialog", { name: "Заполнить поля" });
  await expect(dialog.getByText("1 карточка. Возьмём первый файл.")).toBeVisible();
  await expect(dialog).toContainText("только доступный текст первых двух страниц и последней");
  await expect(dialog).toContainText("Если номер последней неизвестен, ограничимся первыми двумя.");
  await expect(dialog).toContainText("Файлы без текста на этих страницах пропустим.");
  const response = await preview;
  const { cards } = response.request().postDataJSON() as { cards: string[] };
  expect(cards).toHaveLength(1);
  const { plan } = (await response.json()) as { plan: string };
  expect(plan).toMatch(/^[a-f0-9]{64}$/);
  expect(asked).toEqual([]);
  await dialog.getByRole("button", { name: "Заполнить" }).click();
  await expect(dialog).toHaveCount(0);
  expect(asked).toEqual([{ cards, ask: true, plan }]);
});
