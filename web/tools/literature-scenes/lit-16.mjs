// lit-16. A program asks for a file outside the documents folder: «Claude Code просит: paper.pdf».
export default ({ t, open, shot }) => ({
  async "lit16-request"(page) {
    await page.route(
      (url) => url.pathname.endsWith("/api/v1/documents/requests"),
      (route) =>
        route.fulfill({
          json: {
            items: [
              {
                id: "0193b7c2-5e1a-7d40-9f2e-0000000000f1",
                name: "paper.pdf",
                path: "/home/ann/Загрузки/paper.pdf",
                client: "Claude Code",
                asked: "2026-12-26T10:00:00Z",
              },
            ],
          },
        }),
    );
    await open(page, "/ui/documents");
    // «Добавить» of the line «Запросы файлов», not the one of the page head
    await page
      .getByRole("region", { name: t("docs.request.title") })
      .getByRole("button", { name: t("docs.request.do.add") })
      .waitFor();
    await shot(page, "lit16-request");
  },
});
