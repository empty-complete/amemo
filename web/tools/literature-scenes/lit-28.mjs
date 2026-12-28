// lit-28. «Найти в сети»: what leaves the computer before the press, one sure match, several that are not sure, a set that is
// being asked and its answers; «Отозванные» with the list, without it and with the count. The registries are stood in
// for: nothing goes to the network.
import { CARD, chooseRow, fakeCard, openCard } from "./card.mjs";

const JOB = "0193b7c2-0000-7000-8000-0000000f2910";
const AT = "2026-12-26T10:00:00Z";
const row = (n) => `0193b7c2-0000-7000-8000-0000000f292${n}`;
/** The documents of the set: the title, the author, the year. */
const SET = [
  ["Ветровая нагрузка на навесные фасады", "Иванов", "2019"],
  ["Снеговые мешки на кровлях со ступенями", "Петрова", "2021"],
  ["Заметки к расчёту кронштейнов", null, null],
].map(([label, author, year], i) => ({ id: row(i), label, author, year }));

const match = (line, sure) => ({ csl: { title: line }, line, score: sure ? 100 : 40, sure });
const SURE = match(
  "Иванов П., Smith A. Ветровая нагрузка на навесные фасады // Строительная механика. 2019. Т. 12. С. 45–58.",
  true,
);
const NOT_SURE = [
  "Иванов П. Ветровая нагрузка на фасады высотных зданий // Жилищное строительство. 2017. № 4. С. 11–16.",
  "Smith A. Wind loads on ventilated façades // Journal of Wind Engineering. 2018. Vol. 180. P. 21–34.",
  "Иванов П. Навесные фасады: нагрузки и воздействия. М., 2020. 164 с.",
].map((line) => match(line, false));
const reply = (card, label, state, to, candidates) => ({ card, label: { ru: label }, state, to, candidates });
const found = (card, label, candidates) => reply(card, label, "found", "doi", candidates);

const answer = (state, total, results) => ({
  job: {
    id: JOB,
    kind: "lookup",
    state,
    total,
    done: results.length,
    failed: 0,
    started_at: AT,
    stopped_at: null,
    finished_at: state === "done" ? AT : null,
  },
  results,
});

export default ({ t, open, shot }) => {
  const LOOK = { name: t("docs.lookup.do.look"), exact: true };
  /** POST /documents/lookup: without `search` and `job` it only says what would leave. */
  const lookup = (page, recipients, results) =>
    page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/lookup"),
      (route) => {
        const { cards, search, job } = route.request().postDataJSON();
        return route.fulfill({ json: search || job ? results() : { recipients, cards: cards.length } });
      },
    );

  return {
    async "lit28-lookup"(page) {
      await fakeCard(page);
      let candidates = [SURE];
      await lookup(page, [{ to: "doi", count: 1 }], () =>
        answer("done", 1, [found(CARD, SET[0].label, candidates)]),
      );
      await openCard(page, open);
      const dialog = page.getByRole("dialog", { name: t("docs.lookup.do.look") });
      const search = dialog.getByRole("button", { name: t("docs.lookup.do.search") });
      await chooseRow(page, t, t("page.look_up"));
      await dialog.locator(".lookup__line").waitFor();
      await shot(page, "lit28-lookup");
      await search.click();
      await dialog.getByRole("button", { name: t("docs.lookup.do.right"), exact: true }).waitFor();
      await shot(page, "lit28-lookup-sure");
      // «Не то» closes the window; asked again, the registry knows three works and is sure of none
      await dialog.getByRole("button", { name: t("docs.lookup.do.wrong") }).click();
      candidates = NOT_SURE;
      await chooseRow(page, t, t("page.look_up"));
      await search.click();
      await dialog.locator(".lookup__list li").nth(2).waitFor();
      await shot(page, "lit28-lookup-several");
    },

    async "lit28-lookup-set"(page) {
      await page.route(
        (url) => url.pathname.endsWith("/api/v1/documents"),
        (route) =>
          route.fulfill({
            json: {
              items: SET.map(({ id, label, author, year }) => ({
                id,
                card: id,
                object: null,
                version: null,
                label,
                name: null,
                type: "article-journal",
                author,
                year,
                status: "draft",
                state: null,
                kind: null,
                size: null,
                pages: null,
                records: 0,
                proposals: 0,
                zotero: null,
              })),
              cursor: null,
              no_card: 0,
            },
          }),
      );
      const second = "Петрова О. Снеговые мешки на кровлях со ступенями // Строительная механика. 2021.";
      const results = [
        found(SET[0].id, SET[0].label, [SURE]),
        found(SET[1].id, SET[1].label, [match(second, true)]),
        reply(SET[2].id, SET[2].label, "nothing", "title", []),
      ];
      let over = false;
      const recipients = [
        { to: "doi", count: 2 },
        { to: "title", count: 1 },
      ];
      await lookup(page, recipients, () =>
        over ? answer("done", 3, results) : answer("running", 3, results.slice(0, 1)),
      );
      await open(page, "/ui/documents");
      const boxes = page.locator(".docs-row").getByRole("checkbox");
      await boxes.nth(2).waitFor({ state: "attached" });
      // the app's Check keeps its input under the drawn box: the label is pressed, as a person does
      for (let i = 0; i < 3; i++) await boxes.nth(i).locator("xpath=ancestor::label[1]").click();
      await page.locator(".docs-select").getByRole("button", LOOK).click();
      const dialog = page.getByRole("dialog", { name: t("docs.lookup.do.look") });
      await dialog.locator(".lookup__line").nth(1).waitFor();
      await shot(page, "lit28-lookup-set");
      await dialog.getByRole("button", { name: t("docs.lookup.do.search") }).click();
      await dialog.getByText(t("docs.lookup.asked", { done: 1, total: 3 }), { exact: true }).waitFor();
      await shot(page, "lit28-lookup-set-running");
      over = true;
      await dialog.locator(".lookup__list li").nth(2).waitFor();
      await shot(page, "lit28-lookup-set-found");
    },

    async "lit28-retractions"(page) {
      await page.route(
        (url) => url.pathname.endsWith("/api/v1/documents/retractions/check"),
        (route) =>
          route.request().postDataJSON().via
            ? route.fulfill({
                json: {
                  checked: 40,
                  retracted: [row(0), row(1)],
                  written: 2,
                  proposals: 0,
                  source: "https://api.crossref.org",
                  fetched: AT,
                },
              })
            : route.fulfill({
                status: 503,
                contentType: "application/problem+json",
                body: JSON.stringify({
                  type: "about:blank",
                  title: "offline",
                  status: 503,
                  code: "lookup_offline",
                  dois: 40,
                }),
              }),
      );
      await open(page, "/ui/documents");
      await page
        .locator(".docs-page__head")
        .getByRole("button", { name: t("docs.do.more") })
        .click();
      await page.getByRole("button", { name: t("docs.retract.do.open") }).click();
      const dialog = page.getByRole("dialog", { name: t("docs.retract.do.open") });
      const check = dialog.getByRole("button", { name: t("docs.retract.do.check") });
      await check.waitFor();
      await shot(page, "lit28-retractions");
      // the list did not come: the same button sends the DOIs to Crossref, and the line says so
      await check.click();
      await dialog.getByRole("alert").waitFor();
      await shot(page, "lit28-retractions-offline");
      await check.click();
      await dialog.getByRole("status").waitFor();
      await shot(page, "lit28-retractions-found");
    },
  };
};
