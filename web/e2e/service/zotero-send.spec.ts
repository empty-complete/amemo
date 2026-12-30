import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { addByPath, chooseRow, filesFolder, readZotero } from "./documents";
import { fakeZotero } from "./fake-zotero";

const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );

async function addDocument(page: Page, name: string) {
  const file = join(filesFolder("send"), `${name}.pdf`);
  writeFileSync(file, pdf(`Report ${name}`));
  await page.goto("./documents");
  await addByPath(page, file);
}

async function sendWindow(page: Page, name: string) {
  await page.goto("./documents");
  await page.locator(".docs-row").filter({ hasText: name }).getByRole("link").first().click();
  await page.locator(".rec__tools").getByRole("button", { name: "Ещё", exact: true }).click();
  await page.getByRole("menuitem", { name: "Отправить в Zotero" }).click();
  return page.getByRole("dialog", { name: "Отправить в Zotero" });
}

test.describe("a one-time permission", () => {
  fakeZotero(["--window", "allow"]);

  test("creates the items; the files wait, and «Ссылками» answers them", async ({ page }) => {
    const name = `send-once-${Date.now()}`;
    await addDocument(page, name);
    await readZotero(page);
    const dialog = await sendWindow(page, name);
    await expect(dialog.getByRole("button", { name: "Отправить 1" })).toBeVisible({ timeout: 30_000 });
    // «Файлы» is chosen before anything is written
    await dialog.getByText("Без файлов", { exact: true }).click();
    await dialog.getByText("С файлами", { exact: true }).click();
    await dialog.getByRole("button", { name: "Отправить 1" }).click();
    const result = dialog.getByRole("status");
    await expect(result.getByText(/^Создано: \d+\.$/)).toBeVisible({ timeout: 30_000 });
    await expect(result.getByText(/^Файлы не переданы: \d+\.$/)).toBeVisible();
    await expect(result.getByRole("button", { name: "Передать файлы" })).toHaveCount(0);
    await expect(result.getByRole("button", { name: "Без файлов" })).toBeVisible();
    // no Windows path here: the files stay counted as not linked, the count of files not sent ends
    await dialog.getByRole("status").getByRole("button", { name: "Ссылками" }).click();
    await expect(result.getByText(/^Файлы не переданы/)).toHaveCount(0);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
  });
});

test.describe("a remembered permission", () => {
  fakeZotero(["--window", "always", "--wrong-md5"]);

  test("a file that did not go has «Передать файлы», and «Без файлов» lets it be", async ({ page }) => {
    const name = `send-always-${Date.now()}`;
    await addDocument(page, name);
    await readZotero(page);
    const dialog = await sendWindow(page, name);
    await dialog.getByText("С файлами", { exact: true }).click();
    await dialog.getByRole("button", { name: "Отправить 1" }).click();
    const result = dialog.getByRole("status");
    await expect(result.getByText(/^Файлы не переданы: \d+\.$/)).toBeVisible({ timeout: 30_000 });
    // the window is closed and opened again: the file still waits there with its «Передать файлы»
    await dialog.getByRole("button", { name: "Закрыть" }).click();
    await sendWindow(page, name);
    await expect(dialog.getByText(/^Файлы не переданы: \d+\.$/)).toBeVisible();
    await dialog.getByRole("button", { name: "Передать файлы" }).click();
    await expect(result.getByText(/^Файлы не переданы: \d+\.$/)).toBeVisible({ timeout: 30_000 });
    await expect(result.getByRole("button", { name: "Передать файлы" })).toBeVisible();
    await dialog.getByRole("status").getByRole("button", { name: "Без файлов" }).click();
    await expect(result.getByText(/^Файлы не переданы/)).toHaveCount(0);
  });
});

test.describe("the chosen rows and the card", () => {
  fakeZotero(["--window", "allow"]);

  test("the selection sends only the chosen card and no files", async ({ page }) => {
    const name = `send-bar-${Date.now()}`;
    await addDocument(page, name);
    await readZotero(page);
    await page.goto("./documents");
    await chooseRow(page, `Report ${name}`);
    await page.locator(".docs-select").getByRole("button", { name: "Ещё" }).click();
    await page.getByRole("menuitem", { name: "Отправить в Zotero…" }).click();
    const dialog = page.getByRole("dialog", { name: "Отправить 1 карточку в Zotero?" });
    const sending = page.waitForRequest("**/api/v1/zotero/send");
    await dialog.getByRole("button", { name: "Отправить", exact: true }).click();
    const body = (await sending).postDataJSON();
    expect(body.records).toHaveLength(1);
    expect(body.files).toBe("none");
    await expect(page.getByText("Отправлено в Zotero")).toBeVisible({ timeout: 30_000 });
  });

  test("«Отправить в Zotero» of a document sends this one", async ({ page }) => {
    const name = `send-card-${Date.now()}`;
    await addDocument(page, name);
    await readZotero(page);
    await page.goto("./documents");
    await page.locator(".docs-row").filter({ hasText: name }).getByRole("link").first().click();
    await page.locator(".rec__tools").getByRole("button", { name: "Ещё", exact: true }).click();
    await page.getByRole("menuitem", { name: "Отправить в Zotero" }).click();
    const dialog = page.getByRole("dialog", { name: "Отправить в Zotero" });
    await expect(dialog.getByRole("button", { name: "Отправить 1" })).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole("button", { name: "Отмена" }).click();
    await expect(dialog).toHaveCount(0);
  });
});
