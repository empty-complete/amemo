// Scenes of tools/ui-review.mjs for what Catalyst does at the words of a note and what he asks there
// (src/features/record/CatalystNotes.tsx). No model runs and the base stays as it is: the scene puts his line and
// his questions into the answer of the service and answers every press itself. The ids are hand-made
// (…-0000-7000-8000-…): tools/time_requests.py takes no 404 for them as a fault. The numbers begin at 170.
const made = (n) => `0193b7c2-0000-7000-8000-0000000f43${String(n).padStart(2, "0")}`;
const NOTE = "Проверить крепление мачты";
const ANNA = "Анна Белова";
const CATALYST = {
  name: null,
  uid: null,
  others: false,
  agent: "model:keeper",
  observed_model: null,
  effort: null,
};

/** What he did in one package: four things, so the line folds the last one. */
const DONE = {
  changeset: made(1),
  at: "2026-12-28T09:30:00Z",
  acts: [
    { do: "link", ref: `atm:${made(2)}`, label: "Мачта М-1" },
    { do: "tag", label: "крепление" },
    { do: "person", ref: `atm:${made(3)}`, label: ANNA, sure: false },
    { do: "folder", label: "Области" },
  ],
  left: [],
};
/** The link of the first of them, as the service gives it. */
const LINKED = {
  id: made(11),
  rel: "see_also",
  direction: "out",
  other: { ref: `atm:${made(2)}`, label: "Мачта М-1", kind: "artifact", tags: [], status: "auto_verified" },
  agent: "model:keeper",
  created_at: DONE.at,
  review_class: "accepted",
};
const WHO = { id: made(4), kind: "who", state: "open", word: "Тимур", name: "Тимур", options: [] };
const WHICH = {
  id: made(5),
  kind: "which",
  state: "open",
  word: "Анне",
  name: "Анна",
  options: [
    { ref: `atm:${made(3)}`, label: ANNA, kind: "person" },
    { ref: `atm:${made(6)}`, label: "Анна Ким", kind: "person", hint: "Монтаж" },
  ],
};

export default ({ t, open, shot, box, find, json, versionRows }) => {
  /** The address of a record: the page asks /records/atm%3A<id>, the colon comes encoded. */
  const at = (url, ref, tail = "") => decodeURIComponent(url.pathname) === `/api/v1/records/${ref}${tail}`;
  /** The answer of the service to a GET, changed by `edit`. */
  const change = (page, match, edit) =>
    page.route(match, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      return route.fulfill({ response, json: edit(await response.json()) });
    });
  /** The page of a note with his line and marks as `now` holds them; a press changes `now` as the service would. */
  const note = async (page, now) => {
    const ref = await find(NOTE);
    // what his line says is done stands on the page too, and goes with «Вернуть»
    const did = () => !!now.catalyst?.changeset;
    await change(
      page,
      (url) => at(url, ref),
      (view) => ({
        ...view,
        ...now,
        ...(did() && {
          folder: "Области",
          payload: { ...view.payload, tags: [...(view.payload.tags ?? []), "крепление"] },
          about: [...(view.about ?? []), { ref: `atm:${made(3)}`, label: ANNA, kind: "person" }],
        }),
      }),
    );
    await change(
      page,
      (url) => at(url, ref, "/links"),
      (links) => (did() ? [...links, LINKED] : links),
    );
    await page.route(
      (url) => at(url, ref, "/marks"),
      (route) => {
        now.marks = [{ id: made(7), kind: "again", state: "open" }];
        return json(route, { id: made(7) }, 201);
      },
    );
    await page.route(/\/api\/v1\/marks\/[^/]+\/answer$/, (route) => {
      now.marks = now.marks.slice(1);
      return json(route, { changeset: made(8), records: 3 });
    });
    await page.route(/\/api\/v1\/changesets\/[^/]+\/revert$/, (route) => {
      Object.assign(now, { catalyst: undefined, marks: [] });
      const back = { changeset_id: made(9), reverted: made(1), restored: [ref], links: 1 };
      return json(route, { ...back, retired: [], declined: [], skipped: [] });
    });
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    await page.locator("#rec-title").waitFor();
  };
  const press = (within, name) => within.getByRole("button", { name, exact: true }).click();

  return {
    // 170. the line under the title: what he did, the menu of a person, the wish to look again, the undo
    async "170-note-done"(page) {
      await note(page, { catalyst: DONE });
      const line = page.locator(".catline").first();
      await line.waitFor();
      await shot(page, "170-note-done", { line: await box(line) });
      await press(line, t("notes.more", { count: 1 }));
      await line.getByText("Области").waitFor();
      await shot(page, "170-note-done-all", { line: await box(line) });
      await press(line, ANNA);
      await page.getByRole("menuitem", { name: t("notes.not_person"), exact: true }).waitFor();
      await shot(page, "170-note-person");
      await page.keyboard.press("Escape");
      await press(line, t("record.look_again"));
      await page.getByRole("button", { name: t("notes.not_needed"), exact: true }).waitFor();
      await shot(page, "170-note-again");
      await press(line, t("notes.undo"));
      await page.locator(".undo", { hasText: t("notes.undone") }).waitFor();
      await shot(page, "170-note-undone");
    },

    // 171. a question «кто», the search for a person, and the answer that stands in its place with «Вернуть»; then
    // the question of two people with one name
    async "171-note-ask"(page) {
      await note(page, { marks: [WHO, WHICH] });
      const ask = page.locator(".catask");
      await ask.waitFor();
      await shot(page, "171-note-who", { ask: await box(ask) });
      await press(ask, t("notes.choose"));
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("option", { name: t("notes.add", { name: "Тимур" }), exact: true }).waitFor();
      await shot(page, "171-note-pick", { dialog: await box(dialog) });
      await press(dialog, t("window.close"));
      await dialog.waitFor({ state: "hidden" });
      await press(ask, t("notes.new"));
      await page.locator(".catask__done").waitFor();
      await shot(page, "171-note-answered");
      await ask.getByRole("button", { name: ANNA, exact: true }).waitFor();
      await shot(page, "171-note-which", { ask: await box(ask) });
    },

    // 172. nothing done: he does not write there, and one request he did not understand
    async "172-note-left"(page) {
      const left = [
        { say: "Перенеси в «Архив»", why: "rights" },
        { say: "сделай как в прошлый раз", why: "unknown" },
      ];
      await note(page, { catalyst: { ...DONE, changeset: null, acts: [], left } });
      await page.locator(".catline", { hasText: t("notes.left.rights") }).waitFor();
      await shot(page, "172-note-left");
    },

    // 173. where the line is gone: «Есть вопрос» in a row of the list, and the words in the row of his version
    async "173-note-rows"(page) {
      await change(
        page,
        (url) => url.pathname === "/api/v1/records",
        (list) => ({ ...list, items: list.items.map((one, i) => ({ ...one, asks: i === 1 })) }),
      );
      await open(page, "/ui/records");
      await page.getByText(t("recordList.asks"), { exact: true }).first().waitFor();
      await shot(page, "173-note-asks");
      const ref = await find(NOTE);
      await change(
        page,
        (url) => at(url, ref, "/versions"),
        ({ nodes: [now, ...rest], ...graph }) => {
          // the row of today says «Нынешняя»: his version stands before it
          const his = { ...now, id: made(10), code: "0f43f10", who: CATALYST, event: null, current: false };
          return {
            ...graph,
            nodes: [{ ...now, parents: [his.id] }, { ...his, did: ["link", "tag"] }, ...rest],
          };
        },
      );
      await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=versions`);
      const rows = await versionRows(page);
      await rows
        .filter({ hasText: t("versions.did.link") })
        .first()
        .waitFor();
      await shot(page, "173-note-version");
    },
  };
};
