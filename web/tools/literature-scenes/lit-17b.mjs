// lit-17b. Chosen rows of «Документы»: the bar with «Верно», «Убрать», «Удалить» and «Снять» over the list.
export default ({ t, open, shot }) => ({
  async "lit17b-selection"(page) {
    await open(page, "/ui/documents");
    const boxes = page.locator(".docs-row").getByRole("checkbox");
    await boxes.first().waitFor();
    const n = Math.min(await boxes.count(), 2);
    // the app's Check keeps its input under the drawn box: the label is pressed, as a person does
    for (let i = 0; i < n; i++) await boxes.nth(i).locator("xpath=ancestor::label[1]").click();
    await page.locator(".docs-select").waitFor();
    await shot(page, "lit17b-selection", {
      chosen: n,
      remove: await page.locator(".docs-select").getByText(t("docs.do.remove")).count(),
    });
    // the next scene sees no choice
    await page
      .locator(".docs-select")
      .getByRole("button", { name: t("docs.do.clear") })
      .click();
  },
});
