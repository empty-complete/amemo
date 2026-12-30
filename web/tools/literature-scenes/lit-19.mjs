// lit-19. «Источник» of a record: the list of the known files, the page of a PDF where a passage is selected, a sheet
// with the cells dragged over. Nothing is written: the window is left as it stands.
import recordEn from "../../src/features/record/i18n/en.json" with { type: "json" };
import en from "../../src/i18n/en.json" with { type: "json" };

export const storage = { "lit19-source-picker-pdf-en": { "amemo.locale": "en" } };

async function pdfShots(page, dialog, shot, phone, language = "") {
  const name = `lit19-source-picker-pdf${language}`;
  const size = page.viewportSize();
  const line = dialog.locator('[data-page="1"] .textLayer span', { hasText: "Данные передаются" }).first();
  const field = dialog.locator(".pick__quote textarea");
  const ready = () => dialog.locator('.pdf__doc[aria-busy="false"]').waitFor();
  await ready();
  await line.waitFor();
  await shot(page, name);
  const width = phone ? 360 : 1024;
  await page.setViewportSize({ width, height: size.height });
  await ready();
  await line.waitFor();
  await shot(page, `${name}-${width}`, { width });
  await line.evaluate((el) => {
    window.getSelection()?.selectAllChildren(el);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await line.locator("mark.q").waitFor();
  await shot(page, `${name}-selected-${width}`, { width });
  if (phone) {
    // A short viewport for editing, without pretending to draw the phone's keyboard.
    await field.focus();
    await field.press("End");
    await page.setViewportSize({ width, height: 430 });
    await shot(page, `${name}-edit-360`, { width, height: 430 });
    await field.blur();
  }
  await page.setViewportSize(size);
  await ready();
  await line.locator("mark.q").waitFor();
  await shot(page, `${name}-selected`);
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
    await dialog.getByRole("button", { name: t("pick.other") }).click();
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
  },
});
