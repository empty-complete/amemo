// lit-25. Settings → «Библиография» → «Стили»: the table with its three buttons and the line of credit under it
// (П2.10), and the window «Ещё стили» with a search over the names that come with amemo (no network: the names are in
// the package).
async function openStyles(page, t, openPlace) {
  await openPlace(page, "documents/library");
  const set = page.getByRole("group", { name: t("styles.title"), exact: true });
  await set.locator(".styles-table tbody tr").first().waitFor();
  return set;
}

export default ({ t, openPlace, shot }) => ({
  async "lit25-styles"(page) {
    const set = await openStyles(page, t, openPlace);
    await set.locator(".styles-set__credit").scrollIntoViewIfNeeded();
    await shot(page, "lit25-styles", { rows: await set.locator(".styles-table tbody tr").count() });
  },
  async "lit25-more-styles"(page) {
    const set = await openStyles(page, t, openPlace);
    await set.getByRole("button", { name: t("styles.do.more") }).click();
    const more = page.getByRole("dialog", { name: t("styles.do.more") });
    await more.getByRole("searchbox", { name: t("styles.search") }).fill("nature");
    await more.locator(".styles-more__row").first().waitFor();
    await shot(page, "lit25-more-styles", { rows: await more.locator(".styles-more__row").count() });
  },
});
