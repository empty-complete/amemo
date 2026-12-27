// lit-11. The text around a quote in the source panel: about 300 characters on each side, quieter than the quote.
export default ({ open, shot, find }) => ({
  async "lit11-around"(page) {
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
    // a record with a quote from a file of the sample: the first of the list may have no source at all
    await open(page, `/ui/atom/${await find("Ниже −40 °C показания Т-1")}`);
    const panel = page.locator(".srcpanel").first();
    await panel.locator(".srcpanel__around").first().waitFor({ timeout: 10_000 });
    await panel.scrollIntoViewIfNeeded();
    await shot(page, "lit11-around");
  },
});
