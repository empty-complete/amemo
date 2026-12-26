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
  async "lit09-not-found"(page) {
    // every file version reads «Не найден»: the block «Файл» shows «Указать» and «Найти»
    await page.route(
      (url) => url.pathname.startsWith("/api/v1/objects/") || url.pathname.startsWith("/api/v1/documents"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        const text = await response.text();
        if (!text.includes('"state"')) return route.fulfill({ response, body: text });
        return route.fulfill({
          response,
          body: text.replace(/"state":"(in_place|copy|no_place)"/g, '"state":"not_found"'),
        });
      },
    );
    await open(page, "/ui/documents");
    const first = page.locator("a[href*='/object/'], a[href*='/document/']").first();
    if (await first.count()) await first.click();
    await page
      .getByRole("button", { name: t("docs.file.do.find") })
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    await shot(page, "lit09-not-found");
  },
});
