// lit-11. The text around a quote in the source panel: about 300 characters on each side, quieter than the quote.
export default ({ open, shot }) => ({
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
    await open(page, "/ui/records");
    const first = page.locator("a[href*='/record/']").first();
    if (await first.count()) await first.click();
    await page
      .locator(".srcpanel")
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    await shot(page, "lit11-around");
  },
});
