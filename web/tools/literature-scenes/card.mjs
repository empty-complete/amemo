// The page of a document card for the scenes that need a state no document of the sample has: the record, the card and
// its one file are answered here, as lit-18 does it. The ids are hand-made (…-0000-7000-8000-…): tools/time_requests.py
// takes no 404 for them as a fault. Not a scene file: index.mjs reads only lit-NN.mjs.
export const CARD = "0193b7c2-0000-7000-8000-0000000f2901";
export const FILE = "0193b7c2-0000-7000-8000-0000000f2902";
const REVISION = "0193b7c2-0000-7000-8000-0000000f2903";
const DIGEST = `sha256:${"c4".repeat(32)}`;
const NAME = "Иванов, Smith — Ветровая нагрузка.pdf";
const BIB = {
  type: "article-journal",
  title: "Ветровая нагрузка на навесные фасады",
  author: [
    { family: "Иванов", given: "Пётр" },
    { family: "Smith", given: "Anna" },
  ],
  "container-title": "Строительная механика",
  issued: { "date-parts": [[2019]] },
  volume: "12",
  page: "45–58",
  DOI: "10.1234/wind.2019",
  language: "ru",
};

/** The answers of the service about the card; `state` — where its file is, `cloud` — what a cloud crystal says of it. */
export async function fakeCard(page, { state = "in_place", cloud } = {}) {
  const answer = (match, body) => page.route(match, (route) => route.fulfill({ json: body }));
  const file = { size: 1_843_200, digest: DIGEST, state };
  await answer((url) => url.pathname.includes("/api/v1/records/") && url.pathname.includes(CARD), {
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
  });
  await answer((url) => url.pathname.endsWith(`/api/v1/documents/${CARD}`), {
    id: CARD,
    card: CARD,
    revision: REVISION,
    label: BIB.title,
    type: BIB.type,
    status: "checked",
    bib: BIB,
    bib_en: null,
    bib_by: {},
    records: 0,
    proposals: 0,
    files: [{ object: FILE, version: 1, name: NAME, kind: "file", pages: 14, ...file }],
  });
  await answer((url) => url.pathname.endsWith(`/api/v1/documents/${CARD}/proposals`), { items: [] });
  await answer((url) => url.pathname.endsWith(`/api/v1/documents/${CARD}/highlights`), {
    failed: false,
    highlights: [],
  });
  await answer((url) => url.pathname.endsWith(`/api/v1/objects/${FILE}`), {
    id: FILE,
    kind: "file",
    original_name: NAME,
    media_type: "application/pdf",
    logical_paths: [`Статьи/${NAME}`],
    versions: [{ n: 1, recorded_at: "2026-12-20T10:00:00Z", ...file }],
    pages: 14,
    cited_by: [],
    agents: false,
    cards: [{ id: `atm:${CARD}`, label: BIB.title, part: null, short: "Иванов, Smith 2019" }],
    ...(cloud ? { cloud } : {}),
  });
}

/** Opens the page of the card; the block «Файл» stands on it when all the answers have come. */
export async function openCard(page, open) {
  await open(page, `/ui/atom/atm:${CARD}`);
  await page.locator(".card-page .file-block").waitFor();
  return page.locator(".card-page");
}
