// lit-17a. The list of «Документы»: documents of every kind, the filters, the search and «Без карточки» with
// «Создать» for the files of the sample, which came before cards (П3.1: the states there are; П12.2).
export default ({ t, open, shot }) => ({
  async "lit17a-documents"(page) {
    await open(page, "/ui/documents");
    await page.locator(".docs-row").first().waitFor();
    await page.locator(".docs-filters").waitFor();
    await shot(page, "lit17a-documents", {
      rows: await page.locator(".docs-row").count(),
      filters: await page.locator(".docs-filter").count(),
      noCard: await page.getByText(t("docs.do.create")).count(),
    });
  },
});
