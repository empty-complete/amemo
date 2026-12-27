// Zotero's files against the real service and the fake local Zotero on Zotero's own port (literature, lit-35): after
// a reading, the card of a document reads its own file by «Открыть»; «Прочитать файлы» starts the work zotero_files
// for the rest, its count goes to the page «Документы», and the block «Файл» of a document from Zotero has «В Zotero»
// (zotero://select of its item). The text stays in Zotero.
// The file sorts after zotero-read.spec.ts (one worker, files in name order): that one needs a library never read.
import { expect, type Page, test } from "@playwright/test";
import { fakeZotero } from "./fake-zotero";

fakeZotero();

async function section(page: Page) {
  await page.goto("./settings");
  await page
    .getByRole("navigation", { name: "Разделы настроек" })
    .getByRole("button", { name: "Zotero", exact: true })
    .click();
  return page.locator(".zotero");
}

type Job = { kind: string; state: string; total: number | null; done: number; failed: number };

test("the files of Zotero are read by one press and the file block opens the item in Zotero", async ({
  page,
}) => {
  const zotero = await section(page);
  const toggle = zotero.getByRole("switch", { name: "Zotero" });
  if (!(await toggle.isChecked())) await toggle.click();
  const whole = zotero.getByText("Вся библиотека", { exact: true });
  await expect(whole).toBeVisible();
  const box = zotero.getByRole("checkbox", { name: "Вся библиотека" });
  if (!(await box.isChecked())) await whole.click();
  // a first reading or a refresh: either way the cards are there before the files
  await zotero.getByRole("button", { name: /^(Прочитать|Обновить)$/ }).click();
  await expect(zotero.getByRole("status")).toBeVisible({ timeout: 30_000 });

  const list = (await (await page.request.get("/api/v1/records?kind=document&limit=100")).json()) as {
    items: { ref: string; label: string }[];
  };
  const report = list.items.find((r) => r.label.startsWith("Отчёт об испытаниях"));
  expect(report).toBeTruthy();

  // the file of one card, before the files of the library: the press reads it, then the usual block has its link
  await page.goto(`./atom/${report?.ref ?? ""}`);
  const unread = page.locator(".file-block");
  await expect(unread.getByRole("link", { name: "В Zotero" })).toBeVisible();
  const popup = page.waitForEvent("popup");
  await unread.getByRole("button", { name: "Открыть", exact: true }).click();
  await expect(unread.getByRole("link", { name: "Открыть", exact: true })).toBeVisible({ timeout: 30_000 });
  await (await popup).close();

  await (await section(page)).getByRole("button", { name: "Прочитать файлы", exact: true }).click();
  await expect
    .poll(
      async () => {
        const jobs = (await (await page.request.get("/api/v1/documents/jobs")).json()) as { items: Job[] };
        return jobs.items.find((j) => j.kind === "zotero_files")?.state;
      },
      { timeout: 60_000 },
    )
    .toBe("done");
  const jobs = (await (await page.request.get("/api/v1/documents/jobs")).json()) as { items: Job[] };
  const job = jobs.items.find((j) => j.kind === "zotero_files");
  expect(job && job.done + job.failed).toBe(job?.total);

  const card = (await (
    await page.request.get(`/api/v1/records/${encodeURIComponent(report?.ref ?? "")}`)
  ).json()) as { sources?: { object?: string; object_kind?: string }[] };
  // a source of the record view names its object by the bare UUID (SourceView), not obj:…
  const file = card.sources?.find((s) => s.object_kind === "file")?.object;
  expect(file).toBeTruthy();
  await page.goto(`./object/${file ?? ""}`);
  const link = page.locator(".file-block").getByRole("link", { name: "В Zotero" });
  await expect(link).toHaveAttribute("href", "zotero://select/library/items/R2S3T4U5");
  // pressed, with the browser kept from opening zotero:// (there is no Zotero to hand it to)
  await link.evaluate((a) => a.addEventListener("click", (e) => e.preventDefault()));
  await page.locator(".file-block").getByRole("link", { name: "В Zotero" }).click();
  await expect(page).toHaveURL(/\/object\//);

  await (await section(page)).getByRole("switch", { name: "Zotero" }).click();
});
