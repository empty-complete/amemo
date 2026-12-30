// lit-19, П7.1: a passage selected on a page of a PDF gives «В запись»; the draft of a new record opens with the card,
// the page of the file and the quote. The file has no page labels, so the place reads «стр. файла 1» (П7.2).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addByPath, filesFolder, openDocument, openFile } from "./documents";

// a page with less than 50 characters reads as a scan (sources.MIN_CHARS_PER_PAGE), so a smaller second line follows
const pdf = (text: string) => {
  const body = `BT /F1 12 Tf 20 100 Td (${text}) Tj /F1 8 Tf 0 -20 Td (Table 4 gives the values for every region) Tj ET`;
  return Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${body.length + 1}>>stream\n${body}\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );
};
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/;

test("a selection in the PDF opens a draft with the card, the page and the quote", async ({ page }) => {
  const folder = filesFolder("quote");
  const file = join(folder, "wind-facade.pdf");
  writeFileSync(file, pdf("Wind loads on facades are taken from the code"));
  await page.goto("./documents");
  await addByPath(page, file);
  // the row shows the card: its title is the largest text of the first page (lit-20), not the file name
  await openDocument(page, "Wind loads on facades are taken from the code");
  const card = decodeURIComponent(page.url()).match(UUID)?.[1] ?? "";
  const got = await page.request.get(`/api/v1/documents/${card}`);
  const object = (await got.json()).files[0].object as string;

  // the way a person takes (read-5 pages-0): the line of the file on the card leads to the page of the file
  await openFile(page, "wind-facade.pdf");
  await expect(page).toHaveURL(new RegExp(`/object/${object}`));
  await page.getByRole("button", { name: "wind-facade.pdf" }).click();
  const view = page.getByRole("complementary", { name: "wind-facade.pdf" });
  const line = view.locator(".textLayer span", { hasText: "Wind loads" }).first();
  await expect(line).toBeVisible();
  await line.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await page.getByRole("button", { name: "В запись" }).click();

  await expect(page).toHaveURL(/\/new\?.*draft=/);
  const sources = page.getByRole("region", { name: "Источники" });
  // the card's name; the quote below holds the same words
  await expect(sources.locator(".name")).toHaveText("Wind loads on facades are taken from the code");
  await expect(sources.getByText(/стр\. файла 1/)).toBeVisible();
  await expect(sources.locator("q")).toHaveText(/Wind loads on facades/);
});

test("the source of a record opens the cited page beside it, with the quote marked", async ({ page }) => {
  const file = join(filesFolder("quote"), "snow-roof.pdf");
  writeFileSync(file, pdf("Snow loads on roofs follow the map of regions"));
  await page.goto("./documents");
  await addByPath(page, file);
  // the row shows the card: its title is the largest text of the first page (lit-20), not the file name
  await openDocument(page, "Snow loads on roofs follow the map of regions");
  const card = decodeURIComponent(page.url()).match(UUID)?.[1] ?? "";
  const doc = await (await page.request.get(`/api/v1/documents/${card}`)).json();
  const res = await page.request.post("/api/v1/submit", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      proposals: [
        {
          target: "atom",
          payload: {
            ref: "@snow",
            kind: "fact",
            label: { ru: "Снеговая нагрузка по карте" },
            summary_plain: { ru: "Снеговая нагрузка на кровлю берётся по карте районов." },
            sources: [
              {
                object: `obj:${doc.files[0].object}`,
                object_version: doc.files[0].version,
                digest: doc.files[0].digest,
                selectors: [{ type: "page", value: "1" }],
                quote: "Snow loads on roofs",
              },
            ],
          },
        },
      ],
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  const ref = (await res.json()).records[0].ref as string;
  await page.goto(`./atom/${ref}`);
  await page.getByRole("button", { name: /, стр\. 1$/ }).click();
  const beside = page.getByRole("complementary", { name: "Источник", exact: true });
  await expect(beside.locator(".textLayer mark").first()).toBeVisible({ timeout: 15_000 });
  await expect(beside.locator(".textLayer")).toContainText("Snow loads on roofs follow the map");
});
