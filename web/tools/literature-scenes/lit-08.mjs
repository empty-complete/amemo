// lit-8. Files without a path: the line «Где лежат файлы?» and a row «Без места».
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
});
