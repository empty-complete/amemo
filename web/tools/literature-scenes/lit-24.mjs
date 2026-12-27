// lit-24. The window «Список» with «Латиницей» on: a Russian card in Latin script, marked «транслит.», and the field
// «Вставить текст статьи» open; then what ⋯ keeps beside the one button. The lines are fixed here, as in lit-23b: the
// shot is of the window.
const LINES = [
  {
    text: "[1] A.N. Kolmogorov, Lokalnaya struktura turbulentnosti v neszhimaemoy vyazkoy zhidkosti, Doklady Akademii nauk SSSR 30 (1941) 299–303. (In Russ.)",
    marks: ["translit"],
  },
  {
    text: "[2] J.D. Watson, F.H.C. Crick, Molecular structure of nucleic acids, Nature 171 (1953) 737–738.",
    marks: [],
  },
];

export default ({ t, open, shot }) => ({
  async "lit24-latin"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/references/list"),
      (route) => {
        const body = route.request().postDataJSON();
        const lines = LINES.map((line, i) => ({
          id: `atm:0000000${i}`,
          text: line.text,
          html: line.text,
          latex: line.text,
          marks: line.marks,
        }));
        return route.fulfill({
          json: {
            style: body.style,
            sorts: false,
            cyrillic: true,
            order: body.order,
            language: body.language,
            lines,
            text: LINES.map((line) => line.text).join("\n"),
            html: LINES.map((line) => `<p>${line.text}</p>`).join(""),
            latex: "\\begin{thebibliography}{9}\n\\end{thebibliography}\n",
            missing: [],
          },
        });
      },
    );
    await open(page, "/ui/records");
    await page.locator(".rows input[type=checkbox]").first().check();
    await page
      .getByRole("toolbar")
      .getByRole("button", { name: t("refs.title"), exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: t("refs.title") });
    await dialog.locator(".refs__line").first().waitFor();
    // the app's Check keeps its input under the drawn box: the label is pressed, as a person does
    await dialog
      .getByRole("checkbox", { name: t("refs.latin") })
      .locator("xpath=ancestor::label[1]")
      .click();
    const more = dialog.getByRole("button", { name: t("record.more"), exact: true });
    await more.click();
    await page.getByRole("menuitem", { name: t("refs.do.from_text") }).waitFor();
    await shot(page, "lit24-more", { deeds: await page.getByRole("menuitem").count() });
    await page.getByRole("menuitem", { name: t("refs.do.from_text") }).click();
    await dialog.getByRole("textbox", { name: t("refs.do.from_text") }).waitFor();
    await page.getByRole("menu").waitFor({ state: "detached" });
    await shot(page, "lit24-latin", { marks: await dialog.locator(".refs__mark").count() });
  },
});
