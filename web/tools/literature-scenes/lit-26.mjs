// lit-26. «Экспорт» of a chosen row of «Документы» (П8.16): the window names programs, not formats, and opens on
// «LaTeX · .bib»; the formats stand as small tails; one button saves, and the folder is a quiet button.
export default ({ t, open, shot }) => ({
  async "lit26-export"(page) {
    // «Экспорт» takes cards with fields only: the one card of the sample is of before them, so it gets its type here
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents"),
      async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        const items = body.items?.map((row) => (row.card && !row.type ? { ...row, type: "report" } : row));
        await route.fulfill({ response, json: { ...body, items } });
      },
    );
    await open(page, "/ui/documents");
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
    await dialog.getByRole("button", { name: t("docs.export.do.save") }).waitFor();
    await shot(page, "lit26-export", {
      latex: await dialog.locator(".uisel__value").textContent(),
    });
  },
});
