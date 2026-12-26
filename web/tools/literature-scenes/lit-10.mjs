// lit-10a. «Хранить копию» beside «Только в файле» on the source panel: every source of the record reads as a file
// without text (a scan), so the button stands at the first one.
const noText = (value) => {
  if (Array.isArray(value)) return value.map(noText);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = k === "verdict" && v ? "no_text" : noText(v);
    return out;
  }
  return value;
};

export default ({ open, shot }) => ({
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
});
