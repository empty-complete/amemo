// Settings → Zotero against the real service and the fake local Zotero of the tests on Zotero's own port
// (literature, lit-34a): the switch is off and nothing is asked; on, the collections come, «Прочитать» makes cards
// of the whole library and the result line counts them; «Обновить» (lit-34b) brings nothing new from an unchanged
// library and says so in its three parts; off again, the section is quiet.
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const python = process.env.AMEMO_PYTHON ?? "python";
let fake: ChildProcess | null = null;

test.beforeAll(async () => {
  fake = spawn(python, [join(process.cwd(), "..", "tests", "fake_zotero.py"), "--port", "23119"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    fake?.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("fake Zotero on")) resolve();
    });
    fake?.on("exit", (code) => reject(new Error(`the fake Zotero stopped: ${code}`)));
  });
});

test.afterAll(() => {
  fake?.kill("SIGINT");
});

async function section(page: Page) {
  await page.goto("./settings");
  await page
    .getByRole("navigation", { name: "Разделы настроек" })
    .getByRole("button", { name: "Zotero", exact: true })
    .click();
  return page.locator(".zotero");
}

test("Zotero is read into cards by one press, and nothing is asked while it is off", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/zotero")) asked.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  const zotero = await section(page);
  const toggle = zotero.getByRole("switch", { name: "Zotero" });
  await expect(toggle).not.toBeChecked();
  await expect(zotero.getByText("Коллекции")).toHaveCount(0);

  await toggle.click();
  await expect(zotero.getByText("Фасады", { exact: true })).toBeVisible();
  await expect(zotero.getByText("Reading list", { exact: true })).toBeVisible();
  const read = zotero.getByRole("button", { name: "Прочитать", exact: true });
  await expect(read).toBeDisabled();

  await zotero.getByText("Вся библиотека", { exact: true }).click();
  await expect(zotero.getByText("Фасады", { exact: true })).toHaveCount(0);
  await zotero.getByRole("button", { name: "Прочитать", exact: true }).click();
  // three items with their attachments and one attachment without a parent; the note and the trash are not cards
  await expect(zotero.getByText("Новых: 4", { exact: true })).toBeVisible({ timeout: 30_000 });
  const documents = await (await page.request.get("/api/v1/records?kind=document&limit=50")).json();
  const labels = JSON.stringify(documents);
  expect(labels).toContain("Stone and Glass: A Field Guide");
  expect(labels).not.toContain("Черновик обзора, который убрали");

  await zotero.getByRole("button", { name: "Обновить", exact: true }).click();
  await expect(zotero.getByText("Новых: 0 · Изменено: 0 · Ушло: 0", { exact: true })).toBeVisible({
    timeout: 30_000,
  });

  await toggle.click();
  await expect(zotero.getByText("Вся библиотека", { exact: true })).toHaveCount(0);
  // pick, read, refresh: no other press wrote anything
  expect(asked.filter((a) => a.startsWith("POST")).length).toBe(3);
});
