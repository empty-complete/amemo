import { delay, HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { isKeeper, programOf } from "../ui/format";
import { accessHandlers, cloudMock, type Decision } from "./access";
import { byCrystal, crystalIdOf, crystalOf, unknownCrystal } from "./crystals";
import { db, folderTree, graphEdges, inLibrary, live, MAIN_CRYSTAL } from "./db";
import { problem as refusal } from "./documents";
import base from "./fixtures/base.json";
import search from "./fixtures/search.json";
import searchSemanticOff from "./fixtures/search-semantic-off.json";
import session from "./fixtures/session.json";
import vocabClass from "./fixtures/vocab-entity_class.json";
import vocabKind from "./fixtures/vocab-kind.json";
import vocabGroup from "./fixtures/vocab-parameter_group.json";
import vocabOrigin from "./fixtures/vocab-parameter_origin.json";
import vocabRel from "./fixtures/vocab-rel.json";
import { keyHandlers } from "./keys";
import { needsMock } from "./needs";
import { isObjectKind } from "./objects";
import { peopleHandlers } from "./people";
import { placeOf, textOf, wordsOf } from "./place";
import { rightsMock } from "./rights";
import { tagCounts } from "./tags";
import { otherVersion } from "./versions";

const card = (r: { kind_or_class: string; ref: string }) =>
  r.kind_or_class === "document" && "bib" in (db.views[r.ref]?.payload ?? {});

const problem = (status: number, title: string, detail?: string) =>
  HttpResponse.json(
    { type: "about:blank", title, status, detail },
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** Whether a sample record is of one of the projects (atm:…), as the service has it: the project itself, a
 * part of it, a mention of either, or a record with the project in its scope. */
export function ofProjects(projects: readonly string[]): (r: { ref: string }) => boolean {
  if (!projects.length) return () => true;
  const tree = new Set(projects);
  const links = graphEdges().filter((l) => l.rel === "part_of");
  let size = 0;
  while (size !== tree.size) {
    size = tree.size;
    for (const l of links) if (tree.has(l.dst)) tree.add(l.src);
  }
  return ({ ref }) => {
    const payload = db.views[ref]?.payload as { about?: string[]; scope?: { project?: string } } | undefined;
    const about = db.records.find((r) => r.ref === ref)?.about?.map((a) => a.ref) ?? payload?.about ?? [];
    const scoped = projects.includes(payload?.scope?.project ?? "");
    return tree.has(ref) || scoped || about.some((a) => tree.has(a));
  };
}

/** Фильтры /records, как у службы (И): папка с вложенными, «-» — без папки; статусы, виды и проекты — любой
 * из; теги — все сразу. */
export function filterSummaries<
  T extends {
    ref: string;
    target: string;
    folder?: string | null;
    status: string;
    kind_or_class: string;
    tags?: string[];
  },
>(list: T[], url: URL): T[] {
  const folder = url.searchParams.get("folder");
  const status = url.searchParams.getAll("status").filter(Boolean);
  const kind = url.searchParams.getAll("kind").filter(Boolean);
  const tags = url.searchParams.getAll("tag").filter(Boolean);
  // устаревший target=entity (до 0.3.0) — атомы видов семьи object
  const target = url.searchParams.get("target");
  let items = target === "entity" ? list.filter((r) => isObjectKind(r.kind_or_class)) : list;
  if (db.show) items = items.filter((r) => inLibrary(r, url.searchParams));
  if (folder === "-") items = items.filter((r) => !r.folder);
  else if (folder && url.searchParams.get("nested") === "false")
    items = items.filter((r) => r.folder === folder);
  else if (folder) items = items.filter((r) => r.folder === folder || r.folder?.startsWith(`${folder}/`));
  if (status.length) items = items.filter((r) => status.includes(r.status));
  if (kind.length) items = items.filter((r) => kind.includes(r.kind_or_class));
  if (url.pathname.endsWith("/records") && !kind.includes("document")) items = items.filter((r) => !card(r));
  if (tags.length) items = items.filter((r) => tags.every((t) => r.tags?.includes(t)));
  return items.filter(ofProjects(url.searchParams.getAll("project").filter(Boolean)));
}

/** Whether a sample record was written at the moment of ?since= or later (GET /search and /find). */
export function writtenSince(url: URL): (r: { recorded_at: string }) => boolean {
  const since = url.searchParams.get("since");
  return (r) => !since || Date.parse(r.recorded_at) >= Date.parse(since);
}

/** Another person of the sample team (team.ts). Every other sample person is the owner. */
const OTHER_PERSON = "person:boris";
type Author = "owner" | "agent" | "keeper" | "person" | "unknown";
const AUTHOR_OF: Record<Author, string> = {
  owner: "mine",
  agent: "agents",
  keeper: "keeper",
  person: "others",
  unknown: "others",
};
/** What the older words mean in the sample: every note of Catalyst here is its memory. */
const SAME: Record<string, string[]> = { ai: ["agents", "keeper"], memory: ["keeper"] };

/** Original-author class of a sample record, as the service gives it. */
export function mockAuthor(agent: string | undefined): Author {
  if (isKeeper(agent)) return "keeper";
  if (agent === OTHER_PERSON || (db.show && agent?.startsWith("person:") && agent !== db.person.agent))
    return "person";
  return agent?.startsWith("person:") ? "owner" : agent?.startsWith("model:") ? "agent" : "unknown";
}

export const matchesWriter = (who: string[], agent: string) =>
  who.includes(agent) || who.includes(programOf(agent));

/** Whether a record is of the chosen authors, as the service has it: authors and writer ids add up, library
 * beside them leaves out Catalyst's own notes. */
export function ofAuthors(chosen: readonly string[]): (agent: string | undefined) => boolean {
  const words = chosen.flatMap((value) => value.split(",")).filter((word) => word && word !== "all");
  const library = words.includes("library");
  const who = words.filter((word) => word !== "library").flatMap((word) => SAME[word] ?? [word]);
  return (agent) => {
    const author = mockAuthor(agent);
    if (library && author === "keeper") return false;
    return !who.length || who.includes(AUTHOR_OF[author]) || (!!agent && matchesWriter(who, agent));
  };
}

/** The author filter of a request, applied before the limit like the service does. */
function byScope<T extends { ref: string }>(items: T[], url: URL): T[] {
  const holds = ofAuthors(url.searchParams.getAll("author"));
  const writer = new Map(db.records.map((r) => [r.ref, r.agent]));
  return items.filter((i) => holds(writer.has(i.ref) ? writer.get(i.ref) : "person:sample"));
}

/** The same results and order when the person opens the full list from the search window. */
export function matchingRecords(q: string, url: URL) {
  const text = q.toLowerCase();
  const words = text.length > 1 ? wordsOf(text) : [];
  const step = (title: string, ref: string) => {
    const label = title.toLowerCase();
    if (label === text) return 0;
    if (label.startsWith(text)) return 1;
    if (label.includes(text)) return 2;
    const full = `${label} ${textOf(ref)}`;
    return words.length && words.every((word) => full.search(word) >= 0) ? 3 : -1;
  };
  const holds = ofAuthors(url.searchParams.getAll("author"));
  const rows = filterSummaries(db.records, url)
    .filter(writtenSince(url))
    .filter((r) => live(r) && holds(r.agent))
    .map((r) => ({ ...r, step: step(r.label, r.ref) }))
    .filter((r) => r.step >= 0)
    .sort((a, b) => a.step - b.step || b.recorded_at.localeCompare(a.recorded_at));
  return byCrystal(rows, url.searchParams.getAll("crystal")).map((r) => ({
    ...r,
    place: r.step === 3 ? placeOf(r.ref, r.label, words) : undefined,
  }));
}

/** GET /folders like the service: one crystal's folders (empty ones stay with the main crystal), counts by author,
 * and Catalyst's own notes counted apart. */
function folders(url: URL) {
  const crystal = url.searchParams.get("crystal");
  const inCrystal = (r: { ref: string }) => !crystal || crystalIdOf(r.ref) === crystal;
  const scoped = new Set(byScope(db.records, url).map((r) => r.ref));
  const main = !crystal || crystal === MAIN_CRYSTAL;
  const holds = (path: string, r: (typeof db.records)[number]) =>
    r.folder === path || !!r.folder?.startsWith(`${path}/`);
  const tree = folderTree(
    (r) => inCrystal(r) && scoped.has(r.ref) && (!db.show || inLibrary(r, url.searchParams)),
    (path) =>
      db.records.some((r) => inCrystal(r) && holds(path, r)) ||
      (main && !db.records.some((r) => holds(path, r))),
  );
  const keeper = db.records.filter(
    (r) => inCrystal(r) && mockAuthor(r.agent) === "keeper" && (!db.show || live(r)),
  ).length;
  return { ...tree, keeper };
}

/** прочие словари пакетов: неизвестная схема — пустой список, как у службы */
const vocabs: Record<string, unknown[]> = {
  parameter_group: vocabGroup,
  parameter_origin: vocabOrigin,
  rel: vocabRel,
};

/** Обработчики контракта v1 на образцах (метеостанция МС-1). Особые запросы: «ошибка» — 503, «без смысла» — смысловой канал выключен. */
export const handlers = [
  http.get("/api/v1/session", () =>
    HttpResponse.json({
      ...session,
      ...db.session,
      ...(db.show ? { agent: db.person.agent, amem_version: "0.1.0a20" } : {}),
      person: { uid: db.person.uid, name: db.person.name },
    }),
  ),
  // the person of this service: their name signs their records (amemo identity)
  ...keyHandlers,
  ...peopleHandlers,
  http.post("/api/v1/identity/adopt", async ({ request }) => {
    const { uid } = (await request.json()) as { uid?: string };
    if (!uid || !/^[0-9a-f-]{36}$/i.test(uid)) return problem(400, "bad_request", "not a UUID");
    // the id of another person of this base (bob in the sample)
    if (uid === "0193b000-0000-7000-8000-0000000000b0")
      return HttpResponse.json(
        { type: "about:blank", title: "The id is already here", status: 409, code: "identity_taken" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      );
    db.person.uid = uid;
    db.save();
    return HttpResponse.json(db.person);
  }),
  http.patch("/api/v1/identity", async ({ request }) => {
    const { name } = (await request.json()) as { name?: string };
    const text = typeof name === "string" ? name.trim() : "";
    if (!text || text.length > 200)
      return problem(400, "bad_request", "the name: 1 to 200 printable characters are required");
    db.person.name = text;
    db.save();
    return HttpResponse.json(db.person);
  }),
  ...accessHandlers,
  http.get("/api/v1/cloud-access/requests", () => {
    const requests = needsMock.rows.flatMap((row) => {
      if (row.kind !== "signin" || needsMock.gone.has(row.key)) return [];
      const value = row.values as NonNullable<components["schemas"]["NeedValues"]["signin"]>;
      if (db.show && cloudMock.asks().some((r) => r.id === value.id)) return [];
      return [
        {
          id: value.id,
          client_name: row.who?.client,
          redirect_host: value.host,
          client_host: null,
          approved: value.approved,
          name_unverified: value.unverified,
          known: true,
          age_seconds: 10,
          created_at: row.at,
          expires_at: value.until,
        },
      ];
    });
    return HttpResponse.json({ requests: [...requests, ...cloudMock.asks()], rights: rightsMock.proposal() });
  }),
  http.post("/api/v1/cloud-access/requests/:id", async ({ params, request }) => {
    const body = (await request.json()) as Decision;
    const said = cloudMock.decide(`${params.id}`, body);
    if (said) return HttpResponse.json(said);
    const row = needsMock.rows.find(
      (row) => row.kind === "signin" && (row.values as { id?: string }).id === params.id,
    );
    if (!row) return problem(404, "gone");
    if (body.decision === "approve") {
      if (db.show) {
        const sample = db.show;
        const value = row.values as NonNullable<components["schemas"]["NeedValues"]["signin"]>;
        if (!cloudMock.now().enabled) return refusal(409, "address_closed");
        cloudMock.window();
        const ask = cloudMock.ask({
          id: value.id,
          client_name: row.who?.client ?? "Claude",
          redirect_host: value.host,
          name_unverified: value.unverified,
          expires_at: value.until,
        });
        const approved = cloudMock.decide(ask.id, body);
        setTimeout(() => {
          if (db.show !== sample || !cloudMock.asks().some((r) => r.id === ask.id && r.approved)) return;
          cloudMock.typed(ask.id);
          needsMock.gone.add(row.key);
          sample.gone = [...needsMock.gone];
          db.save();
        }, 2400);
        return HttpResponse.json(approved);
      }
      return HttpResponse.json({ id: params.id, decision: "approved", confirm: "K7M-2QX" });
    }
    needsMock.gone.add(row.key);
    return HttpResponse.json({ id: params.id, decision: "denied" });
  }),
  http.get("/api/v1/base", () => HttpResponse.json(base)),
  http.get("/api/v1/folders", ({ request }) => {
    const url = new URL(request.url);
    return unknownCrystal(url) ?? HttpResponse.json(folders(url));
  }),
  http.post("/api/v1/thought-suggestions", async ({ request }) => {
    const { text, crystal } = (await request.json()) as { text: string; crystal?: string | null };
    const terms = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const rows = db.records
      .filter((r) => r.target === "atom" && !["rejected", "deprecated", "superseded"].includes(r.status))
      .flatMap((r) => {
        const payload = db.views[r.ref]?.payload as
          | { scope?: { visibility?: string }; summary_plain?: unknown; body?: unknown }
          | undefined;
        if (payload?.scope?.visibility === "private") return [];
        const document = JSON.stringify([r.label, payload?.summary_plain, payload?.body]).toLowerCase();
        const score = terms.filter((word) => document.includes(word)).length;
        if (text && !score) return [];
        return [{ ref: r.ref, title: r.label, recorded_at: r.recorded_at, score }];
      })
      .sort((a, b) => b.score - a.score || b.recorded_at.localeCompare(a.recorded_at))
      .filter((r) => !crystal || crystalIdOf(r.ref) === crystal)
      .slice(0, 3)
      .map(({ ref, title, recorded_at }) => ({ ref, title, recorded_at, crystal: crystalOf(ref) }));
    return HttpResponse.json(rows);
  }),
  ...(["away", "back"] as const).map((action) =>
    http.post(`/api/v1/records/${action}`, async ({ request }) => {
      if (db.session.role) return refusal(403, "off_in_team");
      if (!db.session.local) return refusal(403, "person_required");
      const { refs } = (await request.json()) as { refs: string[] };
      if (!Array.isArray(refs) || !refs.length) return refusal(400, "bad_request");
      if (refs.length > 2000) return refusal(400, "too_many_chosen");
      const result: components["schemas"]["RecordsAway"] = { done: [], skipped: [] };
      for (const ref of new Set(refs)) {
        const row = db.records.find((r) => r.ref === ref);
        const cloud = db.crystals.find((c) => c.id === crystalIdOf(ref))?.remote;
        const skip = (why: (typeof result.skipped)[number]["why"]) => result.skipped.push({ ref, why });
        if (!row) skip("missing");
        else if (cloud) skip("cloud");
        else if (db.busy.includes(ref)) skip("busy");
        else if (action === "away" && row.merged && row.status === "superseded") skip("joined");
        else if ((action === "away") === ["deprecated", "superseded", "rejected"].includes(row.status))
          skip("already");
        else {
          const view = db.views[ref];
          if (action === "away") {
            db.away[ref] = { before: row.status, at: new Date().toISOString() };
            row.status = "deprecated";
          } else {
            row.status = db.away[ref]?.before ?? "verified";
            delete db.away[ref];
            delete row.merged;
          }
          if (view) {
            view.status = row.status;
            const extra = view as { away_at?: string; merge?: unknown };
            if (action === "away") extra.away_at = db.away[ref]?.at;
            else {
              delete extra.away_at;
              delete extra.merge;
            }
          }
          result.done.push(ref);
        }
      }
      db.save();
      return HttpResponse.json(result);
    }),
  ),
  // подсказки при наборе: часть названия без учёта регистра; пустой запрос — первые записи
  http.get("/api/v1/suggest", ({ request }) => {
    const url = new URL(request.url);
    const text = (url.searchParams.get("q") ?? "")
      .trim()
      .replace(/^[@#[]+/, "")
      .toLowerCase();
    const target = url.searchParams.get("target");
    const kind = url.searchParams.get("kind");
    const limit = Number(url.searchParams.get("limit") ?? 8);
    const rows = db.records
      .filter(live)
      .filter((r) => target !== "entity" || isObjectKind(r.kind_or_class))
      .filter((r) => !kind || r.kind_or_class === kind)
      .filter((r) => !text || r.label.toLowerCase().includes(text))
      .sort(
        (a, b) =>
          Number(b.label.toLowerCase().startsWith(text)) - Number(a.label.toLowerCase().startsWith(text)),
      )
      .slice(0, limit)
      .map((r) => ({ ref: r.ref, target: r.target, kind_or_class: r.kind_or_class, label: r.label }));
    return HttpResponse.json(rows);
  }),
  // «Искать в чужих кристаллах» (net-9): no crystal is kept in brief in the mocks unless a test says so
  http.get("/api/v1/search/far", () => HttpResponse.json({ crystals: [] })),
  http.get("/api/v1/search", async ({ request }) => {
    await delay(150);
    const url = new URL(request.url);
    const q = (url.searchParams.get("q") ?? "").trim();
    const kinds = url.searchParams.getAll("kind");
    if (q === "ошибка") return problem(503, "Служба недоступна", "База не отвечает");
    // выбор объекта (@объект, «о чём»): ищем по всем атомам видов-объектов базы, а не по образцам выдачи
    if (db.show) {
      const rows = matchingRecords(q === "*" ? "" : q.replace(/\s+/g, " "), url);
      const items = rows.slice(0, Number(url.searchParams.get("limit") ?? 10)).map((r, i) => ({
        ref: r.ref,
        revision: db.views[r.ref]?.revision ?? 1,
        crystal: r.crystal,
        author: mockAuthor(r.agent),
        label: r.label,
        recorded_at: r.recorded_at,
        place: r.place,
        snippet: r.place?.text ?? textOf(r.ref).slice(0, 130),
        value: r.value,
        status: r.status,
        merged: r.merged,
        asks: r.asks,
        review_state: db.views[r.ref]?.review_state ?? "none",
        kind: r.kind_or_class,
        score: 1 - i / 100,
        matches: [],
        other_version: otherVersion(r.ref),
      }));
      return HttpResponse.json({ ...search, items, candidate_count: rows.length });
    }
    if (url.searchParams.get("target") === "entity") {
      const w = q === "*" ? "" : q.toLowerCase();
      const hits = db.records
        .filter(live)
        .filter((r) => isObjectKind(r.kind_or_class) && r.label.toLowerCase().includes(w))
        .slice(0, Number(url.searchParams.get("limit") ?? 10))
        .map((r, i) => ({
          ref: r.ref,
          revision: 1,
          label: r.label,
          snippet: "",
          status: r.status,
          merged: r.merged,
          asks: r.asks,
          review_state: "none",
          kind: r.kind_or_class,
          score: 1 - i / 100,
          matches: [],
        }));
      return HttpResponse.json({ ...search, items: hits, candidate_count: hits.length });
    }
    const result = q === "без смысла" ? searchSemanticOff : search;
    const words = wordsOf(q.toLowerCase());
    let items = byCrystal(
      byScope(
        // every question finds the same sample, only this one nothing
        (q && q !== "нет такого" ? result.items : []).map((i) => {
          const other = otherVersion(i.ref);
          const own = db.records.find((r) => r.ref === i.ref);
          const place = placeOf(i.ref, i.label, words);
          return {
            ...i,
            author: mockAuthor(own?.agent ?? "person:sample"),
            ...(own ? { recorded_at: own.recorded_at, status: own.status, merged: own.merged } : {}),
            ...(own?.asks ? { asks: true } : {}),
            ...(own?.value ? { value: own.value } : {}),
            ...(place ? { place } : {}),
            ...(other ? { other_version: other } : {}),
          };
        }),
        url,
      ),
      url.searchParams.getAll("crystal"),
    );
    if (kinds.length) items = items.filter((i) => kinds.includes(i.kind));
    if (url.searchParams.has("tag") || url.searchParams.has("since")) {
      const kept = filterSummaries(db.records, url).filter(writtenSince(url));
      items = items.filter((i) => kept.some((r) => r.ref === i.ref));
    }
    const statuses = url.searchParams.getAll("status");
    items = statuses.length ? items.filter((i) => statuses.includes(i.status)) : items.filter(live);
    const limit = Number(url.searchParams.get("limit") ?? 10);
    return HttpResponse.json({ ...result, items: items.slice(0, limit), candidate_count: items.length });
  }),
  // теги на записях с частотой, как у службы: сначала частые, q — начало тега без регистра;
  // order=recent — сначала теги новых записей (новые записи стоят в начале db.records)
  http.get("/api/v1/tags", ({ request }) => {
    const url = new URL(request.url);
    const counts = tagCounts(db.records.filter(live));
    if (url.searchParams.get("all") === "true") {
      if (["q", "limit", "order"].some((k) => url.searchParams.has(k)))
        return problem(400, "bad_request", "all: q, limit and order are not passed with all=true");
      const cards = tagCounts(db.records.filter((r) => live(r) && card(r)));
      return HttpResponse.json(
        [...counts]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([tag, count]) => ({ tag, count, documents: cards.get(tag) })),
      );
    }
    const q = (url.searchParams.get("q") ?? "").replace(/^#/, "").toLowerCase();
    const recent = url.searchParams.get("order") === "recent";
    const items = [...counts]
      .filter(([t]) => t.toLowerCase().startsWith(q))
      .sort((a, b) => (recent ? 0 : b[1] - a[1] || a[0].localeCompare(b[0])))
      .slice(0, Number(url.searchParams.get("limit") ?? 50))
      .map(([tag, count]) => ({ tag, count }));
    return HttpResponse.json(items);
  }),
  http.get("/api/v1/vocab/kind", () => HttpResponse.json(vocabKind)),
  http.get("/api/v1/vocab/entity_class", () => HttpResponse.json(vocabClass)),
  http.get("/api/v1/vocab/:scheme", ({ params }) => HttpResponse.json(vocabs[String(params.scheme)] ?? [])),
];
