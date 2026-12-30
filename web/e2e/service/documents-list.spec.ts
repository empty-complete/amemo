// lit-17a: the list of «Документы» against the real service: documents of any kind in one list, the filters, the
// search, and «Создать» for the files of the sample, which came before cards and have none.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { selectButton, selectValue } from "../select";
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

const longTitle =
  "Research notes on timber bridges in the north. " +
  "Inspection of the pedestrian bridge after the spring floods, including an appendix of calculations";

async function openLibrary(page: Page, locale: string, theme: "light" | "dark") {
  await page.addInitScript(
    ({ locale, theme }) => {
      localStorage.setItem("amemo.locale", locale);
      localStorage.setItem("amemo.theme", theme);
      localStorage.setItem("amemo.remember.docs-notice", "1");
    },
    { locale, theme },
  );
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  const entries = [
    { label: "Atlas", author: "Bell", records: 1 },
    { label: longTitle, author: "Александрова-Воронцова-Михайлова", records: 22, trash: true },
    { label: "Пролёты моста", author: "Орлова", records: 15, missing: true },
    { label: "Wind".repeat(34), author: "Bell", records: 0, bare: true },
  ];
  const items = entries.map(({ label, author, records, trash, missing, bare }, i) => {
    const id = `0193b7c2-5e1a-7d40-9f2e-00000000001${i}`;
    return {
      id,
      card: bare ? null : id,
      object: `0193b7c2-5e1a-7d40-9f2e-00000000002${i}`,
      version: 1,
      kind: "file",
      label,
      name: `${label}.pdf`,
      type: "document",
      author,
      year: "2021",
      status: bare ? null : "checked",
      size: 1024,
      pages: 2,
      records,
      proposals: 0,
      state: trash ? "in_zotero" : missing ? "not_found" : "in_place",
      zotero: trash ? { library: "user", item: "A1234567", trash: true } : null,
    };
  });
  await page.route("**/api/v1/documents/jobs", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/zotero", (route) => route.fulfill({ json: { enabled: false } }));
  await page.route("**/api/v1/documents/care", (route) =>
    route.fulfill({
      json: {
        lines: [{ code: "zotero_trash", count: 1 }],
        filters: { all: items.length, drafts: 0, proposals: 0, copy: 0, removed: 1 },
        checked_at: null,
        partial: false,
        due: false,
        jobs: [],
      },
    }),
  );
  await page.route(
    (url) => url.pathname === "/api/v1/documents",
    (route) => {
      const query = new URL(route.request().url()).searchParams;
      const filtered = items.filter(
        (row) =>
          (query.get("filter") !== "zotero_trash" || row.zotero) && row.label.includes(query.get("q") || ""),
      );
      const noCard = filtered.filter((row) => !row.card).length;
      return route.fulfill({ json: { items: filtered, cursor: null, no_card: noCard } });
    },
  );
  await page.goto("./documents");
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.locator(".docs-row")).toHaveCount(items.length);
  await expect(page.locator(".docs-filters__small")).toBeAttached();
  await page.evaluate(async () => void (await document.fonts.ready));
}

async function expectListFits(page: Page) {
  expect(
    await page.locator(".docs-page").evaluate((root) => {
      const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth;
      const nested = [...root.querySelectorAll("*")].some((el) => {
        const { overflowY } = getComputedStyle(el);
        return /auto|scroll/.test(overflowY) && el.scrollHeight > el.clientHeight + 1;
      });
      return overflow || nested || root.scrollWidth > root.clientWidth + 1;
    }),
  ).toBe(false);
}

async function checkAddMenu(page: Page, ru: boolean) {
  const add = page.locator(".docs-page__head").getByRole("button", { name: ru ? "Добавить" : "Add" });
  const menu = page.locator(".palette.stepmenu");
  const items = menu.getByRole("menuitem");
  const trigger = await add.boundingBox();
  if (!trigger) throw new Error("Missing Add button");
  expect(trigger.width).toBeGreaterThanOrEqual(44);
  expect(trigger.height).toBeGreaterThanOrEqual(44);
  await add.press("Enter");
  await expect(items).toHaveText(
    ru
      ? ["Файлы…", "Папку…", "По ссылке, DOI или ISBN…", "Импорт…"]
      : ["Files…", "Folder…", "By link, DOI or ISBN…", "Import…"],
  );
  await expect(items.first()).toBeFocused();
  const size = await menu.evaluate((panel) => {
    const { left, right, top, bottom, width } = panel.getBoundingClientRect();
    const labels = [...panel.querySelectorAll(".palette__label")];
    const widths = labels.map((label) => {
      const range = document.createRange();
      range.selectNodeContents(label);
      return range.getBoundingClientRect().width;
    });
    return {
      left,
      right,
      top,
      bottom,
      spare: width - Math.max(...widths),
      wrapped: labels.some((el) => el.clientHeight > Number.parseFloat(getComputedStyle(el).lineHeight) + 1),
      toLimit: Number.parseFloat(getComputedStyle(panel).maxWidth) - width,
      cut: [panel, ...labels].some(
        (el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
      ),
      heights: [...panel.querySelectorAll('[role="menuitem"]')].map((el) => el.clientHeight),
    };
  });
  expect(size.left).toBeGreaterThanOrEqual(8);
  expect(size.right).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) - 8);
  expect(Math.abs(size.right - trigger.x - trigger.width)).toBeLessThan(2);
  expect(Math.abs(size.top - trigger.y - trigger.height - 4)).toBeLessThan(1.5);
  expect(size.bottom).toBeLessThanOrEqual(page.viewportSize()?.height ?? 0);
  expect(size.spare).toBeGreaterThanOrEqual(20);
  if (size.wrapped) expect(Math.abs(size.toLimit)).toBeLessThan(1);
  else expect(size.spare).toBeLessThan(46);
  expect(size.cut).toBe(false);
  expect(Math.min(...size.heights)).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(add).toBeFocused();
  await add.tap();
  await expect(menu).toBeVisible();
  await page.touchscreen.tap(4, 400);
  await expect(menu).toHaveCount(0);
  await expect(add).toBeFocused();
}

test.describe("document list on a touch screen", () => {
  test.use({ hasTouch: true, reducedMotion: "reduce" });
  for (const locale of ["ru", "en"]) {
    for (const theme of ["light", "dark"] as const) {
      const ru = locale === "ru";
      test(`Add fits its labels and keeps all four actions, ${locale} ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width: 360, height: 844 });
        await openLibrary(page, locale, theme);
        const requests: string[] = [];
        await page.route("**/api/v1/documents/add", (route) => {
          requests.push(route.request().method());
          return route.fulfill({ json: {} });
        });
        for (const width of [360, 390]) {
          await page.setViewportSize({ width, height: 844 });
          for (const font of ["", "20px"]) {
            await page.evaluate((size) => {
              document.documentElement.style.fontSize = size;
            }, font);
            await checkAddMenu(page, ru);
            await expectListFits(page);
          }
        }
        await page.locator(".docs-page__head button:has(.docs-add__plus)").tap();
        await page.getByRole("menuitem", { name: /ISBN/ }).tap();
        const input = page.getByRole("textbox", { name: ru ? "Ссылка, DOI или ISBN" : "Link, DOI or ISBN" });
        await input.fill("978-0-00-000000-2");
        await expect(input).toHaveValue("978-0-00-000000-2");
        await expect(input).toBeInViewport({ ratio: 1 });
        const dialog = page.getByRole("dialog").last();
        await dialog.locator(".settings__label .infotip__btn").tap();
        const hint = dialog.getByRole("tooltip");
        await expect(hint).toBeVisible();
        await expect(hint).toContainText("arXiv");
        const notice = ru ? "В сеть уйдёт только этот номер." : "Only this number goes online.";
        await expect(hint).toContainText(notice);
        expect(requests).toEqual([]);
      });

      test(`titles and file states stay readable during selection, ${locale} ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await openLibrary(page, locale, theme);
        const rows = page.locator(".docs-row");
        const row = rows.nth(1);
        const name = row.locator(".docs-row__label");
        const reveal = row.getByRole("button", { name: ru ? "Полное название" : "Full title" });
        const search = page.getByRole("searchbox", { name: ru ? "Найти документ" : "Find a document" });
        await expect(rows.locator(".docs-row__records")).toHaveText(
          ru ? ["1 запись", "22 записи", "15 записей", ""] : ["1 record", "22 records", "15 records", ""],
        );
        const trash = ru ? "В корзине Zotero" : "In Zotero's trash";
        await expect(row.locator(".docs-row__state")).toHaveText(trash);
        await expect(rows.nth(2).locator(".docs-row__state")).toHaveText(ru ? "Не найден" : "Not found");
        for (const width of [390, 360]) {
          await page.setViewportSize({ width, height: 844 });
          await expectListFits(page);
          const gap = await search.evaluate((el) => {
            const filter = document.querySelector(".docs-filters__small");
            const list = document.querySelector(".docs-list");
            const icon = el.previousElementSibling;
            if (!filter || !list || !icon) throw new Error("Missing search controls");
            const box = el.getBoundingClientRect();
            const textStart = box.left + Number.parseFloat(getComputedStyle(el).paddingLeft);
            return [
              box.top - filter.getBoundingClientRect().bottom,
              list.getBoundingClientRect().top - box.bottom,
              textStart - icon.getBoundingClientRect().right,
            ];
          });
          expect(Math.min(...gap)).toBeGreaterThanOrEqual(6);
          expect(await rows.first().evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(60);
          await expect(rows.first().locator(".docs-row__reveal")).toHaveCount(0);
          await expect(name).toHaveCSS("-webkit-line-clamp", "2");
          const lines = (el: Element) =>
            Math.round(el.clientHeight / Number.parseFloat(getComputedStyle(el).lineHeight));
          expect(await name.evaluate(lines)).toBe(2);
          const clipped = (el: Element) => el.scrollHeight > el.clientHeight + 1;
          expect(await name.evaluate(clipped)).toBe(true);
          const details = row.locator(".docs-row__by, .docs-row__state, .docs-row__records");
          expect(
            await details.evaluateAll((els) =>
              els.every(
                (el) =>
                  el.scrollWidth <= el.clientWidth + 1 &&
                  el.clientHeight <= Number.parseFloat(getComputedStyle(el).lineHeight) + 1,
              ),
            ),
          ).toBe(true);
          await expect(row.locator(".docs-row__year")).toHaveText(", 2021");
          await expect(row.getByRole("link", { name: longTitle })).toBeVisible();
          await expect(reveal).toHaveCSS("width", "44px");
          await expect(reveal).toHaveCSS("height", "44px");
          await row.locator(".docs-row__name").focus();
          await page.keyboard.press("Tab");
          await expect(reveal).toBeFocused();
          await page.keyboard.press("Enter");
          await expect(reveal).toHaveAttribute("aria-expanded", "true");
          expect(await name.evaluate(clipped)).toBe(false);
          await page.keyboard.press("Space");
          await expect(reveal).toHaveAttribute("aria-expanded", "false");
          await expect(row.locator(".uicheck")).toHaveCSS("width", "44px");
          await expect(row.locator(".uicheck")).toHaveCSS("height", "44px");
          await row.locator(".uicheck").tap();
          const bar = page.locator(".docs-select");
          await expect(bar).toBeVisible();
          await reveal.tap();
          await expect(reveal).toHaveAttribute("aria-expanded", "true");
          await expect(row.getByRole("checkbox")).toBeChecked();
          expect(await name.evaluate(clipped)).toBe(false);
          await expectListFits(page);
          await reveal.tap();
          const more = bar.getByRole("button", { name: ru ? "Ещё" : "More", exact: true });
          await more.tap();
          await expect(page.getByRole("menu")).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(more).toBeFocused();
          await bar.getByRole("button", { name: ru ? "Снять выбор" : "Clear choice" }).tap();
          await expect(search).toBeVisible();
          const file = rows.last();
          await file.locator(".docs-row__reveal").tap();
          expect(await file.locator(".docs-row__label").evaluate(clipped)).toBe(false);
          await expect(file.getByRole("link")).toHaveAttribute("href", /\/object\//);
          await expectListFits(page);
          await file.locator(".docs-row__reveal").tap();
        }
        await search.tap();
        await expect(search).toBeFocused();
        await search.fill("Atlas");
        await expect(rows).toHaveCount(1);
        await search.clear();
        await expect(rows).toHaveCount(4);
        await page.locator('.docs-care button[aria-haspopup="menu"]').first().tap();
        await page.getByRole("menuitem", { name: ru ? "Показать в списке" : "Show in the list" }).tap();
        await expect(rows).toHaveCount(1);
        const filter = page.locator(".docs-filters__small .uisel__value");
        await expect(filter).toHaveText(`${trash} 1`);
        for (const width of [360, 390]) {
          await page.setViewportSize({ width, height: 844 });
          await expectListFits(page);
          expect(await filter.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
          await test.info().attach(`documents-list-filter-zotero-${locale}-${theme}-${width}`, {
            body: await page.screenshot(),
            contentType: "image/png",
          });
        }
      });
    }
  }
});

test("the desktop list adapts to the sheet width and keeps both header actions", async ({ page }) => {
  await openLibrary(page, "en", "dark");
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expectListFits(page);
    const list = page.locator(".docs-list");
    const wide = await list.evaluate(
      (el) => el.clientWidth >= 42 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    if (width === 1440) expect(wide).toBe(true);
    await expect(list.locator(".docs-row__meta").first()).toHaveCSS("display", wide ? "contents" : "flex");
    const row = list.locator(".docs-row").nth(1);
    if (wide) {
      const reveal = row.getByRole("button", { name: "Full title" });
      await reveal.press("Enter");
      await expect(reveal).toHaveAttribute("aria-expanded", "true");
      await expectListFits(page);
      await reveal.press("Space");
    } else await expect(row.locator(".docs-row__label")).toHaveCSS("-webkit-line-clamp", "2");
    await expect(page.locator(".docs-page__head .docs-menu__name")).toBeVisible();
    const actions = page.locator(".docs-page__head button[aria-haspopup=menu]");
    await expect(actions).toHaveCount(2);
    await actions.last().click();
    await expect(page.locator(".palette.stepmenu")).toHaveCSS("width", "272px");
    await page.keyboard.press("Escape");
    await expect(actions.last()).toBeFocused();
  }
});

async function openRemoved(page: Page, items: Record<string, unknown>[]) {
  await page.route("**/api/v1/documents/jobs", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/documents/care", (route) =>
    route.fulfill({
      json: {
        lines: [],
        filters: { all: 0, drafts: 0, proposals: 0, copy: 0, removed: items.length },
        checked_at: null,
        partial: false,
        due: false,
        jobs: [],
      },
    }),
  );
  await page.route(
    (url) => url.pathname === "/api/v1/documents",
    (route) => {
      const removed = new URL(route.request().url()).searchParams.get("filter") === "removed";
      return route.fulfill({ json: { items: removed ? items : [], cursor: null, no_card: 0 } });
    },
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./documents");
  const filter = selectButton(page.locator(".docs-filters__small"), "Фильтры");
  await expect(filter).toHaveAccessibleName("Все 0 Фильтры");
  await expect(selectValue(filter)).toHaveValue("all");
  await filter.click();
  const removed = `Убранные ${items.length}`;
  const loaded = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/v1/documents" && url.searchParams.get("filter") === "removed";
  });
  await page.getByRole("listbox").getByRole("option", { name: removed, exact: true }).click();
  const response = await loaded;
  expect(new URL(response.url()).search).toBe("?filter=removed&limit=40");
  expect(response.status()).toBe(200);
  const rows = page.locator(".docs-row[data-removed]");
  const broken = page.getByRole("alert").filter({ hasText: "Страница не открылась" });
  await expect(rows.first().or(broken)).toBeVisible();
  expect(await broken.isVisible(), "Страница не открылась после загрузки убранных документов").toBe(false);
  await expect(rows).toHaveCount(items.length);
  await expect(filter).toHaveAccessibleName(`${removed} Фильтры`);
  await expect(filter).toHaveText(removed);
  await expect(selectValue(filter)).toHaveValue("removed");
  await expect(rows.getByRole("button", { name: "Вернуть", exact: true })).toHaveCount(items.length);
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
    for (const row of await rows.all()) {
      const positions = await row
        .locator(".docs-row__label, .docs-row__by, .docs-row__state")
        .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
      expect(positions).toHaveLength(3);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
    }
    await expect(rows.first().locator(".docs-row__state")).toHaveCSS("-webkit-line-clamp", "2");
    await expect(rows.last().locator(".docs-row__label")).toHaveCSS("-webkit-line-clamp", "2");
    const by = rows.last().locator(".docs-row__by");
    const name = by.locator(".docs-row__author");
    await expect(name).toHaveCSS("text-overflow", "ellipsis");
    expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(by.locator(".docs-row__year")).toBeVisible();
    expect(await by.evaluate((el) => el.scrollWidth === el.clientWidth)).toBe(true);
    await expect(rows.first().getByRole("button", { name: "Прочность стекла при изгибе" })).toHaveCount(0);
    const title = rows.last().getByRole("button", { name: label, exact: true });
    const words = rows.last().locator(".docs-row__label");
    const clipped = (el: Element) => el.scrollHeight > el.clientHeight + 1;
    await expect(title).toHaveAttribute("aria-expanded", "false");
    expect(await words.evaluate(clipped)).toBe(true);
    await title.press("Enter");
    await expect(title).toHaveAttribute("aria-expanded", "true");
    expect(await words.evaluate(clipped)).toBe(false);
    await title.press("Space");
    await expect(title).toHaveAttribute("aria-expanded", "false");
    expect(await words.evaluate(clipped)).toBe(true);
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
