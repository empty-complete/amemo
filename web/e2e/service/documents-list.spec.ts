// lit-17a: the list of «Документы» against the real service: documents of any kind in one list, the filters, the
// search, and «Создать» for the files of the sample, which came before cards and have none.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { addByPath, expandCare } from "./documents";

const pdf = (text: string) =>
  Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
      "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj " +
      `4 0 obj<</Length ${text.length + 30}>>stream\nBT /F1 12 Tf 20 100 Td (${text}) Tj ET\nendstream endobj ` +
      "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  );

// a card takes its title from the largest text of the first page (lit-20)
const LETTER = "Letter about the terms of supply";
const CATALOGUE = "Catalogue of anchors 2024";

test("documents of any kind in one list: search, a link without a file, «Создать»", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "amemo-list-"));
  const letter = join(folder, "supply-letter.pdf");
  const catalogue = join(folder, "anchor-catalogue.pdf");
  writeFileSync(letter, pdf(LETTER));
  writeFileSync(catalogue, pdf(CATALOGUE));
  await page.goto("./documents");
  for (const file of [letter, catalogue]) await addByPath(page, file);
  await page.getByRole("button", { name: "Добавить" }).click();
  await page.getByRole("menuitem", { name: "По ссылке, DOI или ISBN…" }).click();
  const dialog = page.getByRole("dialog", { name: "Добавить документ" });
  await dialog.getByLabel("Ссылка, DOI или ISBN").fill("https://example.org/wind");
  await dialog.getByRole("button", { name: "Найти" }).click();
  await dialog.getByRole("button", { name: "Добавить" }).click();
  await expect(page.locator(".docs-row", { hasText: "example.org/wind" })).toContainText("Без файла");
  await expect(page.getByRole("link", { name: LETTER, exact: true })).toBeVisible();
  await page.getByRole("searchbox", { name: "Найти документ" }).fill("anchor");
  await expect(page.getByRole("link", { name: CATALOGUE, exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: LETTER, exact: true })).toHaveCount(0);
  await page.getByRole("searchbox", { name: "Найти документ" }).fill("");
  // the files of the sample have no card until «Создать»
  await expandCare(page);
  const top = page.locator(".docs-task", { hasText: "без карточки" });
  await expect(top).toBeVisible();
  const create = top.getByRole("button", { name: "Создать" });
  const add = page.getByRole("button", { name: "Добавить", exact: true });
  await expect(create).toHaveCSS("width", "168px");
  await expect(add).toHaveCSS("width", "168px");
  expect((await create.boundingBox())?.x).toBe((await add.boundingBox())?.x);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(top.locator(".docs-task__label")).toHaveCSS("white-space", "nowrap");
  await create.click();
  await expect(top).toHaveCount(0);
});

test("care buttons share a column until a phone needs the empty menu space", async ({ page }) => {
  await page.route("**/api/v1/documents/care", (route) =>
    route.fulfill({
      json: {
        lines: [
          { code: "no_card", count: 1 },
          { code: "duplicates", count: 1 },
        ],
        filters: { drafts: 0, proposals: 0, copy: 0, removed: 0 },
        checked_at: null,
        partial: false,
        due: false,
        jobs: [],
      },
    }),
  );
  await page.goto("./documents");
  const care = page.locator(".docs-care");
  const create = care.getByRole("button", { name: "Создать" });
  const see = care.getByRole("button", { name: "Посмотреть" });
  const right = (el: Element) => el.getBoundingClientRect().right;
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(create).toBeVisible();
    await expect(see).toBeVisible();
    expect(await see.evaluate(right)).toBe(await create.evaluate(right));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await see.evaluate(right)).toBe(await care.evaluate(right));
});

test("the question about a possible file follows the last word of the title on a phone", async ({ page }) => {
  const label = "Прочность стекла при поперечном изгибе";
  const offers = [{ id: "match", label, name: "Прочность.pdf · Книги" }];
  await page.route("**/api/v1/documents/care", (route) =>
    route.fulfill({
      json: {
        lines: [{ code: "not_found", count: 1 }],
        filters: { drafts: 0, proposals: 0, copy: 0, removed: 0 },
        checked_at: null,
        partial: false,
        due: false,
        jobs: [{ id: "find", kind: "care_find", state: "done", result: { offers, left: 1 } }],
      },
    }),
  );
  await page.goto("./documents");
  const offer = page.locator(".docs-offer");
  await expect(offer).toContainText(`${label} – это он?`);
  await page.evaluate(async () => void (await document.fonts.ready));
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    const gap = await offer.locator("b").evaluate((title) => {
      const lines = [...title.getClientRects()];
      const last = lines.at(-1);
      const question = title.nextElementSibling?.getClientRects()[0];
      if (lines.length < 2 || !last || !question) throw new Error("Missing wrapped title or question");
      return { x: question.left - last.right, y: Math.abs(question.top - last.top) };
    });
    expect(gap.y).toBeLessThan(3);
    expect(gap.x).toBeGreaterThan(0);
    expect(gap.x).toBeLessThan(8);
  }
});

async function openRemoved(page: Page, items: Record<string, unknown>[]) {
  await page.route("**/api/v1/documents/care", (route) =>
    route.fulfill({
      json: {
        lines: [],
        filters: { drafts: 0, proposals: 0, copy: 0, removed: items.length },
        checked_at: null,
        partial: false,
        due: false,
        jobs: [],
      },
    }),
  );
  await page.route(
    (url) => url.pathname === "/api/v1/documents" && url.searchParams.get("filter") === "removed",
    (route) => route.fulfill({ json: { items, cursor: null, no_card: 0 } }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./documents");
  await page.locator(".docs-filters__small button").first().click();
  await page.getByRole("option", { name: /Убранные/ }).click();
  const rows = page.locator(".docs-row[data-removed]");
  await expect(rows).toHaveCount(items.length);
  await page.evaluate(async () => void (await document.fonts.ready));
  return rows;
}

test("removed rows keep the byline between the title and file state on a phone", async ({ page }) => {
  const label = "Подбор толщины защитного покрытия для конструкций в условиях Крайнего Севера";
  const author = "Александрова-Воронцова-Михайлова";
  const rows = await openRemoved(page, [
    {
      id: "first",
      card: "first",
      object: "file1",
      label: "Прочность стекла при изгибе",
      author: "Иванов",
      year: "2020",
      merged: { id: "target", label },
    },
    { id: "second", card: "second", object: "file2", label, author, year: "2021" },
  ]);
  await expect(rows.locator(".docs-row__state")).toHaveText([`Вошла в «${label}»`, "Файл на месте"]);
  await expect(rows.locator(".docs-row__by")).toHaveText(["Иванов, 2020", `${author}, 2021`]);
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    const text = rows.locator(".docs-row__label, .docs-row__by, .docs-row__state");
    const lines = await text.evaluateAll((els) =>
      els.map((el) => Math.round(el.clientHeight / Number.parseFloat(getComputedStyle(el).lineHeight))),
    );
    expect(lines).toEqual([2, 1, 2, 2, 1, 1]);
    await expect(rows.first().locator(".docs-row__state")).toHaveCSS("-webkit-line-clamp", "2");
    await expect(rows.last().locator(".docs-row__label")).toHaveCSS("-webkit-line-clamp", "2");
    const by = rows.last().locator(".docs-row__by");
    const name = by.locator(".docs-row__author");
    await expect(name).toHaveCSS("text-overflow", "ellipsis");
    expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(by.locator(".docs-row__year")).toBeVisible();
    expect(await by.evaluate((el) => el.scrollWidth === el.clientWidth)).toBe(true);
    const title = rows.last().getByRole("button", { name: label });
    await title.press("Enter");
    await expect(title).toHaveAttribute("aria-expanded", "true");
    await title.press("Space");
    await expect(title).toHaveAttribute("aria-expanded", "false");
  }
});

test.describe("reading a merge destination before restoring", () => {
  test.use({ hasTouch: true });

  test("touch and keyboard reveal different endings without undoing either merge", async ({ page }) => {
    const prefix = "Подбор толщины защитного покрытия для конструкций в условиях Крайнего";
    const items = ["Севера", "Востока"].map((end, i) => ({
      id: `row-${i}`,
      card: `card-${i}`,
      label: `Отчёт ${i + 1}`,
      author: i ? "Смирнова" : null,
      year: i ? null : "2021",
      cloud: !i,
      merged: { id: `merge-${i}`, label: `${prefix} ${end}` },
    }));
    const writes: string[] = [];
    await page.route(/\/api\/v1\/(merges\/[^/]+\/undo|documents\/restore)$/, (route) => {
      writes.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      return route.fulfill({ json: {} });
    });
    const rows = await openRemoved(page, items);
    await expect(rows.locator(".docs-row__by")).toHaveText(["2021", "Смирнова"]);
    await expect(rows.first().getByRole("img", { name: "В облачном кристалле" })).toBeVisible();
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [i, doc] of items.entries()) {
        const row = rows.nth(i);
        const state = row.locator(".docs-row__state");
        const joined = `Вошла в «${doc.merged.label}»`;
        const reveal = row.getByRole("button", { name: joined, exact: true });
        const restore = row.getByRole("button", { name: "Вернуть", exact: true });
        await expect(restore).toHaveAccessibleDescription(`${doc.label} ${joined}`);
        await expect(reveal).toHaveAttribute("aria-expanded", "false");
        const clipped = (el: Element) => el.scrollHeight > el.clientHeight + 1;
        expect(await state.evaluate(clipped)).toBe(true);
        if (i === 0) {
          await restore.focus();
          await page.keyboard.press("Shift+Tab");
          await expect(reveal).toBeFocused();
          await page.keyboard.press("Enter");
        } else await reveal.tap();
        await expect(reveal).toHaveAttribute("aria-expanded", "true");
        expect(await state.evaluate(clipped)).toBe(false);
        expect(await state.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await expect(state).toBeInViewport({ ratio: 1 });
        if (i === 0) {
          await page.keyboard.press("Enter");
          await page.keyboard.press("Tab");
          await expect(restore).toBeFocused();
        } else await reveal.tap();
        await expect(reveal).toHaveAttribute("aria-expanded", "false");
        expect(writes).toEqual([]);
      }
    }
    await rows.last().getByRole("button", { name: "Вернуть" }).tap();
    await expect.poll(() => writes).toEqual(["POST /api/v1/merges/merge-1/undo"]);
  });
});
