// lit-21: two cards of one standard whose number has no year are a pair, not a merge; in the review queue the pair
// offers «Другая редакция», and the press keeps both texts as two editions of one work (spec 5.9).
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

const PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/;
const own = { "Sec-Fetch-Site": "same-origin" };

/** Adds a file by its path and returns the id of its new card. */
async function addCard(page: Page, name: string): Promise<string> {
  const file = join(mkdtempSync(join(tmpdir(), "amemo-edition-")), `${name}.pdf`);
  writeFileSync(file, Buffer.from(`${PDF}%${randomUUID()}\n`));
  await page.goto("./documents");
  await page.getByLabel("Путь").fill(file);
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Добавлено: 1")).toBeVisible();
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  return decodeURIComponent(page.url()).match(UUID)?.[1] ?? "";
}

/** The card becomes the standard «title» with a number without a year, as a person would save it. */
async function makeStandard(page: Page, card: string, title: string) {
  const view = await (await page.request.get(`/api/v1/records/atm:${card}`, { headers: own })).json();
  const payload = {
    ...view.payload,
    bib: { ...view.payload.bib, type: "standard", title, number: "ГОСТ 3010" },
  };
  const saved = await page.request.post("/api/v1/submit", {
    headers: own,
    data: { proposals: [{ target: "atom", record_id: card, base_revision: view.revision, payload }] },
  });
  expect(saved.status(), await saved.text()).toBe(200);
}

test("a pair of cards of one standard is kept as two editions by «Другая редакция»", async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, "on the phone the queue and the item are two screens");
  await page.goto("./");
  expect((await page.request.get("/api/v1/session", { headers: own })).ok()).toBe(true);
  const tag = randomUUID().slice(0, 6);
  const title = `Glass in buildings ${tag}`;
  const first = await addCard(page, `glass-a-${tag}`);
  const second = await addCard(page, `glass-b-${tag}`);
  await makeStandard(page, first, title);
  await makeStandard(page, second, title);

  await page.goto("./review?reason=duplicate");
  await page
    .getByRole("listbox", { name: "Очередь проверки" })
    .getByRole("option", { name: title })
    .first()
    .click();
  await page.getByRole("button", { name: "Другая редакция" }).click();
  await expect(page.getByText("Две редакции одной работы.")).toBeVisible();
});
