import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";
import { crystalIdOf } from "./crystals";
import { db, newId } from "./db";
import session from "./fixtures/session.json";
import { ofAuthors, ofProjects } from "./handlers";
import { problem } from "./handlers-b";

type Selection = components["schemas"]["Selection"];
type Row = (typeof db.records)[number];
const exports = new Map<string, { anthology: boolean; title: string; atoms: number; entities: number }>();
const uploads = new Map<string, { name: string; damaged: boolean }>();

const OUTDATED = ["deprecated", "superseded"];

/** Записи под отбором, кроме статуса и приватности, — по тем же условиям, что у службы (упрощённо: записи
 * хранилища моков). */
function matching(s: Selection): Row[] {
  const tags = s.tags ?? [];
  const kinds = [...(s.kinds ?? []), ...(s.entity_classes ?? [])];
  const byAuthor = ofAuthors(s.authors ?? []);
  const byProject = ofProjects([...(s.project ? [s.project] : []), ...(s.projects ?? [])]);
  const tagged = (r: Row) => {
    const has = (tag: string) => (r.tags ?? []).some((own) => own === tag);
    return !tags.length || (s.tags_mode === "all" ? tags.every(has) : tags.some(has));
  };
  return db.records.filter(
    (r) =>
      tagged(r) &&
      byProject(r) &&
      byAuthor(r.agent) &&
      (!kinds.length || kinds.includes(r.kind_or_class)) &&
      (!s.refs?.length || s.refs.includes(r.ref)) &&
      (!s.crystals?.length || s.crystals.includes(crystalIdOf(r.ref))) &&
      (!s.since || r.recorded_at >= s.since),
  );
}

type Body = { about?: string[]; scope?: { visibility?: string } } | undefined;
const bodyOf = (ref: string) => db.views[ref]?.payload as Body;
const isPrivate = (ref: string) => bodyOf(ref)?.scope?.visibility === "private";

/** Как POST /bundles/count: сколько войдёт и сколько подходит, но устарело или личное. */
function counted(s: Selection, anthology: boolean) {
  const outdated = anthology ? [] : OUTDATED;
  const statuses: string[] = anthology
    ? ["verified"]
    : s.statuses?.length
      ? s.statuses
      : ["draft", "needs_review", "auto_verified", "verified", ...OUTDATED];
  const rows = matching(s).filter((r) => statuses.includes(r.status) || outdated.includes(r.status));
  const open = rows.filter((r) => s.include_private || !isPrivate(r.ref));
  const taken = open.filter((r) => statuses.includes(r.status));
  return { taken, outdated: open.length - taken.length, private: rows.length - open.length };
}

/** Записи отбора о личном: без него их ссылки сломались бы у получателя (у службы так же — отклонённые и
 * пропавшие записи и все поля со ссылками). */
const blocked = (s: Selection, taken: Row[]) =>
  s.include_private ? [] : taken.filter((r) => bodyOf(r.ref)?.about?.some(isPrivate));

/** Файлы, которых нет на месте: подборка с файлами выходит без них и называет их. */
const notHere = () =>
  Object.values(db.objects).flatMap((o) =>
    (o.versions as { n: number; state?: string }[])
      .filter((v) => v.state === "not_found")
      .map((v) => ({ name: o.original_name, n: v.n })),
  );

/** Отказ экспорта со своим кодом, как у службы. */
const refused = (code: "bundle_empty" | "bundle_blocked", detail: string, extra: object = {}) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status: 422, code, detail, ...extra },
    { status: 422, headers: { "content-type": "application/problem+json" } },
  );

const report = (title: string, rows: { label: string; kind: string }[]) =>
  `<!doctype html><html lang=ru><meta charset=utf-8><title>${title}</title><h1>${title}</h1><p>${rows.length} записей · проверенное и предпочтительное</p>` +
  rows.map((r) => `<article><h3>${r.label}</h3><p>${r.kind}</p></article>`).join("") +
  "</html>";

/** Подборки (часть F): экспорт и антология, скачивание и отчёт, inspect, пробный и настоящий импорт. */
export const handlersF = (zip: () => Promise<ArrayBuffer>) => [
  http.post("/api/v1/bundles/count", async ({ request }) => {
    const b = (await request.json()) as { selection: Selection; anthology?: boolean };
    const { taken, ...rest } = counted(b.selection, !!b.anthology);
    return HttpResponse.json({ records: taken.length, ...rest });
  }),
  http.post("/api/v1/bundles/export", async ({ request }) => {
    const b = (await request.json()) as {
      selection: Selection;
      with_files?: boolean;
      with_packs?: boolean;
      anthology?: boolean;
      title?: string;
      format?: "bundle" | "markdown";
      leave_out?: boolean;
    };
    if (b.format === "markdown" && (b.anthology || b.with_packs))
      return problem(400, "Неверный запрос", "format markdown: заметки — без антологии и без пакетов");
    if (b.anthology && b.with_packs)
      return problem(
        400,
        "Неверный запрос",
        "with_packs: антология пакеты не копирует — у получателя нужны те же пакеты",
      );
    const { taken } = counted(b.selection ?? {}, !!b.anthology);
    if (!taken.length) return refused("bundle_empty", "the selection has no records");
    const held = blocked(b.selection ?? {}, taken);
    const left = held.map((r) => ({ ref: r.ref, label: r.label, why: "private" }));
    const atoms = taken.length - left.length;
    if (left.length && (!b.leave_out || !atoms)) {
      const targets = held.flatMap((r) => bodyOf(r.ref)?.about?.filter(isPrivate) ?? []);
      return refused("bundle_blocked", "records of the bundle refer to atoms that cannot be exported", {
        blocked: [...new Set(targets)].map((ref) => ({ ref, why: "private" })),
        records: left,
      });
    }
    const gone = b.with_files ? notHere() : [];
    const lost = gone.map((f) => `${f.name} v${f.n}`).join(", ");
    const told = {
      ...(gone.length
        ? {
            missing_files: gone.length,
            missing_names: [...new Set(gone.map((f) => f.name))],
            warnings: [`${gone.length} files are not here and are left out: ${lost}`],
          }
        : {}),
      ...(left.length ? { left } : {}),
    };
    const id = newId("task");
    exports.set(id, {
      anthology: !!b.anthology,
      title: b.title || "Антология",
      atoms,
      entities: 0,
    });
    if (b.format === "markdown")
      return HttpResponse.json({
        id,
        summary: {
          format: "amemo.notes-md/1",
          // An older export counts one of the records separately.
          counts: { notes: atoms - 1, objects: 1, files: b.with_files ? 2 : 0 },
          with_files: !!b.with_files,
          with_packs: false,
          packs: [],
          ...told,
        },
        download: `/api/v1/bundles/${id}/download`,
        report: null,
      });
    return HttpResponse.json({
      id,
      summary: {
        format: "amem.bundle/2",
        counts: {
          atoms,
          links: Math.round(atoms * 0.7),
          objects: b.with_files ? 2 : 0,
          sources: atoms,
        },
        with_files: !!b.with_files,
        with_packs: !!b.with_packs,
        packs: [
          "core",
          "meteo",
          ...(b.with_packs && db.templates.some((t) => t.pack === "mine") ? ["mine"] : []),
        ],
        ...told,
      },
      download: `/api/v1/bundles/${id}/download`,
      report: b.anthology ? `/api/v1/bundles/${id}/report` : null,
    });
  }),
  http.get("/api/v1/bundles/:id/download", async ({ params }) => {
    if (!exports.has(String(params.id))) return problem(404, "Подборки нет");
    return HttpResponse.arrayBuffer(await zip(), {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="amemo-${params.id}.zip"`,
      },
    });
  }),
  http.get("/api/v1/bundles/:id/report", ({ params }) => {
    const e = exports.get(String(params.id));
    if (!e?.anthology) return problem(404, "Отчёт есть только у антологии");
    const rows = db.records
      .filter((r) => r.status === "verified" && r.target === "atom")
      .map((r) => ({ label: r.label, kind: r.kind_or_class }));
    return new HttpResponse(report(e.title, rows), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }),
  http.post("/api/v1/bundles/inspect", async ({ request }) => {
    const form = await request.formData();
    const file = form.get("file") as File | null;
    if (!file) return problem(422, "Нужен файл подборки");
    if (!/\.zip$/i.test(file.name))
      return problem(422, "Это не подборка", "Нужен zip, собранный amemo (amem.bundle/2 или /1)");
    const damaged = /битый|broken/i.test(file.name);
    const upload_id = newId("task");
    uploads.set(upload_id, { name: file.name, damaged });
    return HttpResponse.json({
      upload_id,
      report: {
        format: "amem.bundle/2",
        created_at: "2026-11-08T09:00:00Z",
        base_id: "0193b000-0000-7000-8000-0000000000ff",
        agent: "person:boris",
        selection: { tags: ["зима"], statuses: ["verified"] },
        packs: [{ name: "meteo", version: "1.0.0" }],
        counts: { atoms: 7, links: 3, objects: 1, sources: 4 },
        ok: !damaged,
        damaged: damaged ? ["atoms.jsonl"] : [],
        unexpected: [],
      },
    });
  }),
  http.post("/api/v1/bundles/import", async ({ request }) => {
    const b = (await request.json()) as {
      upload_id: string;
      trust?: "keep" | "review";
      dry_run?: boolean;
      crystal?: string | null;
    };
    if (b.crystal && !db.crystals.some((c) => c.id === b.crystal && !c.retired))
      return problem(404, "Кристалла нет");
    const u = uploads.get(b.upload_id);
    if (!u) return problem(404, "Загрузки нет — выберите файл заново");
    if (u.damaged) return problem(422, "Подборка повреждена", "Часть atoms.jsonl не сходится с манифестом");
    const review = b.trust === "review";
    const res = {
      complete: true,
      counts: { new: 4, same: 2, changed: 1, entities_new: 1 },
      queued: review ? [{ reason: "imported", count: 5 }] : [{ reason: "imported", count: 1 }],
      warnings: ["Пакет meteo 1.0.0 — тот же, что в кристалле"],
      collisions: [],
      report: { dry_run: b.dry_run !== false },
      changeset_id: b.dry_run !== false ? null : newId("task"),
    };
    if (b.dry_run === false) {
      const now = new Date().toISOString();
      for (let i = 0; i < 4; i++) {
        const ref = newId("atm");
        db.records.unshift({
          ref,
          target: "atom",
          label: `Из подборки: наблюдение ${i + 1}`,
          kind_or_class: "fact",
          status: review ? "needs_review" : "verified",
          folder: "Ресурсы",
          about: [],
          tags: ["зима"],
          recorded_at: now,
          agent: session.agent,
        } as never);
        if (b.crystal) db.placement[ref] = b.crystal;
      }
      db.events.push({
        type: "revision",
        id: newId("task"),
        at: now,
        ref: db.records[0]?.ref,
        label: "Импорт подборки",
        agent: session.agent,
        revision: 1,
      } as never);
      db.save();
    }
    return HttpResponse.json(res);
  }),
];
