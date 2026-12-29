// lit-32. The cloud crystal summary shows «Изменены у вас: 300» with «Отправить»,
// «Новее в кристалле: 12» with «Обновить» and «Нужно посмотреть: 3».
export default ({ open, shot, team }) => ({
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
          counts: { same: 380, newer: 0, mine_newer: 0, sets_only: 0, look: 0, kept: 0, equal: 0 },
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
    await shot(page, "lit32-summary");
  },
});
