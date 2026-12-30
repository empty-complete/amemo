// lit-19. «Источник» of a record: the list of the known files, the page of a PDF where a passage is selected, a sheet
// with the cells dragged over. Nothing is written: the window is left as it stands.
import { fileName, pickerPdf, pickerReady } from "../../e2e/picker-pdf.ts";
import recordEn from "../../src/features/record/i18n/en.json" with { type: "json" };
import en from "../../src/i18n/en.json" with { type: "json" };

export const storage = { "lit19-source-picker-pdf-en": { "amemo.locale": "en" } };

async function editing(page, quote, height) {
  await pickerReady(page, 1, quote);
  await page.waitForFunction((height) => {
    const field = document.querySelector(".pick-pdf .pick__quote textarea");
    const bar = document.querySelector(".pick-pdf .modal__bar");
    const foot = document.querySelector(".pick-pdf .modal__foot");
    if (!field || document.activeElement !== field || !bar || !foot) return false;
    const box = field.getBoundingClientRect();
    const bottom = foot.getBoundingClientRect();
    return (
      box.top >= bar.getBoundingClientRect().bottom - 1 &&
      box.bottom <= bottom.top + 1 &&
      bottom.bottom <= height + 1
    );
  }, height);
}

async function pdfShots(page, dialog, shot, phone, language = "") {
  const name = `lit19-source-picker-pdf${language}`;
  const size = page.viewportSize();
  const line = dialog.locator('[data-page="1"] .textLayer span', { hasText: "Данные передаются" }).first();
  const field = dialog.locator(".pick__quote textarea");
  await pickerReady(page, 1);
  await line.waitFor();
  await shot(page, name);
  const width = phone ? 360 : 1024;
  await page.setViewportSize({ width, height: size.height });
  await pickerReady(page, 1);
  await line.waitFor();
  await shot(page, `${name}-${width}`, { width });
  const quote = await line.evaluate((el) => {
    window.getSelection()?.selectAllChildren(el);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return el.textContent.replace(/\s+/g, " ").trim();
  });
  await pickerReady(page, 1, quote);
  await shot(page, `${name}-selected-${width}`, { width });
  if (phone) {
    // A short viewport for editing, without pretending to draw the phone's keyboard.
    await field.focus();
    await field.press("End");
    await page.setViewportSize({ width, height: 430 });
    await editing(page, quote, 430);
    await shot(page, `${name}-edit-360`, { width, height: 430 });
    await page.setViewportSize({ width: 844, height: 390 });
    await editing(page, quote, 390);
    await shot(page, `${name}-landscape`, { width: 844, height: 390 });
    await page.setViewportSize({ width: 844, height: 220 });
    await editing(page, quote, 220);
    await shot(page, `${name}-edit-844`, { width: 844, height: 220 });
    await field.blur();
  }
  await page.setViewportSize(size);
  await pickerReady(page, 1, quote);
  await shot(page, `${name}-selected`);
}

// Only this search and the two invented files are answered here. No upload to the shared service.
async function scanShots(page, dialog, shot, other, language = "") {
  const name = `lit19-source-picker-pdf${language}`;
  const bytes = pickerPdf(3);
  const items = [2025, 2026].map((year) => ({
    id: `0193b7c2-0000-7000-8000-0000000f${year}`,
    kind: "file",
    original_name: fileName(year),
    media_type: "application/pdf",
    logical_paths: [],
    versions: [{ n: 1, state: "in_place", size: bytes.length, recorded_at: "2026-03-01T00:00:00Z" }],
  }));
  const query = "Observations_from_the_northern_tower";
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/objects") && url.searchParams.get("q") === query,
    (route) => route.fulfill({ json: { items, next_cursor: null } }),
  );
  for (const file of items) {
    const path = `/api/v1/objects/${file.id}`;
    await page.route(
      (url) => url.pathname === path,
      (route) => route.fulfill({ json: file }),
    );
    await page.route(
      (url) => url.pathname === `${path}/versions/1/content`,
      (route) => route.fulfill({ contentType: "application/pdf", body: bytes }),
    );
  }
  const search = dialog.getByRole("searchbox");
  await other.click();
  await search.fill(query);
  for (const year of [2025, 2026]) {
    await dialog.locator(".pick__list .cite", { hasText: fileName(year) }).click();
    await pickerReady(page, 1);
    const go = dialog.locator(".pdf__goto");
    await go.fill("3");
    await go.press("Enter");
    await pickerReady(page, 3);
    if (year === 2025) await shot(page, `${name}-scan`);
    await dialog.getByRole("button", { name: fileName(year), exact: true }).click();
    await dialog.locator(".pick__name", { hasText: fileName(year) }).waitFor();
    await pickerReady(page, 3);
    await shot(page, `${name}-name-${year}`);
    await other.click();
  }
  await search.clear();
}

export default ({ t, open, shot, phone }) => ({
  async "lit19-source-picker"(page) {
    await open(page, "/ui/new?kind=fact");
    await page.getByRole("button", { name: t("page.all_fields") }).click();
    await page.getByRole("button", { name: t("edit.add_source_full") }).click();
    const dialog = page.getByRole("dialog", { name: t("pick.title") });
    const file = (name) => dialog.locator(".pick__list .cite", { hasText: name }).first();
    // the manual: an imported vault may have brought a .pdf without a page to draw
    await file("Руководство_МС-1.pdf").waitFor();
    await shot(page, "lit19-source-picker");
    await file("Руководство_МС-1.pdf").click();
    await pdfShots(page, dialog, shot, phone);
    await scanShots(page, dialog, shot, dialog.getByRole("button", { name: t("pick.other") }));
    await file(".xlsx").click();
    // B4 → C6: the first cell of a row is its number
    const cell = (row, col) => dialog.locator(`.sheet tbody tr:nth-child(${row}) td:nth-of-type(${col})`);
    await cell(4, 2).dragTo(cell(6, 3));
    await dialog.locator(".sheet td[data-picked]").first().waitFor();
    await shot(page, "lit19-source-picker-sheet", {
      range: await dialog.getByRole("textbox", { name: t("pick.range") }).inputValue(),
    });
  },
  async "lit19-source-picker-pdf-en"(page) {
    await open(page, "/ui/new?kind=fact");
    await page.getByRole("button", { name: recordEn.page.all_fields }).click();
    await page.getByRole("button", { name: en.edit.add_source_full }).click();
    const dialog = page.getByRole("dialog", { name: en.pick.title, exact: true });
    await dialog.locator(".pick__list .cite", { hasText: "Руководство_МС-1.pdf" }).first().click();
    await pdfShots(page, dialog, shot, phone, "-en");
    await scanShots(page, dialog, shot, dialog.getByRole("button", { name: en.pick.other }), "-en");
  },
});
