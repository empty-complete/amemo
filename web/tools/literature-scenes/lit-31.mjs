// lit-31. Files in a cloud crystal: the confirmation of the publish window lists the cited files under «Файлы»,
// each with its tick «Отправить», off for a document; the source of a received record says «Сверено у автора ·
// Анна, 21 декабря»; the block «Файл» of a file in the cloud, and of one its author took back.
import { fakeCard, openCard, openSource } from "./card.mjs";

const CLOUD = {
  crystal: "team",
  crystal_id: "0193b7c2-0000-7000-8000-0000000f3101",
  remote: "https://amemo.example.org",
  stored: true,
  mine: false,
  sender: "Анна",
  may_take_back: true,
  cached: false,
  taken: 0,
};

export default ({ open, shot, team, find, t }) => ({
  async "lit31-publish-files"(page) {
    const ref = await find("Погрешность влажности В-2");
    await team.fake(page, { states: [{ state: "in_sync" }] });
    await page.route(
      (u) => /\/api\/v1\/crystals\/[^/]+\/publish\/preview$/.test(u.pathname),
      (route) => {
        const refs = route.request().postDataJSON().refs;
        const files = [
          ["Руководство_МС-1.pdf", "a"],
          ["СП 20.13330.2016.pdf", "b"],
        ].map(([name, c]) => ({
          object: `obj:0193b7c2-0000-7000-8000-0000000f0f0${c === "a" ? 1 : 2}`,
          name,
          kind: "file",
          media_type: "application/pdf",
          url: null,
          retrieved_at: null,
          send: false,
          digests: [`sha256:${c.repeat(64)}`],
        }));
        return team.json(route, {
          name: "team",
          records: refs.map((r) => ({ ref: r, label: r, kind: "parameter", person: false })),
          missing: [],
          chain: [],
          server_files: true,
          outgoing: refs.map((r) => ({
            record: r,
            revision: null,
            body: { kind: "parameter", label: { ru: "Погрешность влажности В-2: ±2 %" } },
            removed: [],
            refused: [],
            new_tags: [],
            files,
            links: [],
            mentions: [],
            mentions_total: 0,
            references: [],
            digest: `sha256:${r}`,
          })),
          digest: `sha256:${[...refs].sort().join(",")}`,
          digest_with_links: `sha256:links:${[...refs].sort().join(",")}`,
        });
      },
    );
    await open(page, `/ui/atom/${encodeURIComponent(ref)}?view=human`);
    await page.getByRole("button", { name: t("page.more"), exact: true }).click();
    await page.getByRole("menuitem", { name: t("page.send") }).click();
    await page.getByRole("menuitem", { name: team.crystal.name, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: t("team.publish.title") });
    // the files stand in the confirmation, with what leaves: «Опубликовать…» opens it
    await dialog.getByRole("button", { name: `${t("team.publish.do")}…` }).click();
    await dialog.locator('[data-testid="publish-files"]').waitFor();
    await shot(page, "lit31-publish-files");
  },
  async "lit31-source-checked"(page) {
    await page.route(
      (u) => /\/api\/v1\/records\/[^/]+$/.test(u.pathname),
      async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const response = await route.fetch();
        const body = await response.json();
        for (const s of body.sources ?? [])
          s.witness = { by: "author", name: "Анна", at: "2026-12-21T10:00:00Z" };
        return route.fulfill({ response, json: body });
      },
    );
    // a record with a quote from a file of the sample: the first of the list may have no source at all
    await open(page, `/ui/atom/${await find("Ниже −40 °C показания Т-1")}`);
    await (await openSource(page)).getByTestId("witness").first().waitFor({ timeout: 10_000 });
    await shot(page, "lit31-source-checked");
  },
  async "lit31-cloud-file"(page) {
    await fakeCard(page, { state: "in_cloud", cloud: CLOUD });
    const file = (await openCard(page, open)).getByTestId("cloud-file");
    await file.scrollIntoViewIfNeeded();
    await shot(page, "lit31-cloud-file");
    // an administrator takes the file back: the copies of the members stay with them, and the window says so first
    await file.getByRole("button", { name: t("docs_cloud.do.take_back") }).click();
    await file.getByText(t("docs_cloud.copies"), { exact: true }).waitFor();
    await shot(page, "lit31-cloud-file-take");
  },
  async "lit31-cloud-file-taken"(page) {
    await fakeCard(page, {
      state: "copy",
      cloud: { ...CLOUD, stored: false, may_take_back: false, taken: 1 },
    });
    const taken = (await openCard(page, open)).locator(".cloud-file__taken");
    await taken.waitFor();
    await taken.scrollIntoViewIfNeeded();
    await shot(page, "lit31-cloud-file-taken");
  },
});
