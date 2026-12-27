// lit-5. «Файла здесь нет»: a source without a file is quiet.
export default ({ t, open, shot, find }) => ({
  // a source without a file is quiet: a dash, «Файла здесь нет», «Не сверено», the quote stays
  async "lit05-source-not-here"(page) {
    const ref = await find("Ниже −40 °C показания Т-1");
    const id = ref.split(":")[1];
    await page.route(
      // the page asks /records/atm%3A<id>: the colon comes encoded
      (url) => {
        const path = decodeURIComponent(url.pathname);
        return path.endsWith(`/api/v1/records/${ref}`) || path.endsWith(`/api/v1/records/${id}`);
      },
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const res = await route.fetch();
        const body = await res.json();
        body.sources = body.sources.map((x) => ({ ...x, verdict: "no_file" }));
        return route.fulfill({ response: res, json: body });
      },
    );
    // the file of the sample is here: the service would say so, and the panel then shows its page
    await page.route(
      (url) => /\/api\/v1\/objects\/[^/]+$/.test(url.pathname),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const res = await route.fetch();
        const body = await res.json();
        body.versions = body.versions.map((v) => (v.digest ? { ...v, state: "not_found" } : v));
        return route.fulfill({ response: res, json: body });
      },
    );
    await open(page, `/ui/atom/${ref}`, 2500);
    await page.locator("main h1").first().waitFor();
    const panel = page.locator(".srcpanel");
    if (await panel.count()) {
      await panel.first().scrollIntoViewIfNeeded();
      await panel.getByText(t("source.state.not_here")).first().waitFor();
    }
    await shot(page, "lit05-source-not-here", {
      panel: await panel.count(),
      red: await page.locator('.srcpanel .status[data-tone="bad"]').count(),
    });
  },
});
