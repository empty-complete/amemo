// lit-9. A file that is not found (the block «Файл» with «Указать» and «Найти») and «Проверить файлы» under «Ещё».
export default ({ t, open, shot }) => ({
  async "lit09-check-files"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/check"),
      (route) => route.fulfill({ json: { not_found: 3, changed: 1 } }),
    );
    await open(page, "/ui/documents");
    await page
      .locator(".docs-page__head")
      .getByRole("button", { name: t("docs.do.more") })
      .click();
    await page.getByRole("button", { name: t("docs.do.check") }).click();
    await page.getByRole("status").first().waitFor();
    await shot(page, "lit09-check-files");
  },
});
