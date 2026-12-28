// Reading the library reads the files next, in the same row. The file block opens its item in Zotero.
// The file sorts after zotero-read.spec.ts (one worker, files in name order): that one needs a library never read.
import { expect, test } from "@playwright/test";
import { selectButton } from "../select";
import { openPlace } from "../settings";
import { readZotero } from "./documents";
import { fakeZotero } from "./fake-zotero";

fakeZotero();

test("the files of Zotero are read by one press and the file block opens the item in Zotero", async ({
  page,
}) => {
  await readZotero(page);

  const list = (await (await page.request.get("/api/v1/records?kind=document&limit=100")).json()) as {
    items: { ref: string; label: string }[];
  };
  const report = list.items.find((r) => r.label.startsWith("Отчёт об испытаниях"));
  expect(report).toBeTruthy();

  // No separate file request or press on a card is needed.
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

  const section = await openPlace(page, "documents/library");
  await selectButton(section, "Менеджер").click();
  await page.getByRole("option", { name: "Не выбран" }).click();
});
