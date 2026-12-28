// Files and rows of «Документы» as the browser tests meet them; one place for what every documents test does.
import { mkdirSync, mkdtempSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { chooseValue, selectButton } from "../select";
import { openPlace } from "../settings";

/** A new folder for the files a test adds by their path. Never under the temporary folder: amemo holds the bytes of a
 * file that lies in a temporary folder or in the trash (held.settle, spec 6.3), and its row then reads «Без места»,
 * never «На месте» or «Не найден», and «Хранить копию» or the link of the work behave as for held bytes. */
export function filesFolder(prefix: string): string {
  const root = join(homedir(), "amemo-e2e-files");
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, `${prefix}-`));
}

/** The row whose link has exactly this name: the title of its card (the largest text of the first page of a PDF,
 * lit-20, else the file name without its extension), or the file name of a file without a card. */
export const docRow = (page: Page, name: string) =>
  page.locator(".docs-row").filter({ has: page.getByRole("link", { name, exact: true }) });

/** Opens the document of the row named name. The list is newest first: after a retry of a test whose file gives the
 * same title, the row just added is the first one. */
export async function openDocument(page: Page, name: string) {
  await docRow(page, name).first().getByRole("link", { name, exact: true }).click();
}

/** From the page of a document to the page of its file, where the block «Файл» is: the line of the file opens it beside
 * the text, the name over it leads on. */
export async function openFile(page: Page, name: string | RegExp) {
  const line = page.getByRole("button", { name });
  await line.waitFor();
  const file = page.locator(".beside").getByRole("link", { name });
  // the panel goes along: on the next record it may stand at that file already
  if (!(await file.isVisible())) await line.click();
  await file.click();
  await expect(page).toHaveURL(/\/object\//);
}

/** Puts the row named name into the choice of the bar (on) or takes it out, by its box as a person presses it. */
export async function chooseRow(page: Page, name: string, on = true) {
  const box = docRow(page, name).getByRole("checkbox", { name, exact: true });
  if ((await box.isChecked()) !== on) await docRow(page, name).locator(".uicheck").click();
}

/** «Путь» and «Добавить» on «Документы» (the page is open), for one file. */
export async function addByPath(page: Page, file: string) {
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  await page.getByRole("menuitem", { name: "Папку…" }).click();
  const dialog = page.getByRole("dialog", { name: "Добавить документ" });
  await dialog.getByLabel("Путь").fill(file);
  await dialog.getByRole("button", { name: "Добавить" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Добавлено 1 документ").first()).toBeVisible();
}

export async function expandCare(page: Page) {
  const button = page.locator(".docs-care > button[aria-expanded=false]");
  await page.locator(".docs-care").waitFor({ state: "attached" });
  if (await button.isVisible()) await button.click();
}

export async function readZotero(page: Page, firstRead = false) {
  const section = await openPlace(page, "documents/library");
  const manager = selectButton(section, "Менеджер");
  await expect(manager).toBeVisible();
  if (!(await manager.innerText()).includes("Zotero")) await chooseValue(page, manager, "zotero");
  await expect(section.getByText("Вся библиотека", { exact: true })).toBeVisible();
  const read = section.getByRole("button", { name: /^(Прочитать|Обновить|Повторить)$/ });
  await expect(read).toBeEnabled();
  const started = page.waitForResponse((response) => response.url().includes("/api/v1/zotero/read?files=1"));
  if (firstRead) await section.getByRole("button", { name: "Прочитать" }).click();
  else await read.click();
  const id = (await (await started).json()).job.id;
  await expect
    .poll(
      async () => {
        const { job } = await (await page.request.get("/api/v1/zotero")).json();
        return job?.id === id && job.state;
      },
      { timeout: 30_000 },
    )
    .toBe("done");
  await expect(section.getByRole("button", { name: /^(Обновить|Повторить)$/ })).toBeEnabled();
  return section;
}
