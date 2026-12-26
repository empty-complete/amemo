// lit-31. Files in a cloud crystal: the confirmation of the publish window lists the cited files under «Файлы»,
// each with its tick «Отправить файл», off for a document; the source panel of a received record says «Сверено у
// автора · Анна, 21 декабря».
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
    await page.getByRole("button", { name: t("record.more") }).click();
    await page.getByRole("menuitem", { name: t("team.publish.menu") }).click();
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
    // records open at /atom/: a miss fails the scene instead of taking a picture of the list
    await open(page, "/ui/records");
    await page.locator("a[href*='/atom/']").first().click();
    const witness = page.locator('[data-testid="witness"]').first();
    await witness.waitFor({ timeout: 5000 });
    await witness.scrollIntoViewIfNeeded();
    await shot(page, "lit31-source-checked");
  },
});
