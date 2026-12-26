// lit-19, П7.1: a passage selected on a page of a PDF gives «В запись»; the draft of a new record opens with the card,
// the page of the file and the quote. The file has no page labels, so the place reads «стр. файла 1» (П7.2).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/;

test("a selection in the PDF opens a draft with the card, the page and the quote", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "amemo-quote-"));
  const file = join(folder, "wind-facade.pdf");
  writeFileSync(file, pdf("Wind loads on facades are taken from the code"));
  await page.goto("./documents");
  await page.getByLabel("Путь").fill(file);
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Добавлено: 1")).toBeVisible();
  // the row shows the card: its title is the largest text of the first page (lit-20), not the file name
  await page
    .getByRole("link", { name: "Wind loads on facades are taken from the code", exact: true })
    .click();
  const card = decodeURIComponent(page.url()).match(UUID)?.[1] ?? "";
  const got = await page.request.get(`./api/v1/documents/${card}`);
  const object = (await got.json()).files[0].object as string;

  // the way a person takes (read-5 pages-0): «Читать» on the card leads to the page of the file
  await page.getByRole("link", { name: "Читать", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/object/${object}`));
  const view = page.getByRole("region", { name: "Превью" }).first();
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
  await expect(
    sources.getByText("Wind loads on facades are taken from the code", { exact: true }),
  ).toBeVisible();
  await expect(sources.getByText(/стр\. файла 1/)).toBeVisible();
  await expect(sources.locator("q")).toHaveText(/Wind loads on facades/);
});

test("«Текст страницы» in the source panel shows the words of the cited page", async ({ page }) => {
  const file = join(mkdtempSync(join(tmpdir(), "amemo-quote-")), "snow-roof.pdf");
  writeFileSync(file, pdf("Snow loads on roofs follow the map of regions"));
  await page.goto("./documents");
  await page.getByLabel("Путь").fill(file);
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Добавлено: 1")).toBeVisible();
  // the row shows the card: its title is the largest text of the first page (lit-20), not the file name
  await page
    .getByRole("link", { name: "Snow loads on roofs follow the map of regions", exact: true })
    .click();
  const card = decodeURIComponent(page.url()).match(UUID)?.[1] ?? "";
  const doc = await (await page.request.get(`./api/v1/documents/${card}`)).json();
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
  const panel = page.getByRole("complementary", { name: "Источник" });
  await panel.getByRole("button", { name: "Текст страницы" }).click();
  await expect(panel.locator(".textfrag")).toContainText("Snow loads on roofs follow the map");
});
