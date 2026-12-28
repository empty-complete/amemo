// lit-6: «Документы» and «Добавить» against the real service. A browser without the app adds a file by its path; the
// desktop app (its bridge stood in for by the page) adds by a ticket of its dialog and shows the file in its folder.
// Nothing is copied: the file stays where it lies.
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addByPath, docRow, filesFolder, openDocument, openFile } from "./documents";

const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );

/** A ticket as the desktop app writes it (desktop/src-tauri/src/main.rs, write_add_ticket); a UUIDv7. */
function ticket(paths: string[]): string {
  const state = process.env.AMEMO_E2E_STATE;
  if (!state) throw new Error("AMEMO_E2E_STATE is not set by playwright.service.config.ts");
  const id = `0193b7c2-5e1a-7${randomUUID().slice(15)}`.replace(/^(.{19})./, "$1a");
  mkdirSync(join(state, "document-add"), { recursive: true });
  writeFileSync(join(state, "document-add", `${id}.ready`), JSON.stringify({ kind: "files", paths }));
  return id;
}

test("a person adds a file by its path and allows agents to read it from «⋯»", async ({ page }) => {
  const folder = filesFolder("elsewhere");
  const file = join(folder, "field-journal.pdf");
  writeFileSync(file, pdf("Field journal of station MS-1"));
  await page.goto("./documents");
  await expect(page.getByRole("heading", { name: "Документы" })).toBeVisible();
  await addByPath(page, file);
  // the row shows the card (lit-15); without PDF properties its title is the largest text of the first page (lit-20)
  await expect(docRow(page, "Field journal of station MS-1")).toBeVisible();
  await openDocument(page, "Field journal of station MS-1");
  await openFile(page, "field-journal.pdf");
  const block = page.getByRole("region", { name: "Файл", exact: true });
  await expect(block).toBeVisible();
  await page.locator(".rec__tools").getByRole("button", { name: "Ещё" }).click();
  const agents = page.getByRole("menuitem", { name: "Для агентов" });
  await expect(agents.locator("svg")).toHaveCount(0);
  const updated = page.waitForResponse(
    (r) => r.url().endsWith("/agents") && r.request().method() === "PUT" && r.ok(),
  );
  await page.getByRole("menuitem", { name: "Для агентов" }).click();
  await updated;
  await expect(async () => {
    if (await agents.isVisible()) await page.keyboard.press("Escape");
    await page.locator(".rec__tools").getByRole("button", { name: "Ещё" }).click();
    await expect(agents.locator("svg")).toHaveCount(1, { timeout: 500 });
  }).toPass();
  await page.keyboard.press("Escape");
  const popup = page.waitForEvent("popup");
  await block.getByRole("link", { name: "Открыть" }).click();
  await (await popup).close();
});

test("the desktop app adds by a ticket of its dialog and shows the file in its folder", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "amemo-app-"));
  const file = join(folder, "calibration.pdf");
  writeFileSync(file, pdf("Calibration of sensor T-1"));
  await page.exposeFunction("amemoTicket", () => ticket([file]));
  await page.addInitScript(() => {
    const calls: unknown[] = [];
    Object.assign(window, {
      amemoCalls: calls,
      __TAURI__: {
        core: {
          invoke: async (cmd: string, args: unknown) => {
            calls.push([cmd, args]);
            if (cmd === "pick_documents")
              return (window as unknown as { amemoTicket: () => string }).amemoTicket();
            return null;
          },
        },
      },
    });
  });
  await page.goto("./documents");
  await expect(page.getByLabel("Путь")).toHaveCount(0);
  // a DOI typed into the field of the app is a card without a file (5.6); the empty field opens the dialog again
  await page.getByLabel("DOI, ISBN").fill("10.1234/sensor.t1");
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(docRow(page, "10.1234/sensor.t1")).toBeVisible();
  await expect(page.getByLabel("DOI, ISBN")).toHaveValue("");
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Добавлено: 1")).toBeVisible();
  await openDocument(page, "Calibration of sensor T-1");
  await openFile(page, "calibration.pdf");
  const block = page.getByRole("region", { name: "Файл", exact: true });
  await block.getByRole("button", { name: "В папке" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { amemoCalls: [string][] }).amemoCalls.map((c) => c[0])),
    )
    .toContain("show_document");
});
