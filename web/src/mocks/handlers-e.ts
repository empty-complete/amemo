import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { db, inLibrary } from "./db";
import backups from "./fixtures/backups.json";
import baseFx from "./fixtures/base.json";
import objectsFx from "./fixtures/objects-b.json";
import session from "./fixtures/session.json";
import { problem } from "./handlers-b";
import { facets, filterItems } from "./reviewGroups";
import { handlersMerges, joinedText } from "./sampleMerges";

const open = () => db.reviewItems.filter((i) => i.state === "queued" || i.state === "claimed");
const ago = (iso: string) => {
  const m = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 60 ? `${m} мин назад` : `${Math.round(m / 60)} ч назад`;
};

function withContext(i: (typeof db.reviewItems)[number]) {
  const v = (db.views[i.ref] ?? db.reviewViews[i.id]?.record) as
    | {
        sources?: { object?: string; object_name?: string }[];
        about?: { ref: string; label: string }[];
      }
    | undefined;
  const src = v?.sources?.[0];
  return {
    ...i,
    source: src?.object ? { object: src.object, object_name: src.object_name ?? src.object } : null,
    about: v?.about ?? [],
  };
}

type Rec = { recommend: "accept" | "reject"; sure: boolean; reason: string };
const recOf = (i: object) => (i as { recommendation?: Rec | null }).recommendation ?? null;
const NOT_BATCH = [
  "semantic",
  "high_risk",
  "edit",
  "imported",
  "divergence",
  "audit",
  "calibration",
  "duplicate",
];
const sureOne = (i: { reason: string }) => !NOT_BATCH.includes(i.reason) && !!recOf(i)?.sure;
const batches: Record<string, string[]> = {};
const REC_ID = "0193a000-0000-7000-8000-0000000000cc"; // образец: у совета один id

/** Проверка (часть E): очередь, пункт, решение (409 — уже решено), статистика, «База» и бэкапы. */
export const documentSettings = {
  docs: { path: null as string | null, exists: false, locked: false },
  search: {
    semantic: "used" as "used" | "unavailable",
    reason: null as string | null,
    on: true,
    locked: false,
    state: "works" as "off" | "loading" | "works" | "unavailable",
    why: null as string | null,
    missing: null as number | null,
  },
  ocr: {
    mode: "auto" as "auto" | "tesseract" | "none",
    languages: ["rus", "eng"],
    choices: ["rus", "eng"],
    installed: ["eng", "rus"],
    working: ["rus", "eng"],
    locked: false,
  },
  config: "/home/anna/.config/amemo/amemo.toml",
};

export const handlersE = [
  http.get("/api/v1/review/items", ({ request }) => {
    const u = new URL(request.url);
    const state = u.searchParams.get("state");
    const reason = u.searchParams.get("reason");
    const record = u.searchParams.get("record");
    const items = db.reviewItems
      // как контракт: без state — пункты в любом состоянии
      .filter((i) => !state || i.state === state)
      .filter((i) => !reason || i.reason === reason)
      .filter((i) => !record || i.ref === record)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map(withContext);
    return HttpResponse.json(items);
  }),
  http.get("/api/v1/review/queue", ({ request }) => {
    const p = new URL(request.url).searchParams;
    const state = p.get("state") ?? "open";
    const who = p.get("who") ?? (state === "done" ? "all" : "person");
    const find = (p.get("q") ?? "").trim().toLowerCase();
    const rows = db.reviewItems
      .map(withContext)
      .filter(
        (it) =>
          (state === "done" ? it.state === "done" : ["claimed", "queued"].includes(it.state)) &&
          (!p.get("reason") || it.reason === p.get("reason")) &&
          (!find || it.label.toLowerCase().includes(find) || it.ref.toLowerCase().includes(find)),
      )
      .sort(
        (a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
      ) as components["schemas"]["ReviewItem"][];
    const doc = p.get("object") || undefined;
    const about = p.get("about") || undefined;
    // названная причина показывает человеку все её пункты (amemo/review_queue.py)
    const forPerson = (it: components["schemas"]["ReviewItem"]) =>
      it.reason !== "semantic" || Boolean(p.get("reason"));
    const visible = (it: components["schemas"]["ReviewItem"]) =>
      who === "all" || (who === "model" ? it.reason === "semantic" : forPerson(it));
    const scope = filterItems(rows, { object: doc, about });
    const filtered = scope.filter(visible);
    const offset = Number(p.get("cursor"));
    const limit = Number(p.get("limit") ?? 50);
    const names = { none: "-", entities: "ent" };
    return HttpResponse.json({
      items: filtered.slice(offset, offset + limit),
      next_cursor: offset + limit < filtered.length ? String(offset + limit) : null,
      counts: {
        total: filtered.length,
        person: scope.filter(forPerson).length,
        model: scope.filter((it) => it.reason === "semantic").length,
      },
      facets: {
        docs: facets(filterItems(rows.filter(visible), { about }), names).docs,
        about: facets(filterItems(rows.filter(visible), { object: doc }), names).about,
        reasons: [...new Set(filtered.map((i) => i.reason))].map((key) => ({
          key,
          count: filtered.filter((i) => i.reason === key).length,
          batch: filtered.filter((i) => i.reason === key && sureOne(i)).length,
        })),
      },
    });
  }),
  // групповое принятие советов Каталиста (amemo/review_batch.py): список, применение, отмена
  http.get("/api/v1/review/batch", ({ request }) => {
    const reason = new URL(request.url).searchParams.get("reason");
    const items = open()
      .filter((i) => (!reason || i.reason === reason) && sureOne(i))
      .map((i) => {
        const rec = recOf(i);
        return {
          item: i.id,
          ref: i.ref,
          reason: i.reason,
          recommend: rec?.recommend,
          why: rec?.reason,
          label: i.label,
          recommendation: REC_ID,
        };
      });
    return HttpResponse.json({ items, count: items.length });
  }),
  http.post("/api/v1/review/batch", async ({ request }) => {
    const { items: shown } = (await request.json()) as { items: { item: string; recommendation: string }[] };
    const items = shown.map((s) => s.item);
    const batch = crypto.randomUUID();
    const applied = [];
    for (const id of items) {
      const it = db.reviewItems.find((i) => i.id === id);
      if (!it || !sureOne(it)) continue;
      it.state = "done";
      batches[batch] = [...(batches[batch] ?? []), id];
      applied.push({
        item: id,
        ref: it.ref,
        status: recOf(it)?.recommend === "accept" ? "verified" : "rejected",
      });
    }
    return HttpResponse.json({ batch, applied, skipped: [] });
  }),
  http.post("/api/v1/review/batch/:id/undo", ({ params }) => {
    const ids = batches[String(params.id)];
    if (!ids) return problem(404, "Нет такого решения");
    delete batches[String(params.id)];
    for (const id of ids) {
      const it = db.reviewItems.find((i) => i.id === id);
      if (it) it.state = "queued";
    }
    return HttpResponse.json({
      batch: params.id,
      undone: ids.map((id) => ({ item: id, ref: "", reopened: [id] })),
      skipped: [],
    });
  }),
  http.get("/api/v1/review/items/:id", ({ params }) => {
    const v = db.reviewViews[String(params.id)];
    if (!v) return problem(404, "Пункта нет");
    const item = db.reviewItems.find((i) => i.id === params.id) ?? v.item;
    // запись — из хранилища: решение меняет её статус
    const record = db.views[item.ref] ?? v.record;
    return HttpResponse.json({ ...v, item, record });
  }),
  http.post("/api/v1/review/items/:id/resolve", async ({ params, request }) => {
    const { outcome, note } = (await request.json()) as {
      outcome: "confirmed" | "refuted" | "uncertain";
      note?: string;
    };
    const it = db.reviewItems.find((i) => i.id === params.id);
    if (!it) return problem(404, "Пункта нет");
    if (it.state === "done" || it.state === "obsolete") {
      const d = db.decisions.find((x) => x.id === it.id);
      // as the service: code review_closed, with who and when
      const by = `${(d?.by ?? it.author ?? "кто-то").replace(/^person:/, "")}, ${ago(d?.at ?? it.closed_at ?? it.created_at)}`;
      return HttpResponse.json(
        { type: "about:blank", title: "Уже решено", status: 409, code: "review_closed", detail: by, by },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      );
    }
    const now = new Date().toISOString();
    it.state = "done";
    (it as { closed_at: string | null }).closed_at = now;
    const status = outcome === "confirmed" ? "verified" : outcome === "refuted" ? "rejected" : "needs_review";
    const s = db.records.find((r) => r.ref === it.ref);
    if (s) s.status = status as never;
    const v = db.views[it.ref];
    if (v) {
      v.status = status as never;
      v.review_state = (
        outcome === "confirmed" ? "accepted" : outcome === "refuted" ? "declined" : "pending"
      ) as never;
      v.open_items = v.open_items.filter((o) => o.id !== it.id);
    }
    db.decisions.push({ id: it.id, outcome, by: session.agent, at: now });
    db.events.push({
      type: "review",
      id: `rv-${it.id}`,
      at: now,
      ref: it.ref,
      label: it.label,
      agent: session.agent,
      review_state: v?.review_state ?? "accepted",
      ...(note ? { note } : {}),
    } as never);
    db.save();
    return HttpResponse.json({ verification_id: crypto.randomUUID(), status, queued: [] });
  }),
  // явные пары дубликатов (спецификация дубликатов): в образце очереди их нет
  http.get("/api/v1/duplicates/clear", () => HttpResponse.json({ items: [] })),
  ...handlersMerges,
  http.get("/api/v1/merges/preview", ({ request }) => {
    const q = new URL(request.url).searchParams;
    const survivor = q.get("survivor") ?? "";
    const retired = q.get("retired") ?? "";
    const view = db.views[survivor];
    if (!view) return problem(404, "not_found");
    const { revision, payload } = view;
    const body = db.show ? joinedText(survivor, retired) : payload;
    return HttpResponse.json({ survivor, retired, revision, body, same: [], differs: ["body"] });
  }),
  http.get("/api/v1/duplicates/candidates", () => HttpResponse.json({ items: [] })),
  // «Документы» и «Поиск по смыслу» (G25): папка не задана, поиск включён, распознавание само по найденным языкам
  http.get("/api/v1/settings/documents", () =>
    HttpResponse.json(db.show ? { ...documentSettings, config: "D:\\amemo\\amemo.toml" } : documentSettings),
  ),
  http.put("/api/v1/settings/documents", async ({ request }) => {
    const body = (await request.json()) as {
      docs?: string | null;
      semantic?: boolean;
      ocr?: "auto" | "tesseract" | "none";
      ocr_languages?: string[];
    };
    if ("docs" in body)
      documentSettings.docs = { path: body.docs ?? null, exists: !!body.docs, locked: false };
    if (body.semantic !== undefined)
      documentSettings.search = {
        ...documentSettings.search,
        on: body.semantic,
        semantic: body.semantic ? "used" : "unavailable",
        reason: body.semantic ? null : "backend_disabled",
        state: body.semantic ? "works" : "off",
      };
    if (body.ocr) documentSettings.ocr = { ...documentSettings.ocr, mode: body.ocr };
    if (body.ocr_languages)
      documentSettings.ocr = {
        ...documentSettings.ocr,
        languages: body.ocr_languages,
        working: body.ocr_languages,
      };
    if (documentSettings.ocr.mode === "none") documentSettings.ocr.working = [];
    return HttpResponse.json(documentSettings);
  }),
  http.post("/api/v1/duplicates/scan", () =>
    HttpResponse.json({ pairs: 0, merged: [], queued: [], clear: 0, skipped: 0, stopped: false }),
  ),
  http.get("/api/v1/review/stats", ({ request }) => {
    const days = Number(new URL(request.url).searchParams.get("days") ?? 7);
    const byReason: Record<string, { queued: number; claimed: number }> = {};
    for (const i of open()) {
      const b = byReason[i.reason] ?? { queued: 0, claimed: 0 };
      b[i.state === "claimed" ? "claimed" : "queued"] += 1;
      byReason[i.reason] = b;
    }
    const done = db.reviewItems.filter((i) => i.state === "done" && i.closed_at);
    const byDoneReason: Record<string, { count: number; median_s: number }> = {};
    for (const reason of new Set(done.map((i) => i.reason))) {
      const seconds = done
        .filter((i) => i.reason === reason)
        .map((i) => (Date.parse(i.closed_at as string) - Date.parse(i.created_at)) / 1000)
        .sort((a, b) => a - b);
      const middle = Math.floor(seconds.length / 2);
      byDoneReason[reason] = {
        count: seconds.length,
        median_s: ((seconds[middle] ?? 0) + (seconds[Math.floor((seconds.length - 1) / 2)] ?? 0)) / 2,
      };
    }
    const records: Record<"atoms" | "entities", Record<string, number>> = { atoms: {}, entities: {} };
    for (const r of db.records) {
      const group = records.atoms;
      group[r.status] = (group[r.status] ?? 0) + 1;
    }
    const verdicts: Record<string, number> = {};
    for (const o of Object.values(objectsFx))
      for (const c of o.cited_by) verdicts[c.verdict ?? "none"] = (verdicts[c.verdict ?? "none"] ?? 0) + 1;
    return HttpResponse.json({
      now: new Date().toISOString(),
      days,
      queue: byReason,
      done: { by_reason: byDoneReason },
      records,
      verdicts,
      changesets: { approved: db.events.length, rejected: 0, error_codes: {} },
      audit: {
        decided: db.reviewItems.filter((i) => i.reason === "audit" && i.state === "done").length,
        refuted: 0,
      },
      // проверяющая модель: в образцах она проходила вчера и решила 12 пунктов
      verifier: { last_at: new Date(Date.now() - 86_400_000).toISOString(), decided: 12 },
    });
  }),
  http.get("/api/v1/base", () =>
    HttpResponse.json({
      ...baseFx,
      ...(db.show ? { amem_version: "0.1.0a20" } : {}),
      counts: {
        atoms: db.show ? db.records.filter((row) => inLibrary(row)).length : db.records.length,
        entities: 0,
        objects: Object.keys(db.objects).length,
        links:
          (db.show ? 0 : baseFx.counts.links) +
          db.graph.edges.filter((e) => e.rel !== "about" && e.rel !== "derived_from").length,
      },
      packs: [
        ...baseFx.packs,
        ...(db.templates.some((t) => t.pack === "mine")
          ? [{ name: "mine", version: "1", digest: "sha256-c1:mine" }]
          : []),
      ],
      review_open: open().filter((i) => i.reason !== "semantic").length,
      to_compare: open().filter((i) => i.reason === "semantic").length,
    }),
  ),
  http.get("/api/v1/backups", () => {
    if (!db.show) return HttpResponse.json(backups);
    return HttpResponse.json([
      ...(db.show.snapshots ?? []),
      ...backups.map(({ size }, i) => {
        const created_at = new Date(Date.now() - (5 + i * 24) * 3_600_000).toISOString();
        return { name: `amemo-${created_at.slice(0, 16).replace(":", "-")}.dump`, created_at, size };
      }),
    ]);
  }),
  http.post("/api/v1/backups/snapshot", () => {
    if (!db.show) return;
    const created_at = new Date().toISOString();
    db.show.snapshots ??= [];
    const snapshots: components["schemas"]["Backup"][] = db.show.snapshots;
    const name = `amemo-${created_at.slice(0, 19).replaceAll(":", "-")}-${snapshots.length + 1}`;
    snapshots.unshift({ name, created_at, kind: "snapshot" });
    db.save();
    return HttpResponse.json({ name, created_at, outside_files: 0, carried: 0, missing: 0 });
  }),
  // files of the documents folder that no copy of the base holds (the page «Копии»)
  http.get("/api/v1/backups/outside", () => HttpResponse.json({ outside_files: 0 })),
];
