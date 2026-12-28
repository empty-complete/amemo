// lit-5. The source of a record, in the place beside. «Файла здесь нет»: a source without a file is quiet. The file of
// a source that is here: the cells of a sheet, a .docx drawn with its look.
import { awayFile, openSource } from "./card.mjs";
import { docx } from "./docx.mjs";

export default ({ t, open, shot, find }) => ({
  // a source without a file is quiet: a dash, «Файла здесь нет», «Не сверено», the quote stays
  async "lit05-source-not-here"(page) {
    const ref = await find("Ниже −40 °C показания Т-1");
    await awayFile(page, ref);
    await open(page, `/ui/atom/${ref}`, 2500);
    const source = await openSource(page);
    await source.getByText(t("source.state.not_here")).first().waitFor();
    await shot(page, "lit05-source-not-here", {
      red: await page.locator('.beside .status[data-tone="bad"]').count(),
    });
  },
  async "lit05-sheet"(page) {
    await open(page, `/ui/atom/${await find("Иней на корпусе")}`);
    const cell = (await openSource(page)).locator(".sheet td[data-cited]").first();
    await cell.waitFor();
    await cell.scrollIntoViewIfNeeded();
    await shot(page, "lit05-sheet");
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
    const mark = (await openSource(page)).locator(".docxview__doc .docx__quote").first();
    await mark.waitFor();
    await mark.scrollIntoViewIfNeeded();
    await shot(page, "lit05-docx");
  },
});
