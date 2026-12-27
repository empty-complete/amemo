// lit-37. «Отправить в Zotero»: «Создать 28», «Уже есть: 12», the choice «Файлы» with «С файлами» chosen and the line
// before the press that says where the files go. The answers are the page's own (route): nothing is sent.
import { view, zoteroSection } from "./lit-34a.mjs";

const read = {
  id: "01900000-0000-7000-8000-000000000037",
  state: "done",
  total: 40,
  done: 40,
  failed: 0,
  result: { new: 40, known: 0, attachments: 28, files_known: 0, failed: 0, complete: true },
  started_at: "2026-12-26T09:00:00Z",
  finished_at: "2026-12-26T09:00:02Z",
};

/** ui-review's t() gives the text as written: the count goes in here. */
const fill = (text, count) => text.replace("{{count}}", String(count));

export default ({ t, openPlace, shot }) => ({
  async "lit37-send"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/zotero/send/preview"),
      (route) =>
        route.fulfill({
          json: { create: 28, there: 12, files: 28, bytes: 146_800_640, linkable: 3, group: false },
        }),
    );
    await zoteroSection(page, openPlace, () => view({ state: "ready", version: "10.0.11" }, read));
    await page.getByRole("button", { name: t("zotero.do.send"), exact: true }).click();
    const dialog = page.locator(".zsend");
    await dialog.getByText(fill(t("zotero.send.there"), 12), { exact: true }).waitFor();
    await shot(page, "lit37-send", {
      create: await dialog.getByRole("button", { name: fill(t("zotero.send.do.create"), 28) }).count(),
    });
  },
});
