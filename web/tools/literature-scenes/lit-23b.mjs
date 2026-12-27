// lit-23b. The window «Список»: opened from the record selection bar, Elsevier chosen, a line without a year
// and the way to its field.
// The lines are fixed here: the sample has no document cards to print, and the shot is of the window, not of a style.
const TEXT = [
  "[1] J.D. Watson, F.H.C. Crick, Molecular structure of nucleic acids, Nature 171 (1953) 737–738.",
  "[2] Г.М. Фихтенгольц, Курс дифференциального и интегрального исчисления, Физматлит, Москва, 2003.",
  "[3] V. Bush, Science, the endless frontier, United States Government Printing Office, Washington.",
];

export default ({ t, open, shot }) => ({
  async "lit23b-list"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/references/list"),
      (route) => {
        const body = route.request().postDataJSON();
        const lines = TEXT.map((text, i) => ({
          id: `atm:0000000${i}`,
          text,
          html: text,
          latex: text,
          marks: i === 2 ? ["no_year"] : [],
        }));
        return route.fulfill({
          json: {
            style: body.style,
            sorts: false,
            order: body.order,
            language: body.language,
            lines,
            text: TEXT.join("\n"),
            html: TEXT.map((line) => `<p>${line}</p>`).join("\n"),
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
    await shot(page, "lit23b-list", { lines: await dialog.locator(".refs__line").count() });
  },
});
