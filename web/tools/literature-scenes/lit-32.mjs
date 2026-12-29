// lit-32. The cloud crystal summary shows «Документы изменены у вас: 300» with «Отправить»,
// «Документы новее в кристалле: 12» with «Обновить» and «Документы, нужно посмотреть: 3», above the same rows of
// records.
export default ({ open, shot, t, team }) => ({
  async "lit32-summary"(page) {
    await team.fake(page, { states: [{ state: "in_sync", role: "member" }] });
    await page.route(
      (u) => u.pathname.endsWith(`/api/v1/crystals/${team.crystal.id}/versions`),
      (route) =>
        team.json(route, {
          crystal: team.crystal,
          running: null,
          done: 0,
          total: 812,
          shared: 412,
          counts: { same: 380, newer: 18, mine_newer: 9, sets_only: 0, look: 5, kept: 0, equal: 0 },
          documents: { changed: 300, newer: 12, look: 3 },
          stamp: "stamp-32",
          synced_at: new Date().toISOString(),
          later: false,
          last: null,
          exposes: { chats: [], catalyst: false },
        }),
    );
    await open(page, "/ui/");
    await team.storage(page);
    await page.locator(`[data-to="storage/c-${team.crystal.id}"]`).click();
    const row = page.locator("[data-team-crystal]").first();
    await row.locator(".settings__row", { hasText: "300" }).waitFor();
    const title = t("versions.summary.title", { crystal: team.crystal.name });
    const lines = row.getByRole("group", { name: title });
    await lines.getByRole("button", { name: t("versions.summary.open") }).click();
    await lines.locator(".settings__row", { hasText: t("versions.summary.newer") }).waitFor();
    await shot(page, "lit32-summary");
  },
});
