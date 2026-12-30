// lit-28. «Найти в сети»: what leaves the computer before the press, one sure match, several that are not sure, a set
// that is being asked and its answers; «Отозванные» with the list, without it and with the count. The registries are
// stood in for: nothing goes to the network.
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
      const dialog = page.getByRole("dialog", { name: t("docs.lookup.heading") });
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
      const which = page.getByRole("dialog", { name: t("docs.lookup.which") });
      await which.getByRole("radio").nth(2).waitFor();
      await shot(page, "lit28-lookup-several");
    },
  };
};
