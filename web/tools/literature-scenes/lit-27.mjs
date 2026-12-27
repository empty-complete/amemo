// lit-27. «Импорт» under «Ещё» of «Документы» (literature 8.2): a chosen .bib shows how many are new, the first entries
// as read, a line that could not be read and, because of it, the menu «Кодировка»; nothing is written before
// «Добавить 3».
const BIB =
  '@article{muller2019,\n  author = {M{\\"u}ller, Hans and Smith, John},\n' +
  "  title = {Thermal bridges in glass facades},\n  journal = {Building and Environment},\n  year = {2019}\n}\n\n" +
  "@book{ivanov2015,\n  author = {{Иванов И. И.}},\n  title = {{Стекло в строительстве}},\n  year = {2015}\n}\n\n" +
  "@article{broken, title = {Never closed\n\n" +
  "@misc{gost111,\n  title = {{ГОСТ 111-2014 Стекло листовое}},\n  number = {ГОСТ 111-2014},\n" +
  "  entrysubtype = {standard},\n  year = {2014}\n}\n";

export default ({ t, open, shot }) => ({
  async "lit27-import"(page) {
    await open(page, "/ui/documents");
    await page
      .locator(".docs-page__head")
      .getByRole("button", { name: t("docs.do.more") })
      .click();
    await page.getByRole("button", { name: t("docs.import.do.import"), exact: true }).click();
    const dialog = page.getByRole("dialog", { name: t("docs.import.do.import") });
    await dialog.getByLabel(t("docs.do.choose")).setInputFiles({
      name: "references.bib",
      mimeType: "application/x-bibtex",
      buffer: Buffer.from(BIB),
    });
    await dialog.getByRole("button", { name: t("docs.import.do.add", { count: 3 }) }).waitFor();
    await shot(page, "lit27-import", {
      entries: 3,
      unread: await dialog.getByText(t("docs.import.unread", { count: 1 })).isVisible(),
    });
  },
});
