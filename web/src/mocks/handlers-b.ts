import { delay, HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { programOf } from "../ui/format";
import { type LangString, pickText } from "../ui/lang";
import { byCrystal, crystalOf, unknownCrystal } from "./crystals";
import { db, edgeId, newId, restoreEdit, retireSample, uploads } from "./db";
import { problem as refusal } from "./documents";
import changes from "./fixtures/changes.json";
import history from "./fixtures/history-a3.json";
import links from "./fixtures/links-a3.json";
import sheet from "./fixtures/sheet-v2.json";
import similar from "./fixtures/similar-a3.json";
import textManual from "./fixtures/text-manual.json";
import { filterSummaries, mockAuthor, ofAuthors, ofProjects, writtenSince } from "./handlers";
import { ANSWERED, notesMock } from "./notes";
import { undoMerged } from "./sampleMerges";
import {
  CLOUD_REF,
  cloudCrystal,
  inVersionsRow,
  otherVersion,
  proposedText,
  recordVersions,
  revertedVersion,
  VERSIONED,
  versionCount,
  versionPayload,
  versionsMock,
} from "./versions";

export const problem = (status: number, title: string, detail?: string, code?: string) =>
  HttpResponse.json(
    { type: "about:blank", title, status, detail, code },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const MANUAL = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";

/** Keep each demo event's calendar day and wall-clock time relative to today in the viewer's time zone. */
function freshEvents() {
  if (db.show)
    return db.events.map((e) => ({
      ...e,
      crystal: crystalOf(e.ref),
      whole_batch: true,
    })) as components["schemas"]["ChangeEvent"][];
  const dayMs = 86_400_000;
  const lastDay = Math.max(...changes.events.map((e) => Math.floor(Date.parse(e.at) / dayMs)));
  const today = new Date();
  const shifted = changes.events.map((e) => {
    const time = new Date(e.at);
    const daysFromLast = Math.floor(time.getTime() / dayMs) - lastDay;
    const local = new Date(today.getFullYear(), today.getMonth(), today.getDate() + daysFromLast);
    local.setHours(time.getUTCHours(), time.getUTCMinutes(), time.getUTCSeconds(), time.getUTCMilliseconds());
    return { ...e, at: local.toISOString(), crystal: crystalOf(e.ref), whole_batch: true };
  });
  // записанное в этой сессии — с настоящим временем
  return [...shifted, ...db.events] as components["schemas"]["ChangeEvent"][];
}

/** Сводка записи из её полного вида — для списков «о чём» (бриф источника, атомы объекта). */
/** about=atm:… — записи о записи; about=obj:<id> или голый id — записи, цитирующие файл (как в библиотеке). */
function summaries(about: string) {
  const obj = /^(atm|ent):/.test(about) ? null : about.replace(/^obj:/, "");
  const fromA = obj ? [] : db.records.filter((r) => r.about?.some((a) => a.ref === about));
  const fromB = Object.values(db.views)
    .filter((v) =>
      obj
        ? v.sources.some((s) => s.object === obj)
        : (v.payload as { about?: string[] }).about?.includes(about),
    )
    .filter((v) => !fromA.some((r) => r.ref === v.ref))
    .map((v) => ({
      ref: v.ref,
      target: v.target,
      label: pickText((v.payload as { label: LangString }).label),
      kind_or_class: (v.payload as { kind: string }).kind,
      status: v.status,
      folder: v.folder,
      about: v.about,
      recorded_at: v.recorded_at,
      agent: v.agent,
    }));
  return [...fromA, ...fromB];
}

/** Запись из списка без своей фикстуры: у службы тело есть у каждой записи списка. */
function listed(ref: string) {
  const row = db.records.find((r) => r.ref === ref && r.target === "atom");
  if (!row) return undefined;
  const { status, recorded_at, agent, folder, about } = row;
  return {
    ref,
    target: row.target,
    revision: 1,
    payload: { kind: row.kind_or_class, label: { ru: row.label } },
    status,
    away_at: db.away[ref]?.at,
    review_state: "none",
    recorded_at,
    agent,
    folder,
    about,
    ancestors: [],
    sources: [],
    open_items: [],
    usefulness: null,
  };
}

/** RecordList.kinds, as the service: the records about this one by kind, without those a link ties to it. */
function kindCounts(
  about: string,
  items: { ref: string; kind_or_class: string; tags?: string[] }[],
): components["schemas"]["KindCount"][] {
  const tied = new Set(about === history.ref ? links.map((l) => l.other.ref) : []);
  const own = (db.views[about]?.payload as { tags?: string[] } | undefined)?.tags ?? [];
  const rows = items.filter((r) => !tied.has(r.ref));
  return [...new Set(rows.map((r) => r.kind_or_class))]
    .map((kind) => {
      const inside = rows.filter((r) => r.kind_or_class === kind);
      const words = inside.flatMap((r) => r.tags ?? []).filter((tag) => !own.includes(tag));
      const often = (tag: string) => words.filter((w) => w === tag).length;
      const tags = [...new Set(words)].filter((tag) => often(tag) > 1);
      return { kind, count: inside.length, tags: tags.sort((a, b) => often(b) - often(a)).slice(0, 3) };
    })
    .sort((a, b) => b.count - a.count);
}

type Counts = components["schemas"]["RecordCounts"];
type Summary = {
  ref: string;
  target: string;
  label: string;
  kind_or_class: string;
  status: string;
  agent: string;
  recorded_at: string;
  tags?: string[];
  about?: { ref: string; label: string }[];
  credit?: components["schemas"]["RevisionCredit"];
};

function writer(r: Summary) {
  return r.credit ? (r.credit.writer ?? "unknown") : r.agent;
}

function rowsOf(url: URL) {
  const q = url.searchParams;
  const about = q.get("about");
  const topics = q.getAll("subject").filter(Boolean);
  const mentions = new Map(topics.flatMap(summaries).map((r) => [r.ref, r] as const));
  const rows: Summary[] = about ? summaries(about) : topics.length ? [...mentions.values()] : db.records;
  const until = q.get("until");
  const words = q.get("words")?.trim().toLocaleLowerCase();
  const wanted = ofAuthors(q.getAll("writer"));
  const holds = ofAuthors(q.getAll("author"));
  const versions = q.get("versions");
  const since = writtenSince(url);
  const found = filterSummaries(rows, url).filter((r) => {
    if (topics.length && !mentions.has(r.ref)) return false;
    if (!since(r) || (until && Date.parse(r.recorded_at) >= Date.parse(until))) return false;
    if (words && !r.label.toLocaleLowerCase().includes(words)) return false;
    const id = writer(r);
    return wanted(id) && holds(id) && inVersionsRow(r.ref, versions);
  });
  return byCrystal(found, versions ? [] : q.getAll("crystal"));
}

function valuesOf(url: URL, field: keyof Counts) {
  const live = ["draft", "needs_review", "auto_verified", "verified"];
  const copy = new URL(url);
  const q = copy.searchParams;
  if (field !== "tag") q.delete(field === "author" ? "writer" : field);
  if (field === "crystal" && q.has("versions")) q.set("crystal", url.searchParams.get("crystal") ?? "");
  if (!q.has("status")) {
    for (const s of live) q.append("status", s);
    if (field === "status") {
      for (const s of url.searchParams.getAll("status")) q.append("status", s);
    }
  }
  const counts = new Map<string, components["schemas"]["RecordCount"]>();
  const add = (id: string, name?: string) => {
    counts.set(id, { id, name, n: (counts.get(id)?.n ?? 0) + 1 });
  };
  const projects = db.records
    .filter((r) => field === "project" && r.kind_or_class === "project" && live.includes(r.status))
    .map((r) => ({ ...r, holds: ofProjects([r.ref]) }));
  for (const r of rowsOf(copy)) {
    if (field === "crystal") add(r.crystal.id, r.crystal.name);
    if (field === "status") add(r.status);
    if (field === "kind") add(r.kind_or_class);
    if (field === "author") {
      const id = programOf(writer(r));
      add(id, id.startsWith("person:") ? (r.credit?.person?.name ?? undefined) : undefined);
    }
    if (field === "tag") {
      for (const tag of new Set(r.tags)) add(tag);
    }
    if (field === "subject") {
      for (const a of r.about ?? []) add(a.ref, a.label);
    }
    for (const p of projects) if (p.holds(r)) add(p.ref, p.label);
  }
  const text = q.get("q")?.trim().toLocaleLowerCase();
  const items = [...counts.values()]
    .filter((r) => !text || (r.name || r.id).toLocaleLowerCase().includes(text))
    .sort((a, b) => b.n - a.n || a.id.localeCompare(b.id));
  return { items: items.slice(0, 200), more: items.length > 200 };
}

/** Обработчики чтения (часть B): запись, история, связи, похожие, карточка, объекты, изменения. */
export const handlersB = (pdf: () => Promise<ArrayBuffer>) => [
  http.get("/api/v1/records/counts", ({ request }) => {
    const url = new URL(request.url);
    const unknown = unknownCrystal(url);
    if (unknown) return unknown;
    const q = url.searchParams;
    if (q.has("versions") && q.getAll("crystal").length !== 1) return refusal(400, "bad_request");
    const fields = q.getAll("by").flatMap((s) => s.split(","));
    const allowed = ["author", "tag", "kind", "status", "crystal", "project", "subject"];
    if (!fields.length || fields.some((f) => !allowed.includes(f))) return refusal(400, "bad_request");
    const counts: Counts = {};
    for (const field of fields as (keyof Counts)[]) counts[field] = valuesOf(url, field);
    return HttpResponse.json(counts);
  }),
  http.get("/api/v1/records", async ({ request }) => {
    const url = new URL(request.url);
    const unknown = unknownCrystal(url);
    if (unknown) return unknown;
    const q = url.searchParams;
    if (q.has("versions") && q.getAll("crystal").length !== 1) return refusal(400, "bad_request");
    const about = q.get("about");
    await delay(about ? 80 : 120);
    const items = rowsOf(url).map((r) => {
      const other = otherVersion(r.ref);
      return { ...r, author: mockAuthor(writer(r)), ...(other ? { other_version: other } : {}) };
    });
    const limit = Math.min(Number(q.get("limit") ?? 50), 200);
    const from = Number(q.get("cursor") ?? 0);
    const counted = about && /^(atm|ent):/.test(about) && !q.has("kind") && !q.has("subject") && !from;
    return HttpResponse.json({
      items: items.slice(from, from + limit),
      total: items.length,
      next_cursor: from + limit < items.length ? String(from + limit) : null,
      ...(counted && about ? { kinds: kindCounts(about, items) } : {}),
    });
  }),
  http.get("/api/v1/records/:ref", async ({ params, request }) => {
    await delay(100);
    const ref = String(params.ref);
    const versions = recordVersions(ref);
    // облачная запись образца — та же запись со своим текстом
    const cloud = ref === CLOUD_REF && !!versions;
    const alias = cloud && !db.show;
    const found = db.views[alias ? VERSIONED : ref] ?? listed(ref);
    if (!found) return problem(404, `Записи ${ref} нет`, undefined, "not_found");
    const asked = new URL(request.url).searchParams.get("revision");
    const crystal = cloud ? cloudCrystal() : crystalOf(ref);
    const v = alias
      ? { ...found, ref, revision: 3, payload: versionPayload(ref, null, found.payload) }
      : found;
    // прежняя ревизия: её тело, остальное — записи (как у службы)
    const n = Number(asked ?? v.revision);
    const count = versionCount(ref, v.revision);
    if (versions && asked !== null && versionsMock.state !== null && !versionsMock.single)
      return HttpResponse.json({
        ...v,
        crystal,
        version_count: count,
        revision: n,
        payload: versionPayload(ref, n, found.payload),
      });
    if (n === v.revision)
      return HttpResponse.json({
        ...v,
        crystal,
        version_count: count,
        ...(versions ? { versions: { ...versions, count } } : {}),
      });
    const old = proposedText(ref, n) ?? db.revisions[ref]?.[n];
    return old
      ? HttpResponse.json({ ...v, crystal, version_count: count, revision: n, payload: old })
      : problem(404, `Ревизии ${n} нет`, undefined, "not_found");
  }),
  http.get("/api/v1/records/:ref/history", ({ params }) =>
    HttpResponse.json(
      !db.show && params.ref === history.ref
        ? history
        : {
            ref: params.ref,
            since: null,
            until: null,
            events: freshEvents().filter((e) => e.ref === params.ref),
          },
    ),
  ),
  http.get("/api/v1/records/:ref/kind", ({ params }) => {
    const ref = String(params.ref);
    const record = db.views[ref];
    if (!record || !("kind" in record.payload))
      return problem(404, `Записи ${ref} нет`, undefined, "not_found");
    return HttpResponse.json({
      ref,
      kind: record.payload.kind,
      revision: record.revision,
      status: record.status,
      pin: null,
      history: [],
      proposals: [],
      can_change: false,
    } satisfies components["schemas"]["KindState"]);
  }),
  // no better title waits for its owner
  http.get("/api/v1/enrichment/proposals", () => HttpResponse.json({ items: [] })),
  http.get("/api/v1/records/:ref/links", ({ params }) => {
    if (!db.show) return HttpResponse.json(params.ref === history.ref ? links : []);
    const rows = db.graph.edges.flatMap((edge) => {
      const { src, dst, rel, confidence, note } = edge;
      if (rel === "about" || (src !== params.ref && dst !== params.ref)) return [];
      const direction = src === params.ref ? "out" : "in";
      const ref = direction === "out" ? dst : src;
      const row = db.records.find((r) => r.ref === ref);
      if (!row) return [];
      const { label, kind_or_class: kind, status, tags, value, merged } = row;
      const other = { ref, label, kind, status, tags, value, merged };
      return [{ id: edgeId(edge), direction, rel, other, confidence, note }];
    });
    return HttpResponse.json(rows);
  }),
  http.get("/api/v1/similar", async () => {
    await delay(150);
    return HttpResponse.json(similar);
  }),
  // свойства записи по профилю её вида (amem.card/2): у вида без профиля — пустые fields, как у службы
  http.get("/api/v1/records/:ref/properties", ({ params }) => {
    const ref = String(params.ref).replace(/^ent:/, "atm:");
    if (ref === db.card.record.ref) return HttpResponse.json(db.card);
    const v = db.views[ref];
    if (!v) return problem(404, `Записи ${ref} нет`, undefined, "not_found");
    const p = v.payload as { label: LangString; kind?: string };
    return HttpResponse.json({
      format: "amem.card/2",
      record: { ref, label: pickText(p.label) || ref, kind: p.kind ?? "note" },
      profile: null,
      templates: [],
      fields: [],
      extra: [],
      summary: { states: {}, blockers_open: 0, with_basis: [] },
      ancestors: [],
    });
  }),
  http.get("/api/v1/objects/:id", ({ params }) => {
    const o = db.objects[String(params.id)];
    return o ? HttpResponse.json(o) : problem(404, `Объекта ${params.id} нет`, undefined, "not_found");
  }),
  http.get("/api/v1/objects/:id/around", () => HttpResponse.json({ around: null })),
  // nobody else is here: the stream answers without a body, and the page does not ask again
  http.get("/api/v1/live", () => new HttpResponse(null, { status: 204 })),
  // the look before «Не найден»: the service searches for the bytes of the version and answers 404 without them
  http.head("/api/v1/objects/:id/versions/:n/content", ({ params }) => {
    const versions = (db.objects[String(params.id)]?.versions ?? []) as { n: number; state?: string }[];
    const version = versions.find((v) => v.n === Number(params.n));
    return new HttpResponse(null, { status: !version || version.state === "not_found" ? 404 : 200 });
  }),
  http.get("/api/v1/objects/:id/versions/:n/content", async ({ params }) => {
    const id = String(params.id);
    const data = db.show && uploads.get(id);
    const file = db.objects[id];
    if (file && data && params.n === "1")
      return HttpResponse.arrayBuffer(data.slice(0), { headers: { "content-type": file.media_type } });
    if (params.id !== MANUAL) return problem(415, "Нет превью в браузере");
    return HttpResponse.arrayBuffer(await pdf(), { headers: { "content-type": "application/pdf" } });
  }),
  http.get("/api/v1/objects/:id/versions/:n/text", ({ params, request }) => {
    if (db.show?.forgotten?.includes(String(params.id))) return HttpResponse.json({ pages: [] });
    if (db.show && params.id !== MANUAL) return HttpResponse.json({ pages: [] });
    if (params.id !== MANUAL) return problem(404, "Текст версии не извлечён");
    const page = Number(new URL(request.url).searchParams.get("page") ?? 0);
    return HttpResponse.json(page ? { pages: [textManual.pages[page - 1] ?? ""] } : textManual);
  }),
  http.get("/api/v1/objects/:id/versions/:n/sheet", ({ request }) => {
    const name = new URL(request.url).searchParams.get("name");
    if (name !== sheet.name) return HttpResponse.json({ name, range: "A1:A1", rows: [[null]] });
    if (db.show) {
      const rows = sheet.rows.map((row, i) => {
        if (!i) return row;
        const date = new Date(Date.now() - (sheet.rows.length - i) * 86_400_000);
        return [date.toLocaleDateString("ru", { day: "2-digit", month: "2-digit" }), ...row.slice(1)];
      });
      return HttpResponse.json({ ...sheet, rows });
    }
    return HttpResponse.json(sheet);
  }),
  http.post("/api/v1/changesets/:id/revert", async ({ params }) => {
    await delay(50);
    if (db.show) {
      const reverted = String(params.id);
      const events = db.events.filter((e) => e.changeset === reverted);
      const result: components["schemas"]["RevertResult"] = {
        changeset_id: newId("task"),
        reverted,
        retired: [],
        restored: [],
        declined: [],
        skipped: [],
        links: 0,
      };
      if (reverted === ANSWERED) result.restored = notesMock.undo();
      if (db.show.merges?.[reverted]) {
        const undo = undoMerged(reverted);
        if (!undo) return refusal(409, "merge_not_undoable", { why: "edited_later" });
        result.restored = [undo.retired, undo.survivor];
        result.links = undo.links;
        result.changeset_id = undo.changeset_id;
        return HttpResponse.json({ ...result, undoable: false });
      }
      for (const event of events) {
        const { ref } = event;
        if (event.revision === 1 && retireSample(ref)) {
          result.retired.push(ref);
          event.reverted_by = result.changeset_id;
        } else if (restoreEdit(ref, reverted)) result.restored.push(ref);
        else result.skipped.push({ ref, why: "changed_later" });
      }
      if (reverted !== ANSWERED && !result.retired.length && !result.restored.length)
        return refusal(409, "changed_since");
      result.undoable = !!result.retired.length && !result.restored.length;
      if (result.restored.length) revertedVersion(reverted);
      db.save();
      return HttpResponse.json(result);
    }
    return HttpResponse.json({
      changeset_id: "0193b7c2-5e1a-7d40-9f2e-0000000000c5",
      reverted: String(params.id),
      retired: ["atm:0193b7c2-5e1a-7d40-9f2e-000000000018", "atm:0193b7c2-5e1a-7d40-9f2e-000000000010"],
      restored: [],
      declined: [],
      skipped: [],
      links: 0,
      undoable: true,
    });
  }),
  http.post("/api/v1/changesets/:id/revert/undo", async ({ params }) => {
    await delay(50);
    if (db.show) {
      const events = db.events.filter((e) => e.reverted_by === params.id);
      const undone = events.filter((event) => retireSample(event.ref, true)).length;
      if (!undone) return refusal(409, "changed_since");
      return HttpResponse.json({ undone, links: 0, skipped: [] });
    }
    return HttpResponse.json({ undone: 2, links: 0, skipped: [] });
  }),
  http.get("/api/v1/changes", async ({ request }) => {
    await delay(100);
    const url = new URL(request.url);
    const who = url.searchParams.get("who") ?? "all";
    const since = url.searchParams.get("since");
    let events = freshEvents();
    if (who !== "all") events = events.filter((e) => e.agent?.startsWith(`${who}:`));
    if (since) events = events.filter((e) => e.at >= since);
    return HttpResponse.json({ ref: null, since, until: null, events });
  }),
];
