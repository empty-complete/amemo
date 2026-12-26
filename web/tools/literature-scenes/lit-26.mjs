// lit-26. «Экспорт» of a chosen row of «Документы» (П8.16): the window names programs, not formats, and opens on
// «LaTeX · .bib»; the formats stand as small tails.
export default ({ t, open, shot }) => ({
  async "lit26-export"(page) {
    await open(page, "/ui/documents");
    // «Экспорт» takes cards only: a row of a file without a card (the newest rows of the sample) does not offer it
    const row = page
      .locator('.docs-row[data-card="yes"]')
      .filter({ has: page.getByRole("checkbox") })
      .first();
    // the app's Check keeps its input under the drawn box: the label is pressed, as a person does
    await row.getByRole("checkbox").locator("xpath=ancestor::label[1]").click();
    await page
      .locator(".docs-select")
      .getByRole("button", { name: t("docs.export.do.export") })
      .click();
    const dialog = page.getByRole("dialog", { name: t("docs.export.do.export") });
    await dialog.getByRole("radio", { name: t("docs.export.latex") }).waitFor();
    await shot(page, "lit26-export", {
      latex: await dialog.getByRole("radio", { name: t("docs.export.latex") }).isChecked(),
    });
  },
});
