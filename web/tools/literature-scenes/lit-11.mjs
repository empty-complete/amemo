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
    // records open at /atom/: a miss fails the scene instead of taking a picture of the list
    await open(page, "/ui/records");
    await page.locator("a[href*='/atom/']").first().click();
    const panel = page.locator(".srcpanel").first();
    await panel.waitFor({ timeout: 5000 });
    await panel.scrollIntoViewIfNeeded();
    await shot(page, "lit11-around");
  },
});
