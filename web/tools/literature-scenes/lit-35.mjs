// lit-35. A document from Zotero: the block «Файл» with «В Zotero», and the quiet line «В корзине Zotero.» while its
// item lies in Zotero's trash. The answer of the object is the page's own (route): the shared service asks no Zotero.
export default ({ base, t, open, shot }) => ({
  async "lit35-zotero-trash"(page) {
    const { items } = await (await page.request.get(`${base}/api/v1/objects?limit=50`)).json();
    const files = items.filter((o) => o.kind === "file" && o.versions.some((v) => v.digest));
    const file = files.find((o) => /\.pdf$/i.test(o.original_name ?? "")) ?? files[0];
    if (!file) throw new Error("the sample has no file");
    await page.route(
      (url) => url.pathname.endsWith(`/api/v1/objects/${file.id}`),
      async (route) => {
        const res = await route.fetch();
        const body = await res.json();
        body.zotero = { library: "user", item: "R2S3T4U5", attachment: "K2L3M4N5", trash: true };
        return route.fulfill({ response: res, json: body });
      },
    );
    await open(page, `/ui/object/${file.id}`);
    const block = page.locator(".file-block");
    await block.getByText(t("zotero.trash"), { exact: true }).waitFor();
    await block.scrollIntoViewIfNeeded();
    await shot(page, "lit35-zotero-trash", {
      link: await block.locator(".file-block__zotero").getAttribute("href"),
    });
  },
});
