// lit-9: a file that moved. «Указать файл» opens the path field; «Указать» with a file of other
// bytes answers «Это другой файл», and «Ещё файл» adds that file to the card. «Найти» with the folder
// it moved to binds it: «Найдено 1 из 1». «Проверить файлы» under «Ещё» checks the files.
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { addByPath, filesFolder, openDocument, openFile } from "./documents";

// The record supplies the names first. Only the card can show the size of each available file.
const size = /\d\s+[КМГ]?Б$/;

const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );

async function register(page: Page, file: string) {
  const added = page.waitForResponse("**/api/v1/documents/add");
  await addByPath(page, file);
  return (await (await added).json()).added[0].id as string;
}

test("a moved file: a renamed copy of another file joins it, then «Найти» binds the original", async ({
  page,
}) => {
  // outside the temporary folder: there amemo holds the bytes, and a file whose bytes it holds is never «Не найден»
  const root = filesFolder("moved");
  const name = `survey-${randomUUID().slice(0, 8)}`;
  mkdirSync(join(root, "old"));
  const file = join(root, "old", `${name}.pdf`);
  writeFileSync(file, pdf(`Survey ${name}`));
  const edition = join(filesFolder("edition"), "edition.pdf");
  const bytes = pdf(`Another ${name}`);
  writeFileSync(edition, bytes);
  await page.goto("./documents");
  const second = await register(page, edition);
  const first = await register(page, file);
  // it moves far away, under another name: the search on opening does not reach it
  mkdirSync(join(root, "far", "deep"), { recursive: true });
  renameSync(file, join(root, "far", "deep", `${name}-moved.pdf`));
  renameSync(join(root, "old"), join(root, "gone"));
  // the card is named by the largest text of its first page (lit-20)
  await openDocument(page, `Survey ${name}`);
  await expect(page).toHaveURL(/\/atom\//);
  // the line of the file on the page of its document says it, and its own page has the ways to find it
  await expect(page.locator(".rec__sources").getByText("Не найден", { exact: true })).toBeVisible();
  const card = page.url();
  const ref = decodeURIComponent(new URL(card).pathname).split("/").at(-1);
  await openFile(page, `${name}.pdf`);
  const original = page.url();
  const block = page.getByRole("region", { name: "Файл" });
  await expect(block.getByText("Файл не найден", { exact: true })).toBeVisible();
  await block.getByRole("button", { name: "Указать файл" }).click();

  // in a folder of its own: a folder with a known file is searched on opening, and root holds the moved one
  const other = join(filesFolder("other"), "other.pdf");
  writeFileSync(other, bytes);
  await block.getByLabel("Путь").fill(other);
  await block.getByRole("button", { name: "Указать", exact: true }).click();
  await expect(block.getByText("Это другой файл", { exact: true })).toBeVisible();
  const refreshed = page.waitForResponse(async (r) => {
    if (!r.ok() || r.request().method() !== "GET") return false;
    if (decodeURIComponent(new URL(r.url()).pathname) !== `/api/v1/records/${ref}`) return false;
    const sources = (await r.json()).sources as { object: string }[];
    return [first, second].every((id) => sources.some((source) => source.object === id));
  });
  await block.getByRole("button", { name: "Ещё файл" }).click();
  await refreshed;
  await expect(block.getByRole("status")).toContainText("Добавлен другой файл «other.pdf»");
  await expect(block.getByRole("status")).toContainText("В карточке он называется «edition.pdf»");
  await expect(block.getByRole("status")).not.toContainText("Цитаты");
  await expect(block.getByText("Это другой файл", { exact: true })).toHaveCount(0);

  // The page still belongs to the missing original.
  await expect(block.getByRole("button", { name: `${name}.pdf`, exact: true })).toBeVisible();
  await expect(block.getByText("Файл не найден", { exact: true })).toBeVisible();
  await expect(block.getByRole("button", { name: "Указать файл" })).toBeVisible();
  await page.goto(card);
  const sources = page.locator(".rec__sources");
  const lost = sources.locator(".rec__source").filter({ hasText: `${name}.pdf` });
  const present = sources.locator(".rec__source").filter({ hasText: "edition.pdf" });
  await expect(lost.getByText("Не найден", { exact: true })).toBeVisible();
  await expect(present.getByRole("button", { name: "edition.pdf", exact: true })).toBeVisible();
  await expect(present.getByText(size)).toBeVisible();
  await expect(present.getByText("Не найден", { exact: true })).toHaveCount(0);
  await expect(sources.getByText("other.pdf", { exact: true })).toHaveCount(0);
  await page.goto(original);
  await block.getByRole("button", { name: "Указать файл" }).click();
  await block.getByLabel("Путь").fill(other);
  await block.getByRole("button", { name: "Указать", exact: true }).click();
  await block.getByRole("button", { name: "Ещё файл" }).click();
  await expect(block.getByRole("status")).toContainText("Другой файл «other.pdf» уже в карточке");
  await expect(block.getByRole("status")).toContainText("В карточке он называется «edition.pdf»");
  await block.getByRole("button", { name: "Найти" }).click();
  await block.getByLabel("Путь").fill(join(root, "far"));
  await block.getByRole("button", { name: "Найти" }).click();
  await expect(block.getByText(/^Найдено 1 из \d+$/)).toBeVisible();

  await page.goto(card);
  await expect(sources.getByRole("button", { name: `${name}.pdf`, exact: true })).toBeVisible();
  await expect(sources.getByRole("button", { name: "edition.pdf", exact: true })).toBeVisible();
  await expect(sources.getByText(size)).toHaveCount(2);

  await page.goto("./documents");
  await page.locator(".docs-page__head").getByRole("button", { name: "Ещё" }).click();
  const checking = page.waitForResponse("**/api/v1/documents/care/look");
  await page.getByRole("menuitem", { name: "Проверить файлы" }).click();
  expect((await checking).ok()).toBe(true);
  await expect(page.getByText("Смотрим…")).toHaveCount(0, { timeout: 30_000 });
});

test("two files with the same name stay distinct until a renamed copy of the original returns", async ({
  page,
}) => {
  const tag = randomUUID().slice(0, 8);
  const name = `${"Survey-".repeat(12)}${tag}.pdf`;
  const original = join(filesFolder("lost"), name);
  const other = join(filesFolder("other"), name);
  const copy = join(filesFolder("back"), "back.pdf");
  writeFileSync(original, pdf(`Original ${tag}`));
  writeFileSync(other, pdf(`Alternative ${tag}`));
  await page.goto("./documents");
  await addByPath(page, original);
  renameSync(original, copy);
  await openDocument(page, `Original ${tag}`);
  await expect(page).toHaveURL(/\/atom\//);
  const card = page.url();
  await openFile(page, name);
  const object = page.url();
  const block = page.getByRole("region", { name: "Файл", exact: true });
  const choose = async (path: string) => {
    await block.getByRole("button", { name: "Указать файл" }).click();
    await block.getByLabel("Путь").fill(path);
    await block.getByRole("button", { name: "Указать", exact: true }).click();
  };
  // Real attachment and reread. Supply only the comparison count, as this fixture has no quotes.
  let joins = 0;
  await page.route("**/api/v1/documents/*/files", async (route) => {
    joins++;
    const response = await route.fetch();
    const json = { ...(await response.json()), quotes: { found: 5, total: 6 } };
    await route.fulfill({ response, json });
  });
  await choose(other);
  await block.getByRole("button", { name: "Ещё файл" }).click();
  const result = block.getByRole("status");
  await expect(result).toHaveText(`Добавлен другой файл «${name}». Цитаты: 5 из 6`);
  await expect(block.getByText("Файл не найден", { exact: true })).toBeVisible();
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const label = result.locator("bdi");
    await expect(label).toHaveCSS("text-overflow", "ellipsis");
    expect(await label.evaluate((el) => el.clientWidth > 40 && el.scrollWidth > el.clientWidth)).toBe(true);
    const count = result.getByText("Цитаты: 5 из 6", { exact: true });
    await count.scrollIntoViewIfNeeded();
    await expect(count).toBeInViewport({ ratio: 1 });
    expect(await result.evaluate((el) => el.clientWidth >= el.scrollWidth)).toBe(true);
  }
  await page.goto(card);
  const rows = page.locator(".rec__source").filter({ hasText: name });
  await expect(rows).toHaveCount(2);
  await expect(rows.getByText(size)).toHaveCount(1);
  await expect(rows.getByText("Не найден", { exact: true })).toHaveCount(1);
  await page.goto(object);
  await choose(copy);
  await expect(block.getByRole("link", { name: "Открыть" })).toBeVisible();
  await expect(block.getByText("Файл не найден", { exact: true })).toHaveCount(0);
  await expect(block.getByRole("button", { name: "Ещё файл" })).toHaveCount(0);
  expect(joins).toBe(1);
  await page.goto(card);
  await expect(rows).toHaveCount(2);
  await expect(rows.getByText(size)).toHaveCount(2);
  await expect(rows.getByText("Не найден", { exact: true })).toHaveCount(0);
});
