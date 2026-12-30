// What several scenes of the literature share: the place beside a record with its source, a source whose file is away,
// and the page of a document for the scenes that need a state no document of the sample has: the record, the card and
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

/** The first source of the open record, in the place beside: its line under the text opens it. */
export async function openSource(page) {
  await page.locator(".rec__from .golink").first().click();
  const source = page.locator(".beside .srcpage");
  await source.waitFor();
  return source;
}

/** The file of every source of the record `ref` is away: the check of the source says so, and so does the file. */
export async function awayFile(page, ref) {
  const id = ref.split(":")[1];
  await page.route(
    // the page asks /records/atm%3A<id>: the colon comes encoded
    (url) => {
      const path = decodeURIComponent(url.pathname);
      return path.endsWith(`/api/v1/records/${ref}`) || path.endsWith(`/api/v1/records/${id}`);
    },
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const res = await route.fetch();
      const body = await res.json();
      body.sources = body.sources.map((x) => ({ ...x, verdict: "no_file" }));
      return route.fulfill({ response: res, json: body });
    },
  );
  // the file of the sample is here: the service would say so, and its page would then be shown
  await page.route(
    (url) => /\/api\/v1\/objects\/[^/]+$/.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const res = await route.fetch();
      const body = await res.json();
      body.versions = body.versions.map((v) => (v.digest ? { ...v, state: "not_found" } : v));
      return route.fulfill({ response: res, json: body });
    },
  );
}

/** The page of an invented card: its record in the shape of a stored one of the sample, whose crystal and rights it
 * takes, and nothing that hangs on it. The colon of `atm:` comes encoded. */
export async function fakeRecord(page, ref, own) {
  const under = (url, tail = "") => decodeURIComponent(url.pathname) === `/api/v1/records/${ref}${tail}`;
  await page.route(
    (url) => under(url),
    async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const records = `${new URL(route.request().url()).origin}/api/v1/records`;
      const { items } = await (await route.fetch({ url: `${records}?limit=1` })).json();
      const real = await route.fetch({ url: `${records}/${encodeURIComponent(items[0].ref)}` });
      const view = await real.json();
      for (const key of ["versions", "version_count", "merge", "catalyst", "marks", "about", "ancestors"])
        delete view[key];
      const json = { ...view, attachments: [], revision_id: REVISION, ...own, ref };
      return route.fulfill({ json });
    },
  );
  const answer = (match, json) =>
    page.route(match, (route) =>
      route.request().method() === "GET" ? route.fulfill({ json }) : route.fallback(),
    );
  const { kind, label } = own.payload;
  await answer((url) => under(url, "/links"), []);
  await answer((url) => under(url, "/history"), { ref, events: [] });
  await answer((url) => under(url, "/properties"), {
    format: "amem.card/2",
    record: { ref, label: label.ru, kind },
    fields: [],
    extra: [],
    summary: {},
  });
  await answer((url) => under(url, "/derived"), {
    ref,
    revision: 1,
    text: "",
    can_edit: false,
    as_parent: [],
    as_child: null,
    molecules: [],
    labels: {},
  });
  await answer((url) => url.pathname === "/api/v1/similar" && url.searchParams.get("ref") === ref, {
    items: [],
  });
  await answer((url) => url.pathname === "/api/v1/records" && url.searchParams.get("about") === ref, {
    items: [],
    next_cursor: null,
    kinds: [],
  });
}

/** The answers of the service about the card: `state` — where its file is, `cloud` — what a cloud crystal says. */
export async function fakeCard(page, { state = "in_place", cloud } = {}) {
  const answer = (match, body) => page.route(match, (route) => route.fulfill({ json: body }));
  const file = { size: 1_843_200, digest: DIGEST, state };
  await fakeRecord(page, `atm:${CARD}`, {
    target: "atom",
    revision: 2,
    payload: { kind: "document", label: { ru: BIB.title }, bib: BIB, sources: [] },
    status: "auto_verified",
    review_state: "none",
    recorded_at: "2026-12-26T10:00:00Z",
    agent: "person:owner",
    sources: [{ object: FILE, object_name: NAME, object_kind: "file", object_version: 1, selectors: [] }],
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

/** Opens the page of the document; its answer has come when the line of its file says the size or the state. */
export async function openCard(page, open) {
  await open(page, `/ui/atom/atm:${CARD}`);
  await page.locator(".rec__sources .rec__from .muted").waitFor();
  return page.locator(".rec__page");
}

/** A row of «⋯» of the page. */
export async function chooseRow(page, t, name) {
  await page
    .locator(".rec__tools")
    .getByRole("button", { name: t("page.more"), exact: true })
    .click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/** Opens the page of its file: the block «Файл» with all that is done with a file. */
export async function openFile(page, open) {
  await open(page, `/ui/object/${FILE}`);
  const block = page.locator(".file-block");
  await block.waitFor();
  return block;
}
