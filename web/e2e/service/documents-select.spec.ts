import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { addByPath, chooseRow, docRow, filesFolder } from "./documents";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
const bytes = () => Buffer.from(`${PDF}%${randomUUID()}\n`);
const bar = (page: Page) => page.locator(".docs-select");

/** A PDF without text, added by its path from a folder that counts: its card is named by the file name. */
async function addFile(page: Page, name: string) {
  const file = join(filesFolder("select"), name);
  writeFileSync(file, bytes());
  await addByPath(page, file);
}

test("removing a document leaves the file and offers to return its row", async ({ page }) => {
  await page.goto("./documents");
  const name = `spare-${randomUUID().slice(0, 6)}`;
  await addFile(page, `${name}.pdf`);
  await page.setViewportSize({ width: 390, height: 844 });
  const head = page.locator(".docs-page__head");
  await expect(head.locator("h1")).toHaveCSS("white-space", "nowrap");
  const add = head.getByRole("button", { name: "Добавить" });
  await expect(add.locator(".docs-add__plus")).toBeVisible();
  await expect(add.locator(".docs-menu__name")).toBeHidden();
  const row = docRow(page, name);
  await expect(row.locator(".docs-row__meta")).toHaveCSS("display", "flex");
  await expect(row.locator(".uicheck")).toHaveCSS("height", "44px");
  await chooseRow(page, name);
  const clear = bar(page).getByRole("button", { name: "Снять выбор" });
  await expect(clear).toBeVisible();
  const top = await bar(page).locator(".uicheck").boundingBox();
  const cross = await clear.boundingBox();
  if (!top || !cross) throw new Error("Missing selection controls");
  expect(cross.y).toBeLessThan(top.y + top.height);
  expect(cross.x).toBeGreaterThan(top.x + top.width);
  const dataTransfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(["example"], "sample.pdf"));
    return data;
  });
  const docs = page.locator(".docs-page");
  await docs.dispatchEvent("dragover", { dataTransfer });
  await expect(docs.locator(".docs-drop")).toHaveCSS("z-index", "3");
  await docs.dispatchEvent("dragleave", { dataTransfer });
  await bar(page).getByRole("button", { name: "Убрать из списка" }).click();
  await expect(docRow(page, name)).toHaveCount(0);
  await expect(docRow(page, `${name}.pdf`)).toHaveCount(0);
  await page.getByRole("button", { name: "Вернуть", exact: true }).click();
  await expect(docRow(page, name)).toBeVisible();
});

test("«Хранить копию» in the bar keeps a copy of each chosen file", async ({ page }) => {
  await page.goto("./documents");
  const tag = randomUUID().slice(0, 6);
  await addFile(page, `keep-${tag}.pdf`);
  await expect(docRow(page, `keep-${tag}`)).toBeVisible();
  await chooseRow(page, `keep-${tag}`);
  await bar(page).getByRole("button", { name: "Снять выбор" }).click();
  await expect(bar(page)).toHaveCount(0);
  await chooseRow(page, `keep-${tag}`);
  await bar(page).getByRole("button", { name: "Ещё" }).click();
  await page.getByRole("menuitem", { name: "Хранить копию" }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByText("Копии останутся в amemo")).toBeVisible();
});
