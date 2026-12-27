// lit-34b. «Обновить» in the Zotero section: the line «Новых: 12 · Изменено: 3 · Ушло: 2» after a refresh.
import { view, zoteroSection } from "./lit-34a.mjs";

const done = {
  id: "01900000-0000-7000-8000-000000000034",
  state: "done",
  total: 314,
  done: 314,
  failed: 0,
  result: {
    new: 12,
    known: 302,
    changed: 3,
    gone: 2,
    gone_known: true,
    refresh: true,
    attachments: 55,
    files_known: 1,
    failed: 0,
    complete: true,
  },
  started_at: "2026-12-26T09:00:00Z",
  finished_at: "2026-12-26T09:00:04Z",
};

export default ({ openPlace, shot }) => ({
  async "lit34b-zotero-result"(page) {
    await zoteroSection(page, openPlace, () => view({ state: "ready", version: "10.0.11" }, done));
    await page.locator(".zotero__result").waitFor();
    await shot(page, "lit34b-zotero-result");
  },
});
