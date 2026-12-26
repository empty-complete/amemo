// lit-26. «Экспорт» of a chosen row of «Документы» (П8.16): the window names programs, not formats, and opens on
// «LaTeX · .bib»; the formats stand as small tails.
export default ({ t, open, shot }) => ({
  async "lit26-export"(page) {
    await open(page, "/ui/documents");
    const row = page
      .locator(".docs-row")
      .filter({ has: page.getByRole("checkbox") })
      .first();
    await row.getByRole("checkbox").check();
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
