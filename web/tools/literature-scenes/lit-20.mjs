// lit-20. «Заполнить Каталистом» of a document: the line that the first pages go to the model, before anything goes.
import { chooseRow, fakeCard, openCard } from "./card.mjs";

export default ({ t, open, shot }) => ({
  async "lit20-fill"(page) {
    await fakeCard(page);
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/fill"),
      (route) => route.fulfill({ json: { files: 1 } }),
    );
    await openCard(page, open);
    await chooseRow(page, t, t("page.fill"));
    const dialog = page.getByRole("dialog", { name: t("docs.fill.do.catalyst") });
    await dialog.getByText(t("docs.fill.one"), { exact: true }).waitFor();
    await shot(page, "lit20-fill");
  },
});
