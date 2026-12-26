// lit-6. «Документы» and «Добавить»: the empty page, the list with the state of each file, the block «Файл».
export default ({ base, t, open, shot }) => ({
  // no documents yet: the title, «Добавить» (the path field in a browser), «Документов нет.»
  async "lit06-documents-empty"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents"),
      (route) =>
        route.request().method() === "GET"
          ? route.fulfill({ json: { items: [], cursor: null, no_card: 0 } })
          : route.continue(),
    );
    await open(page, "/ui/documents");
    await page.getByText(t("docs.empty")).waitFor();
    await shot(page, "lit06-documents-empty");
  },
  // the documents of the sample, each with where its file lies
  async "lit06-documents-list"(page) {
    await open(page, "/ui/documents");
    await page.locator(".docs-row").first().waitFor();
    await shot(page, "lit06-documents-list", {
      rows: await page.locator(".docs-row").count(),
      states: await page.locator(".docs-row .file-state").count(),
    });
  },
  // the page of a document: the block «Файл» with «Ещё» open (the fingerprint)
  async "lit06-file-block"(page) {
    const { items } = await (await page.request.get(`${base}/api/v1/objects?limit=50`)).json();
    const files = items.filter((o) => o.kind === "file" && o.versions.some((v) => v.digest));
    const file = files.find((o) => /\.pdf$/i.test(o.original_name ?? "")) ?? files[0];
    if (!file) throw new Error("the sample has no file");
    await open(page, `/ui/object/${file.id}`);
    const block = page.locator(".file-block");
    await block.waitFor();
    await block.getByRole("button", { name: t("docs.file.do.more") }).click();
    await block.locator(".file-block__more").waitFor();
    await block.scrollIntoViewIfNeeded();
    await shot(page, "lit06-file-block");
  },
});
