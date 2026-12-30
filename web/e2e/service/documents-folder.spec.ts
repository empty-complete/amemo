// A manual stop finishes a folder and offers undo for its new cards.
// The desktop dialog is stood in for by the page's bridge: it writes
// a ticket of kind "folder" as the app does (desktop/src-tauri/src/main.rs, write_add_ticket).
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

function folderTicket(folder: string): string {
  const state = process.env.AMEMO_E2E_STATE;
  if (!state) throw new Error("AMEMO_E2E_STATE is not set by playwright.service.config.ts");
  const id = `0193b7c2-5e1a-7${randomUUID().slice(15)}`;
  mkdirSync(join(state, "document-add"), { recursive: true });
  writeFileSync(
    join(state, "document-add", `${id}.ready`),
    JSON.stringify({ kind: "folder", paths: [folder] }),
  );
  return id;
}

test("«Папка» is one job: «Остановить» finishes the folder with undo", async ({ page }) => {
  test.setTimeout(120_000);
  const folder = mkdtempSync(join(tmpdir(), "amemo-folder-"));
  const total = 400;
  for (let i = 0; i < total; i++) {
    const sub = join(folder, `year-${i % 4}`);
    mkdirSync(sub, { recursive: true });
    // the same bytes would be one document: each file differs by its trailer comment
    writeFileSync(join(sub, `${i}.pdf`), Buffer.concat([PDF, Buffer.from(`%${i}\n`)]));
  }
  await page.exposeFunction("amemoTicket", () => folderTicket(folder));
  await page.addInitScript(() => {
    Object.assign(window, {
      __TAURI__: {
        core: {
          invoke: async (cmd: string) =>
            cmd === "pick_documents"
              ? (window as unknown as { amemoTicket: () => string }).amemoTicket()
              : null,
        },
      },
    });
  });
  await page.goto("./documents");
  await page.getByRole("button", { name: "Добавить" }).click();
  await page.getByRole("menuitem", { name: "Папку…" }).click();
  const bar = page.locator(".job-bar");
  await expect(bar.getByRole("progressbar")).toHaveCSS("appearance", "none");
  await expect(bar.getByRole("progressbar")).toHaveCSS("height", "8px");
  await expect(bar).toContainText(/[1-9]\d* из /);
  await bar.getByRole("button", { name: "Остановить" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Отменить" })).toBeVisible();
  const jobs = await (await page.request.get("/api/v1/documents/jobs")).json();
  expect(jobs.items[0]).toMatchObject({ kind: "folder", state: "stopped", total, failed: 0 });
  expect(jobs.items[0].added).toBeGreaterThan(0);
  expect(jobs.items[0].added).toBeLessThan(total);
});
