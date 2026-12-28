// lit-9. A file that is not found (the block «Файл» with «Указать» and «Найти») and «Проверить файлы» under «Ещё»;
// «Указать» at another file with its «Ещё файл», «Найти» that offers another file of the same work.
import { CARD, FILE, fakeCard, openFile } from "./card.mjs";

const NEW = "0193b7c2-0000-7000-8000-0000000f2904";
const QUOTES = { found: 5, total: 6 };

/** A file that is not found, neither at its place nor nearby: the buttons of its block and their form. */
async function lostFile(page, open, t) {
  await fakeCard(page, { state: "not_found" });
  await page.route(
    (url) => url.pathname.endsWith(`/api/v1/objects/${FILE}/versions/1/content`),
    (route) => route.fulfill({ status: 404 }),
  );
  const block = await openFile(page, open);
  await block.getByRole("button", { name: t("docs.do.choose") }).click();
  return block.locator(".file-block__find");
}

export default ({ t, open, shot }) => ({
  async "lit09-check-files"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/check"),
      (route) => route.fulfill({ json: { not_found: 3, changed: 1 } }),
    );
    await open(page, "/ui/documents");
    await page
      .locator(".docs-page__head")
      .getByRole("button", { name: t("docs.do.more") })
      .click();
    await page.getByRole("button", { name: t("docs.do.check") }).click();
    await page.getByRole("status").first().waitFor();
    await shot(page, "lit09-check-files");
  },
  async "lit09-not-found"(page) {
    // every file version reads «Не найден»: the block «Файл» shows «Указать» and «Найти»
    await page.route(
      (url) => url.pathname.startsWith("/api/v1/objects/") || url.pathname.startsWith("/api/v1/documents"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        const text = await response.text();
        if (!text.includes('"state"')) return route.fulfill({ response, body: text });
        return route.fulfill({
          response,
          body: text.replace(/"state":"(in_place|copy|no_place)"/g, '"state":"not_found"'),
        });
      },
    );
    await open(page, "/ui/documents");
    const first = page.locator("a[href*='/object/'], a[href*='/document/']").first();
    if (await first.count()) await first.click();
    await page
      .getByRole("button", { name: t("docs.do.choose") })
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    await shot(page, "lit09-not-found");
  },
  async "lit09-other-file"(page) {
    const block = await lostFile(page, open, t);
    await page.route(
      (url) => url.pathname.endsWith(`/api/v1/objects/${FILE}/versions/1/place`),
      (route) =>
        route.fulfill({
          status: 409,
          contentType: "application/problem+json",
          body: JSON.stringify({ type: "about:blank", title: "other", status: 409, code: "other_file" }),
        }),
    );
    const file = { id: NEW, version: 1, name: "wind.pdf", created: true, changing: false, pages: 14 };
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/add"),
      (route) => route.fulfill({ json: { added: [file], refused: [] } }),
    );
    await page.route(
      (url) => url.pathname.endsWith(`/api/v1/documents/${CARD}/files`),
      (route) => route.fulfill({ json: { added: true, quotes: QUOTES } }),
    );
    await block.getByRole("button", { name: t("docs.file.do.locate") }).click();
    const form = block.locator("form");
    await form.getByRole("textbox", { name: t("docs.path") }).fill("/home/user/Статьи/wind.pdf");
    await form.getByRole("button", { name: t("docs.file.do.locate") }).click();
    await block.getByText(t("docs.file.other"), { exact: true }).waitFor();
    await block.scrollIntoViewIfNeeded();
    await shot(page, "lit09-other-file");
    await block.getByRole("button", { name: t("docs.file.do.another_file") }).click();
    await block.getByText(t("docs.find.quotes", QUOTES), { exact: true }).waitFor();
    await shot(page, "lit09-another-file");
  },
  async "lit09-same-work"(page) {
    const block = await lostFile(page, open, t);
    const label = "Ветровая нагрузка на навесные фасады";
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/find"),
      (route) =>
        route.fulfill({
          json: { found: 1, total: 3, other: [{ id: NEW, card: CARD, label, name: "wind.pdf" }] },
        }),
    );
    await block.getByRole("button", { name: t("docs.file.do.find") }).click();
    const form = block.locator("form");
    await form.getByRole("textbox", { name: t("docs.path") }).fill("/home/user/Статьи");
    await form.getByRole("button", { name: t("docs.file.do.find") }).click();
    const same = block.locator(".file-block__same");
    await same.waitFor();
    await same.scrollIntoViewIfNeeded();
    await shot(page, "lit09-same-work");
  },
});
