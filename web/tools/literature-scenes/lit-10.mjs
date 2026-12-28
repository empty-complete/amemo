// lit-10a. «Хранить копию» beside «Только в файле», at the source beside its record: every source of the record reads
// as a file without text (a scan), so the button stands at the first one.
// lit-10b. «Копии: …» and «Убрать копии» with its count in the settings; the backup with «С файлами» and the notice.
import { openSource } from "./card.mjs";

export default ({ t, open, openPlace, shot, find }) => ({
  async "lit10-only-in-file"(page) {
    await page.route(
      // the record alone: a session asked through the test gets no cookie of the person, and the button is hers
      (url) => decodeURIComponent(url.pathname).startsWith("/api/v1/records/"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        const body = await response.json();
        if (!Array.isArray(body.sources)) return route.fulfill({ response, json: body });
        const sources = body.sources.map((x) => ({ ...x, verdict: "no_text" }));
        return route.fulfill({ response, json: { ...body, sources } });
      },
    );
    // a record with a quote from a file of the sample: the first of the list may have no source at all
    await open(page, `/ui/atom/${await find("Ниже −40 °C показания Т-1")}`);
    const source = await openSource(page);
    await source.getByRole("button", { name: t("docs.file.do.keep") }).waitFor({ timeout: 10_000 });
    await shot(page, "lit10-only-in-file");
    await page.route(
      (url) => /\/api\/v1\/objects\/[^/]+\/versions\/\d+\/copy$/.test(url.pathname),
      (route) => route.fulfill({ json: {} }),
    );
    await source.getByRole("button", { name: t("docs.file.do.keep") }).click();
    await source.getByText(t("docs.file.kept")).waitFor();
    await shot(page, "lit10-copy-kept");
  },
  async "lit10-copies-settings"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/copies"),
      (route) => route.fulfill({ json: { files: 214, bytes: 3_328_599_654 } }),
    );
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/copies/preview"),
      (route) => route.fulfill({ json: { will: 180, nowhere: 34, drives: ["C:", "D:"] } }),
    );
    await openPlace(page, "documents");
    const settings = page.locator(".setwin");
    await settings.getByRole("button", { name: t("docs.copies.do.remove") }).click();
    await settings
      .getByText(t("docs.copies.will", { count: 180 }))
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    await shot(page, "lit10-copies-settings");
  },
  async "lit10-backup-notice"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/backups/outside"),
      (route) => route.fulfill({ json: { outside_files: 4812 } }),
    );
    await open(page, "/ui/base");
    await page.getByText(t("basepage.details")).click();
    const notice = page.locator(".backup-files__notice");
    await notice.waitFor({ timeout: 5000 });
    await notice.scrollIntoViewIfNeeded();
    await shot(page, "lit10-backup-notice");
  },
});
