// lit-34a. The Zotero section of the settings: turned on, Zotero ready, two collections and a group; then Zotero
// closed. The answers are the page's own (route): the shared service stays switched off and asks no Zotero.
export const view = (zotero, job) => ({
  enabled: true,
  picked: ["C2D3E4F5"],
  whole: false,
  notes: false,
  read_at: job ? "2026-12-26T09:00:00Z" : null,
  groups: [{ library: "group:42", enabled: true, read_at: null }],
  job,
  zotero,
});

/** Answer /zotero with what answer() gives at the moment, two collections and two groups; then open the section. */
export async function zoteroSection(page, open, answer) {
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/zotero"),
    (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer()) }),
  );
  await page.route(
    (url) => url.pathname.endsWith("/api/v1/zotero/collections"),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          collections: [
            { key: "C6D7E8F9", name: "Reading list", parent: null },
            { key: "C2D3E4F5", name: "Фасады", parent: null },
          ],
          groups: [
            { library: "group:42", name: "Лаборатория фасадов" },
            { library: "group:57", name: "Glass Standards" },
          ],
        }),
      }),
  );
  const show = async () => {
    await open(page, "/ui/settings");
    await page.locator(".setview__sec").filter({ hasText: "Zotero" }).first().click();
    await page.locator(".zotero").waitFor();
    await page.waitForTimeout(500);
  };
  await show();
  return show;
}

export default ({ t, open, shot }) => ({
  async "lit34a-zotero-settings"(page) {
    let answer = view({ state: "ready", version: "10.0.11" }, null);
    const show = await zoteroSection(page, open, () => answer);
    await page.getByText(t("zotero.whole"), { exact: true }).waitFor();
    await shot(page, "lit34a-zotero-settings");
    answer = view({ state: "closed", version: null }, null);
    await show();
    await page.getByText(t("zotero.closed"), { exact: true }).waitFor();
    await shot(page, "lit34a-zotero-closed");
  },
});
