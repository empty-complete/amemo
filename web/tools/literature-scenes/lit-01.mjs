// lit-1. The file is not copied: the state of each version of a file, and the notice after the update.
export default ({ base, t, open, shot }) => ({
  // the page of a file says where each version lies; «Не найден» in the waiting tone, not red (П3.2)
  async "lit01-file-state"(page) {
    const { items } = await (await page.request.get(`${base}/api/v1/objects?limit=50`)).json();
    // a real document of the sample, not a stand-in that another scene uploaded (a 44-byte PNG draws a broken picture)
    const files = items.filter((o) => o.kind === "file" && o.versions.some((v) => v.digest));
    const file = files.find((o) => /\.(pdf|xlsx|docx|md)$/i.test(o.original_name ?? "")) ?? files[0];
    if (!file) throw new Error("the sample has no file");
    await open(page, `/ui/object/${file.id}`);
    await page.locator(".file-state").first().waitFor();
    await shot(page, "lit01-file-state", {
      state: await page.locator(".file-state").first().getAttribute("data-state"),
    });
    await page.route(
      (url) => url.pathname.endsWith(`/api/v1/objects/${file.id}`),
      async (route) => {
        const res = await route.fetch();
        const body = await res.json();
        body.versions = body.versions.map((v) => (v.digest ? { ...v, state: "not_found" } : v));
        return route.fulfill({ response: res, json: body });
      },
    );
    await open(page, `/ui/object/${file.id}`);
    const missing = page.locator(".file-state-not_found").first();
    await missing.waitFor();
    await shot(page, "lit01-file-state-not-found", {
      color: await missing.evaluate((el) => getComputedStyle(el).color),
    });
  },
  // once after the update, when the base already held copies; the cross closes it for good
  async "lit01-update-notice"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/settings/documents"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const res = await route.fetch();
        return route.fulfill({ response: res, json: { ...(await res.json()), earlier_copies: true } });
      },
    );
    await open(page, "/ui/");
    const notice = page.locator(".docs-notice");
    await notice.waitFor();
    await shot(page, "lit01-update-notice");
    await notice.getByRole("button", { name: t("window.close") }).click();
    await notice.waitFor({ state: "detached" });
    await open(page, "/ui/");
    if (await notice.isVisible().catch(() => false)) throw new Error("the notice came back after the cross");
    await shot(page, "lit01-update-notice-closed");
  },
});
