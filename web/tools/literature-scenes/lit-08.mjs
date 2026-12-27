// lit-8. Files without a path: the line «Где лежат файлы?» and a row «Без места»; a file dragged over the page.
export default ({ t, open, shot }) => ({
  async "lit08-where-files"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/held"),
      (route) => route.fulfill({ json: { count: 3, size: 41943040 } }),
    );
    await open(page, "/ui/documents");
    await page.getByRole("button", { name: t("docs.held.do.pick") }).waitFor();
    await shot(page, "lit08-where-files");
  },
  async "lit08-drag-over"(page) {
    await open(page, "/ui/documents");
    const files = await page.evaluateHandle(() => {
      const held = new DataTransfer();
      held.items.add(new File(["%PDF-1.7"], "Отчёт.pdf", { type: "application/pdf" }));
      return held;
    });
    await page.locator(".docs-page").dispatchEvent("dragover", { dataTransfer: files });
    await page.locator(".docs-page[data-over] .docs-drop").waitFor();
    await shot(page, "lit08-drag-over");
  },
});
