// lit-7. A folder as one job with a count: «Прочитано 214 из 3 000» and «Стоп».
export default ({ t, open, shot }) => ({
  async "lit07-job"(page) {
    const job = {
      id: "0193b7c2-5e1a-7d40-9f2e-0000000000f7",
      kind: "folder",
      state: "running",
      total: 3000,
      done: 210,
      failed: 4,
      started_at: "2026-12-26T10:00:00+00:00",
      stopped_at: null,
      finished_at: null,
    };
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/jobs"),
      (route) => route.fulfill({ json: { items: [job] } }),
    );
    await open(page, "/ui/documents");
    await page
      .locator(".job-bar")
      .getByRole("button", { name: t("docs.jobs.do.stop") })
      .waitFor();
    await shot(page, "lit07-job");
  },
});
