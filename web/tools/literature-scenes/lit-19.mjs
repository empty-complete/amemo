// lit-19. «Источник» of a record: the list of the known files, the page of a PDF where a passage is selected, a sheet
// with the cells dragged over. Nothing is written: the window is left as it stands.
export default ({ t, open, shot }) => ({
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
    await dialog.locator(".pdf__inner canvas").first().waitFor();
    await shot(page, "lit19-source-picker-pdf");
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
});
