// Documents in the walkthrough never read a local path or send anything to a registry.
import { HttpResponse, http } from "msw";
import type { components, operations } from "../api/schema";
import { db, newId, uploads } from "./db";
import { bibliography, documentRows, problem, type Row, selected } from "./documents";
import { writeSample } from "./handlers-d";

type S = components["schemas"];
type FillRequest = operations["documentFill"]["requestBody"]["content"]["application/json"];
const searches = new Map<string, S["LookupResults"]>();

function setPlace(id: string, n: number, state: "in_place" | "copy") {
  const file = db.objects[id];
  const version = file?.versions.find((v) => v.n === n);
  if (!file || !version) return problem(409, "file_missing");
  if (state === "in_place" && !file.logical_paths.length) return problem(409, "copy_nowhere");
  if (version.state === "not_found") return problem(409, "file_missing");
  version.state = state;
  const row = documentRows.listed.find((r) => r.object === id && r.version === n);
  if (row) row.state = state;
  db.save();
  return HttpResponse.json({ state });
}

function addCard(label: string, bytes?: ArrayBuffer, details?: Record<string, unknown>) {
  const ref = newId("atm");
  const card = ref.slice(4);
  const object = bytes ? newId("obj") : null;
  const row: Row = {
    id: card,
    card,
    object,
    label,
    name: object ? label : null,
    kind: object ? "file" : null,
    status: "draft",
    type: "document",
    version: object ? 1 : null,
    state: object ? "no_place" : "no_file",
    size: bytes?.byteLength ?? null,
    pages: null,
    author: null,
    year: null,
    records: 0,
    proposals: 0,
  };
  if (object && bytes) {
    uploads.set(object, bytes);
    const media = label.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream";
    const version = {
      n: 1,
      digest: null,
      size: bytes.byteLength,
      recorded_at: new Date().toISOString(),
      state: "no_place" as const,
    };
    const file: S["ObjectView"] = {
      id: object,
      kind: "file",
      original_name: label,
      media_type: media,
      url: null,
      logical_paths: [],
      versions: [version],
      cards: [{ id: card, label, part: null, short: label }],
      cited_by: [],
      pages: null,
    };
    db.objects[object] = file as unknown as (typeof db.objects)[string];
  }
  writeSample(ref, { kind: "document", label: { ru: label }, summary_plain: { ru: label } });
  const view = db.views[ref];
  if (view) Object.assign(view.payload, { bib: { ...bibliography(row), ...details } });
  documentRows.listed.unshift(row);
  db.save();
  return { card, object };
}

function job(kind: string, count: number): S["DocJob"] {
  const now = new Date().toISOString();
  return {
    id: newId("task"),
    kind,
    state: "done",
    total: count,
    done: count,
    failed: 0,
    started_at: now,
    stopped_at: null,
    finished_at: now,
  };
}

const cardId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function isFillRequest(body: object): body is FillRequest {
  const ask = "ask" in body ? body.ask : false;
  const allowed = ["cards", "ask", ask ? "plan" : "preview"];
  return (
    typeof ask === "boolean" &&
    Object.keys(body).every((key) => allowed.includes(key)) &&
    (!("preview" in body) || typeof body.preview === "boolean") &&
    (!("plan" in body) || typeof body.plan === "string") &&
    "cards" in body &&
    Array.isArray(body.cards) &&
    body.cards.length > 0 &&
    body.cards.length <= 40 &&
    body.cards.every((id: unknown) => typeof id === "string" && cardId.test(id))
  );
}

// A checked card offers the field for review. A draft can take a missing field immediately.
function complete(row: Row, origin: string, name: string, value: unknown): S["FillDone"] {
  const view = db.views[`atm:${row.card}`];
  const bib: Record<string, unknown> = bibliography(row);
  if (!row.card || !view || bib[name] != null) return { written: [], proposal: null };
  if (row.status !== "checked") {
    Object.assign(view.payload, { bib: { ...bib, [name]: value } });
    db.save();
    return { written: [name], proposal: null };
  }
  const proposals = documentRows.proposals;
  const known = proposals.find((p) => p.card === row.card && p.fields.some((f) => f.name === name));
  if (known) return { written: [], proposal: known.id };
  const id = newId("task");
  const created = new Date().toISOString();
  const fields = [{ name, value, current: null }];
  proposals.push({ id, card: row.card, origin, created, fields });
  row.proposals++;
  db.save();
  return { written: [], proposal: id };
}

function exportFile({ source, format, paths }: S["ExportRequest"]): S["ExportFile"] {
  const { folder, tag, keys, text } = source;
  const refs =
    folder || tag
      ? db.records
          .filter((r) =>
            tag ? r.tags?.includes(tag) : r.folder === folder || r.folder?.startsWith(`${folder}/`),
          )
          .map((r) => r.ref)
      : source.refs;
  const cards = selected(refs).filter(
    (r) => (!keys || keys.includes(r.label)) && (!text || text.includes(r.label)),
  );
  const count = cards.length;
  if (format === "csl") {
    const data = cards.map((r) => ({ id: r.id, ...bibliography(r) }));
    return { text: JSON.stringify(data), count, name: "documents.json", mime: "application/json" };
  }
  const lines = cards.map((r) => {
    const path = paths && r.object ? db.objects[r.object]?.logical_paths[0] : null;
    const author = r.author ?? "";
    const year = r.year ?? "";
    if (format === "ris") {
      const file = path ? `L1  - ${path}\n` : "";
      return `TY  - GEN\nTI  - ${r.label}\nAU  - ${author}\nPY  - ${year}\n${file}ER  -\n`;
    }
    const file = path ? `, file={${path}}` : "";
    return `@misc{${r.id}, title={${r.label}}, author={${author}}, year={${year}}${file}}\n`;
  });
  const ris = format === "ris";
  const mime = ris ? "application/x-research-info-systems" : "application/x-bibtex";
  return { text: lines.join("\n"), count, name: ris ? "documents.ris" : "documents.bib", mime };
}

export const handlersSampleDocuments = [
  http.put("/api/v1/objects/:id/agents", async ({ params, request }) => {
    if (!db.show) return;
    const file = db.objects[String(params.id)];
    if (!file) return problem(409, "file_missing");
    const { allowed } = (await request.json()) as { allowed: boolean };
    Object.assign(file, { agents: allowed });
    db.save();
    return HttpResponse.json({ allowed });
  }),
  http.post("/api/v1/objects/:id/forget-text", ({ params }) => {
    if (!db.show) return;
    const id = String(params.id);
    db.show.forgotten ??= [];
    const forgotten: string[] = db.show.forgotten;
    const count = forgotten.includes(id) ? 0 : (db.objects[id]?.pages ?? 0);
    if (count) forgotten.push(id);
    db.save();
    return HttpResponse.json({ forgotten: count });
  }),
  http.post("/api/v1/objects/:id/versions/:n/copy", ({ params }) => {
    if (db.show) return setPlace(String(params.id), Number(params.n), "copy");
  }),
  http.delete("/api/v1/objects/:id/versions/:n/copy", ({ params }) => {
    if (db.show) return setPlace(String(params.id), Number(params.n), "in_place");
  }),
  http.post("/api/v1/documents/add", async ({ request }) => {
    if (!db.show) return;
    const name = new URL(request.url).searchParams.get("name");
    if (name) {
      const bytes = await request.arrayBuffer();
      if (!bytes.byteLength) return problem(422, "not_readable");
      const { card, object } = addCard(name, bytes);
      const file = { id: object, version: 1, name, created: true, changing: false, pages: null, card };
      return HttpResponse.json({ added: [{ ...file, state: "no_place" }], refused: [] });
    }
    const body = (await request.json()) as {
      identifier?: string;
      preview?: boolean;
      details?: Record<string, unknown>;
    };
    if (!body.identifier) return problem(403, "ticket_required");
    if (body.preview) return HttpResponse.json({ added: [], refused: [], preview: {} });
    const label = String(body.details?.title ?? body.identifier);
    const field = body.identifier.startsWith("http") ? "URL" : "DOI";
    const { card } = addCard(label, undefined, { [field]: body.identifier, ...body.details });
    return HttpResponse.json({ added: [], refused: [], cards: [card] });
  }),
  http.post("/api/v1/documents/find", async ({ request }) => {
    if (!db.show) return;
    const { paths } = (await request.json()) as { paths?: string[] };
    if (!paths?.length) return problem(409, "ticket_unavailable");
    const lost = documentRows.listed.filter((r) => r.state === "not_found");
    let found = 0;
    for (const row of lost) {
      const file = row.object && db.objects[row.object];
      if (!file || !file.logical_paths.some((path) => path.startsWith(`${paths[0]}\\`))) continue;
      const version = file.versions.find((v) => v.n === row.version);
      if (version) version.state = "in_place";
      row.state = "in_place";
      found++;
    }
    db.save();
    return HttpResponse.json({ bound: 0, found, total: lost.length, other: [] });
  }),
  http.post("/api/v1/documents/fill", async ({ request }) => {
    if (!db.show) return;
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return problem(400, "bad_request");
    if (!isFillRequest(body)) return problem(422, "invalid_request");
    const cards = [...new Set(body.cards.map((id) => id.toLowerCase()))];
    const files = selected(cards).filter((r) => r.object && r.state !== "not_found");
    const plan = JSON.stringify([db.person.agent, cards, files.map((r) => [r.card, r.object, r.version])]);
    if (!body.ask) return HttpResponse.json({ files: files.length, ...(body.preview && { plan }) });
    if (!files[0] || (body.plan !== undefined && body.plan !== plan)) return problem(409, "fill_changed");
    const fill = (row: Row) => complete(row, "agent", "number-of-pages", String(row.pages ?? 1));
    if (cards.length === 1) return HttpResponse.json(fill(files[0]));
    for (const row of files) fill(row);
    return HttpResponse.json({ job: job("fill", files.length) });
  }),
  http.post("/api/v1/documents/lookup", async ({ request }) => {
    if (!db.show) return;
    const body = (await request.json()) as {
      cards?: string[];
      search?: boolean;
      job?: string;
      close?: boolean;
    };
    if (body.job) {
      const result = searches.get(body.job);
      if (body.close) searches.delete(body.job);
      return result ? HttpResponse.json(result) : problem(409, "lookup_busy");
    }
    const cards = selected(body.cards);
    if (!body.search) {
      const recipients = [{ to: "title", count: cards.length }];
      return HttpResponse.json({ cards: cards.length, recipients });
    }
    const results = cards.map((r): S["LookupResult"] => {
      const csl = { ...bibliography(r), publisher: "Метеоприбор" };
      const line = [r.label, csl.publisher, r.year].filter(Boolean).join(". ");
      const candidates = [{ csl, line, score: null, sure: false }];
      return { card: r.id, label: { ru: r.label }, state: "found", to: "title", candidates };
    });
    const result = { job: job("lookup", cards.length), results };
    searches.set(result.job.id, result);
    return HttpResponse.json(result);
  }),
  http.post("/api/v1/documents/lookup/apply", async ({ request }) => {
    if (!db.show) return;
    const body = (await request.json()) as { job: string; picks: { card: string; candidate: number }[] };
    const results = searches.get(body.job)?.results;
    if (!results) return problem(409, "lookup_busy");
    const cards: string[] = [];
    let proposals = 0;
    for (const pick of body.picks) {
      const row = documentRows.listed.find((r) => r.id === pick.card);
      const r = results.find((one) => one.card === pick.card);
      const publisher = r?.candidates[pick.candidate]?.csl.publisher;
      if (!row || !publisher) continue;
      const done = complete(row, "service", "publisher", publisher);
      if (done.proposal) proposals++;
      if (done.written.length || done.proposal) cards.push(row.id);
    }
    const written = cards.length - proposals;
    const skipped = body.picks.length - cards.length;
    return HttpResponse.json({ written, proposals, skipped, cards, refused: [] });
  }),
  http.post("/api/v1/references/export", async ({ request }) => {
    if (!db.show) return;
    return HttpResponse.json(exportFile((await request.json()) as S["ExportRequest"]));
  }),
  http.post("/api/v1/zotero/send/files", async ({ request }) => {
    if (!db.show) return;
    const { records, files } = (await request.json()) as S["ZoteroSendChoice"];
    const ready = selected(records).filter((r) => r.zotero && r.state === "in_place");
    const sent = files === "none" ? 0 : ready.length;
    return HttpResponse.json({ files: sent, not_sent: 0, not_linked: 0, remember: false });
  }),
];
