// lit-5. «Файла здесь нет»: a source without a file is quiet. The file of a source that is here: the cells of a sheet,
// «Открыть файл» and «Скачать» under it, a .docx drawn with its look.
import { docx } from "./docx.mjs";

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
  async "lit05-sheet"(page) {
    await open(page, `/ui/atom/${await find("Иней на корпусе")}`);
    const panel = page.locator(".srcpanel").first();
    const cell = panel.locator(".sheet td[data-cited]").first();
    await cell.waitFor();
    await cell.scrollIntoViewIfNeeded();
    await shot(page, "lit05-sheet");
    const file = panel.locator(".srcpanel__foot").getByRole("link", { name: t("source.open_file") });
    await file.scrollIntoViewIfNeeded();
    await shot(page, "lit05-edition-links");
  },
  async "lit05-docx"(page) {
    const ref = await find("Ниже −40 °C показания Т-1");
    let quote = "";
    await page.route(
      (url) => decodeURIComponent(url.pathname) === `/api/v1/records/${ref}`,
      async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const response = await route.fetch();
        const body = await response.json();
        quote = body.sources[0].quote;
        const file = { object_name: "Руководство МС-1.docx", media_type: null, selectors: [] };
        return route.fulfill({
          response,
          json: { ...body, sources: body.sources.map((s) => ({ ...s, ...file })) },
        });
      },
    );
    await page.route(
      (url) => /\/api\/v1\/objects\/[^/]+\/versions\/\d+\/content$/.test(url.pathname),
      (route) =>
        route.fulfill({
          contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          body: docx("4. Датчики", [
            "Датчик температуры Т-1 измеряет температуру воздуха от −40 до +60 °C.",
            quote,
            "Датчик влажности В-2 измеряет относительную влажность от 0 до 100 %.",
          ]),
        }),
    );
    await open(page, `/ui/atom/${ref}`);
    const mark = page.locator(".srcpanel .docxview__doc .docx__quote").first();
    await mark.waitFor();
    await mark.scrollIntoViewIfNeeded();
    await shot(page, "lit05-docx");
  },
});
