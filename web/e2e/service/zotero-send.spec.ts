// «Отправить» in Zotero against the real service and the fake local Zotero on Zotero's own port (literature,
// lit-37): only by a press, «Файлы» chosen beforehand. With a one-time permission the items are created and the files
// wait in «Файлы не переданы» with «Ссылками» and «Без файлов»; with a remembered one a file that did not go has
// «Передать файлы». One press of «Ссылками» or «Без файлов» ends the count, so each run presses one of them. Each run adds its own document, so the second run has a card to create.
import { type ChildProcess, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { addByPath, chooseRow, filesFolder } from "./documents";

const python = process.env.AMEMO_PYTHON ?? "python";

const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );

/** The fake Zotero with these switches, for the tests of one describe block. */
function fakeZotero(args: string[]) {
  let fake: ChildProcess | null = null;
  test.beforeAll(async () => {
    fake = spawn(python, [join(process.cwd(), "..", "tests", "fake_zotero.py"), "--port", "23119", ...args], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise<void>((resolve, reject) => {
      fake?.stdout?.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes("fake Zotero on")) resolve();
      });
      fake?.on("exit", (code) => reject(new Error(`the fake Zotero stopped: ${code}`)));
    });
  });
  test.afterAll(async () => {
    const running = fake;
    if (!running || running.exitCode !== null) return;
    const gone = new Promise((resolve) => running.on("exit", resolve));
    running.kill("SIGINT");
    await gone;
  });
}

async function addDocument(page: Page, name: string) {
  const file = join(filesFolder("send"), `${name}.pdf`);
  writeFileSync(file, pdf(`Report ${name}`));
  await page.goto("./documents");
  await addByPath(page, file);
}

/** The Zotero section switched on, the whole library read; then the window «Отправить в Zotero». */
async function sendWindow(page: Page) {
  await page.goto("./settings");
  await page
    .getByRole("navigation", { name: "Разделы настроек" })
    .getByRole("button", { name: "Zotero", exact: true })
    .click();
  const zotero = page.locator(".zotero");
  const toggle = zotero.getByRole("switch", { name: "Zotero" });
  if (!(await toggle.isChecked())) await toggle.click();
  const whole = zotero.getByText("Вся библиотека", { exact: true });
  await expect(whole).toBeVisible();
  if (!(await zotero.getByRole("checkbox", { name: "Вся библиотека" }).isChecked())) await whole.click();
  await zotero.getByRole("button", { name: /^(Прочитать|Обновить)$/ }).click();
  await expect(zotero.getByRole("status")).toBeVisible({ timeout: 30_000 });
  await zotero.getByRole("button", { name: "Отправить", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Отправить в Zotero" });
  await expect(dialog.getByText(/^Уже есть: \d+$/)).toBeVisible({ timeout: 30_000 });
  return dialog;
}

test.describe("a one-time permission", () => {
  fakeZotero(["--window", "allow"]);

  test("creates the items; the files wait, and «Ссылками» answers them", async ({ page }) => {
    const name = `send-once-${Date.now()}`;
    await addDocument(page, name);
    await (await sendWindow(page)).getByRole("button", { name: "Отмена" }).click();
    // its own card only: a one-time key goes after the first write, so the whole library of the tests would need a
    // window of Zotero for every part, and Zotero gives five a minute
    await page.goto("./documents");
    await chooseRow(page, `Report ${name}`);
    await page.locator(".docs-select").getByRole("button", { name: "Отправить в Zotero" }).click();
    const dialog = page.getByRole("dialog", { name: "Отправить в Zotero" });
    await expect(dialog.getByRole("button", { name: "Создать 1" })).toBeVisible({ timeout: 30_000 });
    // «Файлы» is chosen before anything is written
    await dialog.getByText("Без файлов", { exact: true }).click();
    await dialog.getByText("С файлами", { exact: true }).click();
    await dialog.getByRole("button", { name: "Создать " }).click();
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
    await addDocument(page, `send-always-${Date.now()}`);
    const dialog = await sendWindow(page);
    await dialog.getByText("С файлами", { exact: true }).click();
    await dialog.getByRole("button", { name: "Создать " }).click();
    const result = dialog.getByRole("status");
    await expect(result.getByText(/^Файлы не переданы: \d+\.$/)).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole("status").getByRole("button", { name: "Передать файлы" }).click();
    await expect(result.getByText(/^Файлы не переданы: \d+\.$/)).toBeVisible();
    await dialog.getByRole("status").getByRole("button", { name: "Без файлов" }).click();
    await expect(result.getByText(/^Файлы не переданы/)).toHaveCount(0);
  });
});

test.describe("the chosen rows and the card", () => {
  fakeZotero(["--window", "allow"]);

  test("«Отправить в Zotero» in the bar sends only the chosen card; the row then opens it in Zotero", async ({
    page,
  }) => {
    const name = `send-bar-${Date.now()}`;
    await addDocument(page, name);
    // the switch on and the library read: the button shows only then
    await (await sendWindow(page)).getByRole("button", { name: "Отмена" }).click();
    await page.goto("./documents");
    // the row is named by its card, the largest text of page 1 (lit-20)
    await chooseRow(page, `Report ${name}`);
    await page.locator(".docs-select").getByRole("button", { name: "Отправить в Zotero" }).click();
    const dialog = page.getByRole("dialog", { name: "Отправить в Zotero" });
    // exactly the chosen card: one to create
    await expect(dialog.getByRole("button", { name: "Создать 1" })).toBeVisible({ timeout: 30_000 });
    await dialog.getByText("Без файлов", { exact: true }).click();
    await dialog.getByRole("button", { name: "Создать 1" }).click();
    await expect(dialog.getByRole("status").getByText("Создано: 1.")).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole("button", { name: "Закрыть" }).click();
    await expect(dialog).toHaveCount(0);
    const row = page.locator(".docs-row").filter({ hasText: name });
    await expect(row.getByRole("link", { name: "В Zotero" })).toHaveAttribute(
      "href",
      /^zotero:\/\/select\/library\/items\/[A-Z0-9]{8}$/,
    );
  });

  test("«Отправить в Zotero» on the card sends this card", async ({ page }) => {
    const name = `send-card-${Date.now()}`;
    await addDocument(page, name);
    await (await sendWindow(page)).getByRole("button", { name: "Отмена" }).click();
    await page.goto("./documents");
    await page.locator(".docs-row").filter({ hasText: name }).getByRole("link").first().click();
    await page.locator(".card-page").getByRole("button", { name: "Отправить в Zotero" }).click();
    const dialog = page.getByRole("dialog", { name: "Отправить в Zotero" });
    await expect(dialog.getByRole("button", { name: "Создать 1" })).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole("button", { name: "Отмена" }).click();
    await expect(dialog).toHaveCount(0);
  });
});
