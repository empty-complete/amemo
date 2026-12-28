// lit-11. The text around a quote: about 300 characters on each side, quieter than the quote. Beside a record it takes
// the place of the page, so the file of the source is away here.
import { awayFile, openSource } from "./card.mjs";

export default ({ open, shot, find }) => ({
  async "lit11-around"(page) {
    // a record with a quote from a file of the sample: the first of the list may have no source at all
    const ref = await find("Ниже −40 °C показания Т-1");
    await awayFile(page, ref);
    await page.route(
      (url) => /\/api\/v1\/objects\/[^/]+\/around$/.test(url.pathname),
      (route) =>
        route.fulfill({
          json: {
            around: {
              page: 1,
              before: "Скорость ветра на площадке измерялась в течение трёх зимних месяцев. ",
              after: " Порывы до 18 м/с отмечены в январе. Данные сверены с метеостанцией.",
            },
          },
        }),
    );
    await open(page, `/ui/atom/${ref}`);
    await (await openSource(page)).locator(".srcpanel__around").first().waitFor({ timeout: 10_000 });
    await shot(page, "lit11-around");
  },
});
