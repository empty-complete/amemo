// lit-19, П6.23: «Ещё документ» on the block «Файл» makes a card for a range of pages of a collection, its
// container-title the title of the whole file; «Страницы» lists it. «Ещё файл» adds a file amemo already knows to
// the card, chosen by its name.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

/** A PDF of `n` pages, each with one line of text, and a title in its properties and in large letters on page 1:
 * step 1 takes the largest text of the first page for the title (lit-20), and the properties are weaker. */
function pdf(n: number, title: string): Buffer {
  const objs: string[] = [];
  const font = 3 + 2 * n;
  const kids = Array.from({ length: n }, (_, i) => `${3 + 2 * i} 0 R`).join(" ");
  objs.push("<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Kids[${kids}]/Count ${n}>>`);
  for (let i = 0; i < n; i++) {
    const head = i === 0 ? `BT /F1 16 Tf 20 150 Td (${title}) Tj ET\n` : "";
    const text = `${head}BT /F1 12 Tf 20 100 Td (Report on wind loads, file page ${i + 1}) Tj ET`;
    objs.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents ${4 + 2 * i} 0 R/Resources<</Font<</F1 ${font} 0 R>>>>>>`,
      `<</Length ${text.length}>>stream\n${text}\nendstream`,
    );
  }
  objs.push("<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>", `<</Title(${title})>>`);
  const body = objs.map((o, i) => `${i + 1} 0 obj${o}endobj`).join("\n");
  return Buffer.from(`%PDF-1.4\n${body}\ntrailer<</Root 1 0 R/Info ${objs.length} 0 R>>\n%%EOF\n`);
}

test("another document makes a card of pages; another file joins a known file to the card", async ({
  page,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "amemo-parts-"));
  const proc = join(folder, "proc.pdf");
  const text = join(folder, "text-copy.pdf");
  writeFileSync(proc, pdf(4, "Proceedings of the wind conference"));
  writeFileSync(text, pdf(1, "Text copy"));
  await page.goto("./documents");
  await page.getByLabel("Путь").fill(proc);
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText("Добавлено: 1")).toBeVisible();
  await page.getByLabel("Путь").fill(text);
  await page.getByRole("button", { name: "Добавить" }).click();
  await page.getByRole("link", { name: "Proceedings of the wind conference", exact: true }).click();
  const whole = page.url();

  // «Ещё документ»: pages 2–3 of the file become a card of their own
  const block = page.getByRole("region", { name: "Файл" });
  await block.getByRole("button", { name: "Ещё документ" }).click();
  await block.getByLabel("Страницы").fill("2-3");
  await block.getByRole("button", { name: "Создать" }).click();
  await expect(page.getByRole("heading", { name: "proc, 2–3", level: 1 })).toBeVisible();
  await expect(page.getByText("Proceedings of the wind conference")).toBeVisible();

  // the card of the whole file lists it under «Страницы»
  await page.goto(whole);
  const pages = page.getByRole("region", { name: "Страницы" });
  await expect(pages.getByRole("link", { name: "proc, 2–3" })).toBeVisible();

  // «Ещё файл»: the text copy, found by its name, is one more file of this card
  await block.getByRole("button", { name: "Ещё файл" }).click();
  await block.getByRole("searchbox", { name: "Документы" }).fill("text-copy");
  await block.getByRole("button", { name: "text-copy.pdf" }).click();
  await expect(page.getByRole("region", { name: "Файл" })).toHaveCount(2);
});
