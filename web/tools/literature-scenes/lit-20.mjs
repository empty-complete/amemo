// lit-20. «Каталист» on a document card: the line that the first pages go to the model, before anything goes.
import { fakeCard, openCard } from "./card.mjs";

export default ({ t, open, shot }) => ({
  async "lit20-fill"(page) {
    await fakeCard(page);
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/fill"),
      (route) => route.fulfill({ json: { files: 1 } }),
    );
    const card = await openCard(page, open);
    await card.getByRole("button", { name: t("docs.fill.do.catalyst"), exact: true }).click();
    const dialog = page.getByRole("dialog", { name: t("docs.fill.do.catalyst") });
    await dialog.getByText(t("docs.fill.one"), { exact: true }).waitFor();
    await shot(page, "lit20-fill");
  },
});
