// Документы и их карточки (литература, lit-15): строки страницы «Документы», карточка, типы, предложения, «Верно»,
// «Создать», «Убрать», «Вернуть». Документ любого рода (книга, стандарт, отчёт, каталог, письмо) — строка и
// карточка, также когда о нём известно мало; файл старой базы без карточки — строка по имени. GET /documents
// с offset — прежний список файлов боковой панели (до lit-17b). Забота о документах — care.ts, эти же строки.
import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { db, graphEdges } from "./db";
import { CLOUD_REF } from "./versions";

type S = components["schemas"];
export type Row = S["DocumentRow"];
type Proposal = S["CardProposal"];

const id = (n: number) => `0190f0a0-0000-7000-8000-${String(n).padStart(12, "0")}`;
const obj = (n: number) => `0190f0b0-0000-7000-8000-${String(n).padStart(12, "0")}`;

function row(n: number, over: Partial<Row>): Row {
  return {
    id: id(n),
    card: id(n),
    object: obj(n),
    version: 1,
    label: "",
    name: null,
    type: "document",
    author: null,
    year: null,
    status: "draft",
    state: "in_place",
    kind: "file",
    size: 1_200_000,
    pages: 12,
    records: 0,
    proposals: 0,
    digest: null,
    ...over,
  };
}

const START: Row[] = [
  row(1, {
    label: "Ветровая нагрузка на фасад",
    name: "wind-2019.pdf",
    type: "article-journal",
    author: "Иванов",
    year: "2019",
    status: "checked",
    records: 14,
  }),
  row(2, {
    label: "СП 20.13330.2016 Нагрузки и воздействия",
    name: "sp20.pdf",
    type: "standard",
    year: "2016",
    records: 3,
    proposals: 1,
    pages: 96,
  }),
  row(3, {
    label: "Метеостанции",
    name: "meteo.pdf",
    type: "book",
    author: "Петров",
    year: "1985",
    state: "copy",
  }),
  row(4, {
    label: "Отчёт об испытаниях кронштейнов",
    name: "report.pdf",
    type: "report",
    state: "not_found",
  }),
  row(5, {
    label: "Каталог анкеров 2024",
    name: "anchors.pdf",
    type: "pamphlet",
    state: "no_place",
    digest: "a".repeat(64),
  }),
  row(6, { label: "Письмо о сроках поставки", name: "letter.pdf", type: "personal_communication", pages: 1 }),
  // известно только имя файла
  row(7, { label: "scan_0042", name: "scan_0042.pdf", type: "document", pages: 3 }),
  // карточка без файла: добавлена по DOI
  row(8, {
    label: "10.1234/wind.2020.1",
    object: null,
    version: null,
    type: "document",
    state: "no_file",
    kind: null,
    size: null,
    pages: null,
  }),
  // файл старой базы без карточки
  row(9, { id: obj(9), card: null, label: "old-notes.pdf", name: "old-notes.pdf", type: null, status: null }),
];

let rows: Row[] = START.map((r) => ({ ...r }));
let removed: Row[] = [];
let proposals: Proposal[] = [];
const resetProposals = () => {
  proposals = [
    {
      id: "0190f0c0-0000-7000-8000-000000000001",
      card: id(2),
      origin: "zotero",
      created: "2026-12-26T10:00:00Z",
      fields: [{ name: "publisher", value: "Минстрой России", current: null }],
    },
  ];
};
resetProposals();

/** Моки к исходному виду (тесты). */
export function resetDocuments() {
  rows = START.map((r) => ({ ...r }));
  removed = [];
  documentRows.zotero = null;
  documentRows.style = "ieee";
  resetProposals();
}

/** The rows as the care of documents counts and changes them. */
export const documentRows = {
  zotero: null as S["ZoteroSettings"] | null,
  style: "ieee",
  get listed() {
    return rows;
  },
  get removed() {
    return removed;
  },
  get proposals() {
    return proposals;
  },
  set(next: Row[]) {
    rows = next;
    if (db.show) {
      db.show.documents = rows;
      proposals = db.show.proposals ?? [];
      db.show.proposals = proposals;
    }
  },
};

/** «Создать»: a card for every file without one; how many. */
export function makeCards() {
  let created = 0;
  rows = rows.map((r) => {
    if (r.card !== null) return r;
    created++;
    const n = 100 + created;
    return { ...r, id: id(n), card: id(n), type: "document", status: "draft" };
  });
  return created;
}

export const FILTERS: Record<string, (r: Row) => boolean> = {
  all: () => true,
  drafts: (r) => r.card !== null && r.status !== "checked" && !r.cloud,
  scans: (r) => !!r.scan,
  no_card: (r) => !r.card,
  zotero_trash: (r) => !!r.zotero?.trash,
  not_found: (r) => r.state === "not_found",
  copy: (r) => r.state === "copy",
  proposals: (r) => r.proposals > 0,
  no_place: (r) => r.state === "no_place",
};

function list(url: URL): S["DocumentRows"] {
  if (db.show) for (const row of rows) row.records = citedBy(row.id).length;
  const name = url.searchParams.get("filter") ?? "all";
  const filter = FILTERS[name] ?? (() => true);
  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  const limit = Number(url.searchParams.get("limit") ?? 50);
  const cursor = url.searchParams.get("cursor");
  const from: Row[] = name === "removed" ? removed.map((r) => ({ ...r, state: null, status: null })) : rows;
  const found = from
    .filter(filter)
    .filter((r) => !q || [r.label, r.name, r.author].some((v) => v?.toLowerCase().includes(q)));
  const start = cursor ? found.findIndex((r) => r.id === cursor) + 1 : 0;
  const items = found.slice(start, start + limit);
  const more = start + limit < found.length;
  return {
    items,
    cursor: more ? (items.at(-1)?.id ?? null) : null,
    no_card: cursor ? null : rows.filter((r) => r.card === null).length,
  };
}

export function bibliography(r: Row) {
  const saved = db.show && db.views[`atm:${r.card}`]?.payload;
  const bib = saved && "bib" in saved ? (saved.bib as Record<string, unknown>) : {};
  return {
    ...bib,
    type: r.type ?? "document",
    ...(r.status ? { title: r.label } : {}),
    ...(db.show && r.author ? { author: [{ literal: r.author }] } : {}),
    ...(db.show && r.year ? { issued: { "date-parts": [[Number(r.year)]] } } : {}),
  };
}

function card(r: Row): S["DocumentCard"] {
  const path =
    db.show && r.object ? db.objects[r.object]?.logical_paths[0] : `D:\\Документы\\${r.name ?? r.label}`;
  return {
    id: r.id,
    card: r.card ?? r.id,
    revision: r.id.replace("0190f0a0", "0190f0d0"),
    label: r.label,
    type: r.type,
    status: r.status === "checked" ? "checked" : "draft",
    bib: bibliography(r),
    bib_en: null,
    bib_by: r.status ? { title: "file" } : {},
    records: db.show ? citedBy(r.id).length : r.records,
    proposals: r.proposals,
    files:
      r.object && r.kind
        ? [
            {
              object: r.object,
              version: r.version ?? 1,
              name: r.name ?? r.label,
              kind: r.kind,
              size: r.size,
              pages: r.pages,
              digest: null,
              state: r.state,
              ...(r.state === "no_place" || !path ? {} : { path }),
              ...(r.name === "scan_0042.pdf" ? { scan: true } : {}),
            },
          ]
        : [],
  };
}

export const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, ...extra },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const TYPES: S["DocumentTypes"] = {
  items: [
    {
      code: "article",
      csl: "article-journal",
      genre: null,
      name: { ru: "Статья", en: "Article" },
      fields: ["author", "title", "container-title", "issued", "volume", "issue", "page", "DOI"],
    },
    {
      code: "book",
      csl: "book",
      genre: null,
      name: { ru: "Книга", en: "Book" },
      fields: [
        "author",
        "editor",
        "title",
        "edition",
        "publisher-place",
        "publisher",
        "issued",
        "number-of-pages",
        "ISBN",
      ],
    },
    {
      code: "standard",
      csl: "standard",
      genre: null,
      name: { ru: "Стандарт", en: "Standard" },
      fields: [
        "number",
        "title",
        "genre",
        "status",
        "publisher-place",
        "publisher",
        "issued",
        "number-of-pages",
      ],
    },
    {
      code: "report",
      csl: "report",
      genre: null,
      name: { ru: "Отчёт", en: "Report" },
      fields: ["title", "publisher", "author", "publisher-place", "issued", "number-of-pages"],
    },
    {
      code: "catalogue",
      csl: "pamphlet",
      genre: null,
      name: { ru: "Каталог", en: "Catalogue" },
      fields: ["title", "publisher", "issued", "number", "number-of-pages"],
    },
    {
      code: "letter",
      csl: "personal_communication",
      genre: null,
      name: { ru: "Письмо", en: "Letter" },
      fields: ["title", "author", "issued", "number", "number-of-pages"],
    },
    {
      code: "document",
      csl: "document",
      genre: null,
      name: { ru: "Документ", en: "Document" },
      fields: ["title", "publisher", "issued", "number", "number-of-pages"],
    },
  ],
};

const available: S["ReferenceStyle"] = {
  id: "apa",
  name: "APA",
  name_en: "APA",
  origin: "added",
  sorts: true,
  own_locale: false,
};

function styles(): S["ReferenceStyles"] {
  if (db.show?.styles) return { last: documentRows.style, styles: db.show.styles };
  const styles: S["ReferenceStyle"][] = [
    {
      id: "ieee",
      name: "IEEE",
      name_en: "IEEE",
      origin: "shipped",
      purpose: null,
      example: "[1] 2020.",
      sorts: false,
      own_locale: false,
    },
  ];
  if (db.show)
    styles.push({
      id: "gost-2018",
      name: "ГОСТ Р 7.0.100–2018",
      name_en: "GOST R 7.0.100–2018",
      origin: "shipped",
      purpose: "list",
      sorts: true,
      own_locale: true,
      example: "Белова А. Наблюдения на метеоплощадке. — 2022.",
    });
  if (db.show) db.show.styles = styles;
  return { last: documentRows.style, styles };
}

function includeStyle(style: S["ReferenceStyle"], replace = false) {
  const table = styles();
  const existing = table.styles.find((s) => s.id === style.id);
  if (existing && !replace) return problem(409, "style_known");
  if (existing) table.styles.splice(table.styles.indexOf(existing), 1);
  table.styles.push(style);
  db.save();
  return HttpResponse.json({ ...table, added: [style] });
}

export function citedBy(id: string) {
  const file = rows.find((r) => r.card === id)?.object ?? id;
  return db.records
    .filter((r) => !db.show || r.ref !== CLOUD_REF)
    .filter((r) => db.views[r.ref]?.sources.some((s) => s.object === file))
    .map(({ ref, label }) => ({ id: ref.slice(4), label }));
}

async function setZotero({ request }: { request: Request }) {
  const state = documentRows.zotero;
  if (!state) return;
  const { groups: _groups, ...fields } = (await request.json()) as Partial<S["ZoteroSettings"]>;
  return HttpResponse.json(Object.assign(state, fields));
}

export function selected(refs?: string[]) {
  if (!refs) return rows;
  const wanted = new Set(refs.map((ref) => ref.replace(/^atm:/, "")));
  return rows.filter((r) => wanted.has(r.id) || citedBy(r.id).some((item) => wanted.has(item.id)));
}

function references(input: Partial<S["ReferenceList"]> & { refs?: string[] }): S["ReferenceList"] {
  const { style = documentRows.style, order = "cited", language = "ru" } = input;
  const cited = [...selected(input.refs)];
  if (order === "alpha") cited.sort((a, b) => (a.author ?? "").localeCompare(b.author ?? ""));
  const lines = cited.map((r, i): S["ReferenceLine"] => {
    const prefix = style === "ieee" ? `[${i + 1}] ` : "";
    const text = `${prefix}${r.author}. ${r.label}. ${r.year}.`;
    const html = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const marks: S["ReferenceLine"]["marks"] = r.status === "draft" ? ["draft"] : [];
    return { id: `atm:${r.card}`, text, html, latex: text, marks };
  });
  return {
    style,
    order,
    language,
    sorts: style !== "ieee",
    cyrillic: true,
    lines,
    missing: [],
    text: lines.map((l) => l.text).join("\n"),
    html: lines.map((l) => `<p>${l.html}</p>`).join(""),
    latex: lines.map((l) => l.latex).join("\n"),
  };
}

export const handlersDocuments = [
  http.get("*/api/v1/references/styles", () => HttpResponse.json(styles())),
  http.post("/api/v1/references/styles/fetch", async ({ request }) => {
    if (!db.show) return;
    const { id } = (await request.json()) as { id: string };
    return id === available.id ? includeStyle(available) : problem(503, "style_offline");
  }),
  http.post("/api/v1/references/styles", async ({ request }) => {
    if (!db.show) return;
    const { body, replace } = (await request.json()) as { body: string; replace: boolean };
    const name = body.match(/<title>([^<]+)<\/title>/)?.[1];
    const id = body
      .match(/<id>([^<]+)<\/id>/)?.[1]
      ?.split("/")
      .at(-1);
    if (!name || !id || !body.includes("<bibliography")) return problem(422, "style_broken");
    return includeStyle({ ...available, id, name, name_en: name }, replace);
  }),
  http.delete("/api/v1/references/styles/:id", ({ params }) => {
    if (!db.show) return;
    const table = styles();
    const removed = table.styles.find((s) => s.id === params.id);
    if (!removed || table.styles.length <= 1) return problem(409, "style_last");
    table.styles.splice(table.styles.indexOf(removed), 1);
    if (removed.id === table.last) documentRows.style = table.styles[0]?.id ?? "ieee";
    db.show.hiddenStyles ??= [];
    db.show.hiddenStyles.push(removed);
    db.save();
    return HttpResponse.json({ ...styles(), removed });
  }),
  http.post("/api/v1/references/styles/:id/undo", ({ params }) => {
    if (!db.show) return;
    const hidden = db.show.hiddenStyles ?? [];
    const style = hidden.find((s) => s.id === params.id);
    if (!style) return problem(409, "style_unknown");
    hidden.splice(hidden.indexOf(style), 1);
    styles().styles.push(style);
    db.save();
    return HttpResponse.json(styles());
  }),
  http.post("/api/v1/references/styles/restore", () => {
    if (!db.show) return;
    const hidden = db.show.hiddenStyles ?? [];
    styles().styles.push(...hidden.filter((s) => s.origin === "shipped"));
    db.show.hiddenStyles = hidden.filter((s) => s.origin !== "shipped");
    db.save();
    return HttpResponse.json(styles());
  }),
  http.post("*/api/v1/references/styles/:id/use", ({ params }) => {
    documentRows.style = String(params.id);
    return HttpResponse.json(styles());
  }),
  http.post("*/api/v1/references/list", async ({ request }) => {
    const body = (await request.json()) as Parameters<typeof references>[0];
    return HttpResponse.json(references(body));
  }),
  http.get("*/api/v1/references/styles/find", () => {
    const local = styles().styles;
    const more = db.show && !local.some((s) => s.id === available.id) ? [available] : [];
    const items = [...local, ...more].map(({ id, name }) => ({
      id,
      title: name,
      updated: null,
      parent: null,
      here: local.some((s) => s.id === id),
    }));
    return HttpResponse.json({ items });
  }),
  http.get("*/api/v1/documents", ({ request }) => {
    const url = new URL(request.url);
    if (url.searchParams.has("offset")) return HttpResponse.json({ items: [], next: null });
    return HttpResponse.json(list(url));
  }),
  http.get("*/api/v1/documents/types", () => HttpResponse.json(TYPES)),
  // the switch «Zotero» is off in the sample: «Отправить в Zotero» does not show (lit-34a joins)
  http.get("*/api/v1/zotero", () =>
    HttpResponse.json(
      documentRows.zotero ?? {
        enabled: false,
        picked: [],
        whole: false,
        notes: false,
        read_at: null,
        groups: [],
        job: null,
        zotero: null,
      },
    ),
  ),
  http.get("*/api/v1/zotero/collections", () =>
    HttpResponse.json({ groups: [], collections: [{ key: "STATION1", name: "Метеостанция", parent: null }] }),
  ),
  http.put("*/api/v1/zotero", setZotero),
  http.post("*/api/v1/zotero/pick", setZotero),
  http.post("*/api/v1/zotero/read", () => {
    if (!documentRows.zotero) return;
    documentRows.zotero.read_at = new Date().toISOString();
    return HttpResponse.json(documentRows.zotero, { status: 202 });
  }),
  http.post("*/api/v1/zotero/send/preview", async ({ request }) => {
    const body = (await request.json()) as S["ZoteroSendChoice"];
    const cards = selected(body.records);
    const attached = cards.filter((r) => r.state === "in_place");
    const bytes = attached.reduce((n, r) => n + (r.size ?? 0), 0);
    const files = attached.length;
    const there = cards.filter((r) => r.zotero).length;
    const create = cards.length - there;
    return HttpResponse.json({ create, there, files, bytes, linkable: files, group: false });
  }),
  http.post("*/api/v1/zotero/send", async ({ request }) => {
    const body = (await request.json()) as S["ZoteroSendChoice"];
    const cards = selected(body.records);
    const there = cards.filter((r) => r.zotero).length;
    for (const r of cards) r.zotero ??= { library: "user", item: r.id.slice(-8), trash: false };
    const created = cards.length - there;
    return HttpResponse.json({ created, there, not_sent: 0, not_linked: 0, remember: false });
  }),
  http.get("*/api/v1/documents/:id/atoms", ({ params }) =>
    HttpResponse.json({ items: citedBy(String(params.id)), next: null }),
  ),
  http.get("*/api/v1/documents/:id/graph", ({ params }) => {
    const items = citedBy(String(params.id));
    const refs = new Set(items.map((r) => `atm:${r.id}`));
    const edges = graphEdges()
      .filter(({ src, dst }) => refs.has(src) && refs.has(dst))
      .map(({ src, dst, rel }) => ({ src: src.slice(4), dst: dst.slice(4), rel }));
    return HttpResponse.json({ items, edges });
  }),
  // jobs with a count (lit-7): none running in the sample
  http.get("*/api/v1/documents/jobs", () => HttpResponse.json({ items: [] })),
  // the sample files carry no highlights (lit-36)
  http.get("*/api/v1/documents/:id/highlights", () => HttpResponse.json({ failed: false, highlights: [] })),
  http.get("*/api/v1/documents/:id/proposals", ({ params }) =>
    HttpResponse.json({ items: proposals.filter((p) => p.card === params.id) }),
  ),
  http.post("*/api/v1/documents/proposals/accept", async ({ request }) => {
    const body = (await request.json()) as S["ProposalAccept"];
    const ids = new Set(body.items.map((i) => i.id));
    const done = proposals.filter((p) => ids.has(p.id));
    proposals = proposals.filter((p) => !ids.has(p.id));
    if (db.show) {
      db.show.proposals = proposals;
      for (const p of done) {
        const row = rows.find((r) => r.card === p.card);
        const view = db.views[`atm:${p.card}`];
        if (!row || !view) continue;
        const fields = Object.fromEntries(p.fields.map((f) => [f.name, f.value]));
        Object.assign(view.payload, { bib: { ...bibliography(row), ...fields } });
      }
    }
    const cards = [...new Set(done.map((p) => p.card))];
    for (const r of rows)
      if (r.card && cards.includes(r.card)) r.proposals = proposals.filter((p) => p.card === r.card).length;
    return HttpResponse.json({ accepted: done.length, stale: 0, cards });
  }),
  http.post("*/api/v1/documents/proposals/decline", async ({ request }) => {
    const { ids } = (await request.json()) as { ids: string[] };
    const before = proposals.length;
    proposals = proposals.filter((p) => !ids.includes(p.id));
    if (db.show) db.show.proposals = proposals;
    for (const r of rows) if (r.card) r.proposals = proposals.filter((p) => p.card === r.card).length;
    return HttpResponse.json({ declined: before - proposals.length });
  }),
  http.post("*/api/v1/documents/status", async ({ request }) => {
    const { cards } = (await request.json()) as { cards: string[] };
    let checked = 0;
    for (const r of rows)
      if (r.card && cards.includes(r.card) && r.status !== "checked") {
        r.status = "checked";
        checked++;
      }
    return HttpResponse.json({ checked });
  }),
  http.post("*/api/v1/documents/cards", () => HttpResponse.json({ created: makeCards(), left: 0 })),
  // «Удалить» of held bytes (lit-8): the row «Без места» goes
  http.delete("*/api/v1/documents/held/:digest", ({ params }) => {
    const before = rows.length;
    rows = rows.filter((r) => r.digest !== params.digest);
    if (rows.length === before) return problem(404, "not_found", {});
    return HttpResponse.json({ deleted: 1, left: rows.filter((r) => r.state === "no_place").length });
  }),
  http.post("*/api/v1/documents/remove", async ({ request }) => {
    const { ids } = (await request.json()) as { ids: string[] };
    const chosen = rows.filter((r) => ids.includes(r.id));
    const records = chosen.reduce((sum, r) => sum + r.records, 0);
    if (records > 0) return problem(409, "document_cited", { records });
    rows = rows.filter((r) => !ids.includes(r.id));
    if (db.show) db.show.documents = rows;
    removed = [...removed, ...chosen];
    const count = (state: Row["state"]) => chosen.filter((r) => r.state === state).length;
    const kept = { files: count("in_place"), copies: count("copy"), waiting: count("no_place") };
    return HttpResponse.json({ removed: chosen.length, kept });
  }),
  http.post("*/api/v1/documents/restore", async ({ request }) => {
    const { ids } = (await request.json()) as { ids: string[] };
    const back = removed.filter((r) => ids.includes(r.id));
    if (back.length < ids.length) return problem(404, "not_found");
    removed = removed.filter((r) => !ids.includes(r.id));
    rows = [...rows, ...back];
    if (db.show) db.show.documents = rows;
    return HttpResponse.json({ restored: back.length });
  }),
  http.get("*/api/v1/documents/:id", ({ params }) => {
    // only a card id: other paths of /documents (jobs and later ones) go to their own mocks
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(String(params.id))) return undefined;
    const r = rows.find((x) => x.id === params.id || x.card === params.id);
    const file = db.show && db.objects[String(params.id)];
    if (file) {
      const version = file.versions.at(-1);
      return HttpResponse.json({
        id: file.id,
        kind: file.kind,
        name: file.original_name,
        url: file.url,
        version: version?.n ?? 1,
        size: version?.size ?? null,
        count: citedBy(file.id).length,
        manage: true,
        archived: false,
        state: version?.state,
      });
    }
    if (!r?.card) return problem(404, "not_found");
    return HttpResponse.json(card(r));
  }),
];
