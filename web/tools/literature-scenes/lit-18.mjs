// lit-18. The screen of a document card: the header with «Черновик» and «Верно», the form read as values, two
// proposals with «Принять все», and the DOI as a link because the file is not here. The replies of the service are
// stood in for: the sample has no card with proposals.
const CARD = "0193b7c2-5e1a-7d40-9f2e-00000000c418";
const BIB = {
  type: "article-journal",
  title: "Ветровая нагрузка на навесные фасады",
  author: [
    { family: "Иванов", given: "Пётр" },
    { family: "Smith", given: "Anna" },
  ],
  "container-title": "Строительная механика",
  volume: "12",
  page: "45–58",
  DOI: "10.1234/wind.2019",
  language: "ru",
};

export default ({ t, open, shot }) => ({
  async "lit18-card"(page) {
    const json = (body) => (route) => route.fulfill({ json: body });
    await page.route(
      (url) => url.pathname.includes("/api/v1/records/") && url.pathname.includes(CARD),
      json({
        ref: `atm:${CARD}`,
        target: "atom",
        revision: 2,
        payload: { kind: "document", label: { ru: BIB.title }, bib: BIB, sources: [] },
        status: "auto_verified",
        review_state: "none",
        recorded_at: "2026-12-26T10:00:00Z",
        agent: "person:owner",
        sources: [],
        open_items: [],
      }),
    );
    await page.route(
      (url) => url.pathname.endsWith(`/api/v1/documents/${CARD}`),
      json({
        id: CARD,
        card: CARD,
        revision: "0193b7c2-5e1a-7d40-9f2e-00000000c419",
        label: BIB.title,
        type: "article-journal",
        status: "draft",
        bib: BIB,
        bib_en: null,
        bib_by: {},
        records: 0,
        proposals: 2,
        files: [],
      }),
    );
    await page.route(
      (url) => url.pathname.endsWith(`/api/v1/documents/${CARD}/proposals`),
      json({
        items: [
          {
            id: "0193b7c2-5e1a-7d40-9f2e-00000000c41a",
            card: CARD,
            origin: "zotero",
            created: "2026-12-26T10:00:00Z",
            fields: [{ name: "issued", value: { "date-parts": [[2019]] }, current: null }],
          },
          {
            id: "0193b7c2-5e1a-7d40-9f2e-00000000c41b",
            card: CARD,
            origin: "agent",
            created: "2026-12-26T10:01:00Z",
            fields: [{ name: "issue", value: "3", current: null }],
          },
        ],
      }),
    );
    await open(page, `/ui/atom/atm:${CARD}`);
    await page.getByRole("button", { name: t("docs.proposal.do.all") }).waitFor();
    await shot(page, "lit18-card");
  },
});
