// Scenes of tools/ui-review.mjs for the search: the window (features/find) in each of its states and the page of
// all results (features/search). Nothing here changes the base; a failure and a wait are answered by the scene.
export default ({ t, open, shot, box, idle, find, catalyst, problemJson, phone }) => {
  const rows = (page) => page.locator(".fwin .frow");
  const field = (page) => page.getByRole("search").getByRole("combobox");
  const button = (page) => page.locator('[aria-keyshortcuts~="Control+K"]').filter({ visible: true }).first();
  /** The window over «Все записи», with Catalyst connected: he is offered under the rows. */
  const over = async (page) => {
    await catalyst(page);
    await open(page, "/ui/records");
    await button(page).click();
    await field(page).waitFor();
    await rows(page).first().waitFor();
    // the pointer rests where nothing is chosen by it
    if (!phone) await page.mouse.move(2, 2);
    return field(page);
  };
  /** The picture with what a reader hears of the rows and the size of the window, one and the same in all states. */
  const look = async (page, name) => {
    await idle(page);
    await shot(page, name, {
      window: await box(page.locator(".fwin")),
      rows: await rows(page).evaluateAll((els) => els.map((el) => el.querySelector(".sr-only")?.textContent)),
    });
  };
  /** Letters in «Фильтры» and the value they find: a chip in the field. */
  const narrow = async (page, name) => {
    await field(page).fill(`/${name}`);
    await page.getByRole("option", { name, exact: true }).click();
    await page.locator(".fwin__chips .uifilter__chip").filter({ hasText: name }).waitFor();
  };
  const answers =
    (...paths) =>
    (u) =>
      paths.includes(u.pathname);

  return {
    // before typing: the last changes on a new computer, then what was opened here
    async "find-empty"(page) {
      await over(page);
      await look(page, "find-empty");
      for (const label of ["Погрешность влажности В-2", "Датчик влажности В-2"]) {
        await open(page, `/ui/atom/${encodeURIComponent(await find(label))}`);
        await page.locator("main h1").first().waitFor();
      }
      await over(page);
      await page.getByText(t("find.recent"), { exact: true }).waitFor();
      await look(page, "find-recent");
    },
    // words: the groups; a name typed whole stands above them
    async "find-typed"(page) {
      const input = await over(page);
      await input.fill("влажности");
      await look(page, "find-typed");
      await input.press("ArrowDown");
      await input.press("ArrowDown");
      await look(page, "find-typed-moved");
      await input.fill("датчик влажности В-2");
      await look(page, "find-typed-whole");
    },
    async "find-sections"(page) {
      await page.route(answers("/api/v1/people"), (route) =>
        route.fulfill({ json: { met: [{ who: "0193b000-0000-7000-8000-0000000000b0", name: "Борис" }] } }),
      );
      const input = await over(page);
      await page.locator(".fwin__tabs [data-sec=people]").waitFor();
      const tabs = page.locator(".fwin__tabs [role=tab]");
      const ids = await tabs.evaluateAll((els) => els.map((el) => el.getAttribute("data-sec")));
      for (const id of ids.filter((x) => x !== "all")) {
        await page.locator(`.fwin__tabs [data-sec=${id}]`).click();
        await look(page, `find-section-${id}`);
      }
      await page.locator(".fwin__tabs [data-sec=records]").click();
      await input.fill("датчик");
      await look(page, "find-section-typed");
    },
    // «Фильтры»: the five kinds, the values of one, letters through all of them, then the chips over the rows
    async "find-options"(page) {
      const input = await over(page);
      for (const [name, sign] of [
        ["all", "/"],
        ["author", "@"],
        ["tag", "#"],
        ["letters", "/фа"],
      ]) {
        await input.fill(sign);
        await look(page, `find-options-${name}`);
      }
      await narrow(page, "Факт");
      await look(page, "find-chips-only");
      await narrow(page, "Решение");
      await input.fill("датчик");
      await look(page, "find-chips");
    },
    async "find-nothing"(page) {
      const input = await over(page);
      await input.fill("щщщщщ");
      await page.getByText(t("find.nothing"), { exact: true }).waitFor();
      await look(page, "find-nothing");
      await narrow(page, "Факт");
      await input.fill("щщщщщ");
      await page.getByRole("option", { name: t("filters.clear"), exact: true }).waitFor();
      await look(page, "find-nothing-chips");
    },
    // the search breaks and breaks again; then there is no service at all
    async "find-failed"(page) {
      const input = await over(page);
      let gone = false;
      await page.route(answers("/api/v1/find", "/api/v1/search"), (route) =>
        gone ? route.abort() : route.fulfill(problemJson(503, "unavailable")),
      );
      await input.fill("датчик");
      await page
        .getByRole("alert")
        .filter({ hasText: t("region.search") })
        .waitFor();
      await look(page, "find-failed");
      await page
        .getByRole("dialog")
        .getByRole("button", { name: t("find.retry"), exact: true })
        .click();
      await page
        .getByRole("alert")
        .filter({ hasText: t("find.again") })
        .waitFor();
      await look(page, "find-failed-again");
      gone = true;
      await input.fill("новая");
      await page
        .getByRole("alert")
        .filter({ hasText: t("find.offline") })
        .waitFor();
      await look(page, "find-offline");
    },
    // the first answer has not come: grey rows
    async "find-waiting"(page) {
      let answer = () => {};
      const asked = new Promise((resolve) => {
        answer = () => resolve(undefined);
      });
      await open(page, "/ui/records");
      await page.route(answers("/api/v1/find", "/api/v1/suggest"), async (route) => {
        await asked;
        await route.fallback().catch(() => {});
      });
      await button(page).click();
      await page.locator(".fwin__grey").first().waitFor();
      await shot(page, "find-waiting", { window: await box(page.locator(".fwin")) });
      answer();
      await rows(page).first().waitFor();
    },
    // «Новая вкладка» of the program: the same window, what is chosen opens in the new tab
    async "find-tab"(page) {
      await page.addInitScript(() => {
        const app = { core: { invoke: async () => null }, window: { getCurrentWindow: () => ({}) } };
        Object.assign(window, { __TAURI__: app });
      });
      const input = await over(page);
      await input.fill("новая вкладка");
      await page.getByRole("option", { name: "Новая вкладка", exact: true }).click();
      await page.getByRole("combobox", { name: t("find.in_tab"), exact: true }).waitFor();
      await rows(page).first().waitFor();
      await look(page, "find-tab");
    },
    // the page of all results, its menu «Фильтры» and the chips under the title
    async results(page) {
      await open(page, `/ui/search?q=${encodeURIComponent("датчик")}`);
      const hits = page.locator(".sres .rowgrid a");
      await hits.first().waitFor();
      await shot(page, "results", { hits: await hits.count() });
      const filters = page.locator("main").getByRole("button", { name: t("filters.title"), exact: true });
      const menu = page.locator(".sres__menu");
      const option = (name) => menu.getByRole("option", { name, exact: true });
      await filters.click();
      await option(t("find.by.kind")).waitFor();
      await shot(page, "results-filters", { button: await box(filters), menu: await box(menu) });
      await option(t("find.by.author")).click();
      await option(t("search.scope_agents")).click();
      await option(`${t("search.scope_agents")}, ${t("find.on")}`).waitFor();
      await idle(page);
      await shot(page, "results-filters-author", { menu: await box(menu) });
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      await idle(page);
      await shot(page, "results-chips");
    },
    async "results-nothing"(page) {
      await open(page, `/ui/search?q=${encodeURIComponent("щщщщщ")}`);
      await page.locator(".sres__none").waitFor();
      await shot(page, "results-nothing");
      await page.route(answers("/api/v1/search"), (route) => route.fulfill(problemJson(503, "unavailable")));
      await open(page, `/ui/search?q=${encodeURIComponent("датчик")}`);
      await page.locator("main").getByRole("alert").waitFor();
      await shot(page, "results-failed");
    },
  };
};
