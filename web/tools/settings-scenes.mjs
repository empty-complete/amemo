// Scenes of tools/ui-review.mjs for the frame of the settings: what the search finds and what it does not, the marks
// of a row, a service that does not answer. The places and their pages one after another are in the scene 12-settings.
export default ({ t, openPlace, shot, box }) => {
  const win = (page) => page.locator(".setwin");
  const field = (page) => win(page).getByRole("searchbox", { name: t("settings.find"), exact: true });
  /** The name of a found row, the line under it and the control or «›» at its end. */
  const hits = (page) =>
    win(page)
      .locator(".setlist > li")
      .evaluateAll((rows) =>
        rows.map((row) => ({
          name: row.querySelector(".setitem__name")?.textContent,
          way: row.querySelector(".setitem__sub")?.textContent ?? "",
          height: row.getBoundingClientRect().height,
        })),
      );
  return {
    async "200-settings-search"(page) {
      await openPlace(page, "menu");
      await field(page).fill("вид");
      await win(page).locator(".setlist > li").first().waitFor();
      await shot(page, "200-settings-search", { hits: await hits(page) });
      await field(page).fill("нет такой");
      await win(page).getByText(t("settings.none"), { exact: true }).waitFor();
      await shot(page, "200-settings-search-none");
    },
    async "201-settings-marks"(page) {
      await openPlace(page, "documents");
      const mark = win(page).locator(".setview__page .infotip__btn").first();
      await mark.click();
      await win(page).locator(".infotip[data-open] .infotip__text").waitFor();
      await shot(page, "201-settings-mark-open", { mark: await box(mark) });
    },
    // nobody answers: the program asks by itself every few seconds, so the line comes without a press
    async "202-settings-lost"(page) {
      await openPlace(page, "general");
      await win(page).locator(".setview__page .settings__row").first().waitFor();
      await page.route("**/api/v1/**", (route) => route.abort());
      const line = win(page).locator(".setlost");
      await line.waitFor({ timeout: 30_000 });
      await shot(page, "202-settings-lost", { line: await box(line) });
    },
  };
};
