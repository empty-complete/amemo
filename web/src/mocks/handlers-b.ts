import { delay, HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { type LangString, pickText } from "../ui/lang";
import { crystalOf } from "./crystals";
import { db } from "./db";
import changes from "./fixtures/changes.json";
import history from "./fixtures/history-a3.json";
import links from "./fixtures/links-a3.json";
import sheet from "./fixtures/sheet-v2.json";
import similar from "./fixtures/similar-a3.json";
import textManual from "./fixtures/text-manual.json";
import { filterSummaries } from "./handlers";
import {
  CLOUD_REF,
  LAB,
  recordVersions,
  VERSIONED,
  versionCount,
  versionPayload,
  versionsMock,
} from "./versions";

export const problem = (status: number, title: string, detail?: string) =>
  HttpResponse.json(
    { type: "about:blank", title, status, detail },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const MANUAL = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";

/** Keep each demo event's calendar day and wall-clock time relative to today in the viewer's time zone. */
function freshEvents() {
  const dayMs = 86_400_000;
  const lastDay = Math.max(...changes.events.map((e) => Math.floor(Date.parse(e.at) / dayMs)));
  const today = new Date();
  const shifted = changes.events.map((e) => {
    const time = new Date(e.at);
    const daysFromLast = Math.floor(time.getTime() / dayMs) - lastDay;
    const local = new Date(today.getFullYear(), today.getMonth(), today.getDate() + daysFromLast);
    local.setHours(time.getUTCHours(), time.getUTCMinutes(), time.getUTCSeconds(), time.getUTCMilliseconds());
    return { ...e, at: local.toISOString() };
  });
  // записанное в этой сессии — с настоящим временем
  return [...shifted, ...db.events] as typeof shifted;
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

/** Обработчики чтения (часть B): запись, история, связи, похожие, карточка, объекты, изменения. */
export const handlersB = (pdf: () => Promise<ArrayBuffer>) => [
  http.get("/api/v1/records", async ({ request }) => {
    const url = new URL(request.url);
    const about = url.searchParams.get("about");
    if (!about) return; // дальше — обработчик части A
    await delay(80);
    const items = filterSummaries(summaries(about), url);
    const counted = /^(atm|ent):/.test(about) && !url.searchParams.get("kind");
    return HttpResponse.json({
      items,
      total: items.length,
      next_cursor: null,
      ...(counted ? { kinds: kindCounts(about, items) } : {}),
    });
  }),
  http.get("/api/v1/records/:ref", async ({ params, request }) => {
    await delay(100);
    const ref = String(params.ref);
    const versions = recordVersions(ref);
    // облачная запись образца — та же запись со своим текстом
    const cloud = ref === CLOUD_REF && !!versions;
    const found = db.views[cloud ? VERSIONED : ref] ?? listed(ref);
    if (!found) return problem(404, `Записи ${ref} нет`);
    const asked = new URL(request.url).searchParams.get("revision");
    const crystal = cloud ? LAB : crystalOf(ref);
    const v = cloud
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
    const old = db.revisions[ref]?.[n];
    return old
      ? HttpResponse.json({ ...v, crystal, version_count: count, revision: n, payload: old })
      : problem(404, `Ревизии ${n} нет`);
  }),
  http.get("/api/v1/records/:ref/history", ({ params }) =>
    HttpResponse.json(
      params.ref === history.ref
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
    if (!record || !("kind" in record.payload)) return problem(404, `Записи ${ref} нет`);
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
  http.get("/api/v1/records/:ref/links", ({ params }) =>
    HttpResponse.json(params.ref === history.ref ? links : []),
  ),
  http.get("/api/v1/similar", async () => {
    await delay(150);
    return HttpResponse.json(similar);
  }),
  // свойства записи по профилю её вида (amem.card/2): у вида без профиля — пустые fields, как у службы
  http.get("/api/v1/records/:ref/properties", ({ params }) => {
    const ref = String(params.ref).replace(/^ent:/, "atm:");
    if (ref === db.card.record.ref) return HttpResponse.json(db.card);
    const v = db.views[ref];
    if (!v) return problem(404, `Записи ${ref} нет`);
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
    return o ? HttpResponse.json(o) : problem(404, `Объекта ${params.id} нет`);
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
    if (params.id !== MANUAL) return problem(415, "Нет превью в браузере");
    return HttpResponse.arrayBuffer(await pdf(), { headers: { "content-type": "application/pdf" } });
  }),
  http.get("/api/v1/objects/:id/versions/:n/text", ({ params, request }) => {
    if (params.id !== MANUAL) return problem(404, "Текст версии не извлечён");
    const page = Number(new URL(request.url).searchParams.get("page") ?? 0);
    return HttpResponse.json(page ? { pages: [textManual.pages[page - 1] ?? ""] } : textManual);
  }),
  http.get("/api/v1/objects/:id/versions/:n/sheet", ({ request }) => {
    const name = new URL(request.url).searchParams.get("name");
    if (name !== sheet.name) return HttpResponse.json({ name, range: "A1:A1", rows: [[null]] });
    return HttpResponse.json(sheet);
  }),
  http.post("/api/v1/changesets/:id/revert", async ({ params }) => {
    await delay(50);
    return HttpResponse.json({
      changeset_id: "0193b7c2-5e1a-7d40-9f2e-0000000000c5",
      reverted: String(params.id),
      retired: ["atm:0193b7c2-5e1a-7d40-9f2e-000000000018"],
      restored: [],
      declined: [],
      skipped: [],
      links: 0,
    });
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
