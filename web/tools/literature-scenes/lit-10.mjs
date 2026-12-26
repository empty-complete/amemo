// lit-10a. «Хранить копию» beside «Только в файле» on the source panel: every source of the record reads as a file
// without text (a scan), so the button stands at the first one.
// lit-10b. «Копии: …» and «Убрать копии» with its count in the settings; the backup with «С файлами» and the notice.
const noText = (value) => {
  if (Array.isArray(value)) return value.map(noText);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = k === "verdict" && v ? "no_text" : noText(v);
    return out;
  }
  return value;
};

export default ({ t, open, shot }) => ({
  async "lit10-only-in-file"(page) {
    await page.route(
      (url) => url.pathname.startsWith("/api/v1/"),
      async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        const text = await response.text();
        if (!text.includes('"verdict"')) return route.fulfill({ response, body: text });
        return route.fulfill({ response, json: noText(JSON.parse(text)) });
      },
    );
    await open(page, "/ui/records");
    const first = page.locator("a[href*='/record/']").first();
    if (await first.count()) await first.click();
    await page
      .locator(".srcpanel")
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    await shot(page, "lit10-only-in-file");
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
    await open(page, "/ui/records");
    await page
      .getByRole("navigation", { name: t("nav.sections") })
      .getByRole("button", { name: /(Профиль|Profile)$/ })
      .click()
      .catch(() => {});
    const settings = page.getByRole("dialog");
    await settings
      .getByRole("button", { name: t("docset.title"), exact: true })
      .press("Enter")
      .catch(() => {});
    await settings
      .getByRole("button", { name: t("docs.copies.do.remove") })
      .click()
      .catch(() => {});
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
    await page
      .getByRole("status")
      .first()
      .waitFor({ timeout: 5000 })
      .catch(() => {});
    await shot(page, "lit10-backup-notice");
  },
});
