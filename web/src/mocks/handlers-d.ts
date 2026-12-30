import { HttpResponse, http } from "msw";
import type { components, operations } from "../api/schema";
import { normalize } from "../features/source/quote";
import { tidied } from "../features/text/textForm";
import { hasText, type LangString, pickText } from "../ui/lang";
import { db, newId, rememberEdit, sampleWriter } from "./db";
import session from "./fixtures/session.json";
import textManual from "./fixtures/text-manual.json";
import vocabKind from "./fixtures/vocab-kind.json";
import vocabProperty from "./fixtures/vocab-property.json";
import { problem } from "./handlers-b";
import { isObjectKind } from "./objects";

type Spoken = operations["spokenChange"]["requestBody"]["content"]["application/json"];
type Schemas = components["schemas"];
type L = LangString;
type Sel = { type: string; value?: unknown; label?: string };
type Src = { object?: string; object_version?: number; selectors?: Sel[]; quote?: string | null };
type Value = { property?: string; amount?: number; value_text?: string; unit?: string; value_state?: string };
type Payload = {
  ref?: string;
  kind?: string;
  entity_class?: string;
  label?: L;
  summary_plain?: L;
  body?: L;
  about?: string[];
  tags?: string[];
  basis?: string;
  content?: { values?: Value[] };
  sources?: Src[];
  scope?: { folder?: string };
};
type Proposal = { target: "atom" | "entity"; payload: Payload; record_id?: string | null };
type LinkP = { src: string; dst: string; rel: string; note?: Schemas["LinkView"]["note"] };
type Issue = { code: string; severity: "violation"; message: string; path: string; ref: string };

/** The text a new record begins with, as the service keeps it: no empty lines before it, no white space after it. */
function startText(start: { ru?: string; en?: string } | null | undefined): L | undefined {
  const kept = Object.entries(start ?? {}).flatMap(([slot, text]) =>
    text?.trim() ? [[slot, text.replace(/^\s*\n/, "").trimEnd()]] : [],
  );
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** What a save is checked with: another state of the kind has another stamp. */
const stampOf = ({ label, description, form, body, widgets, start, added }: Schemas["TemplateView"]) =>
  JSON.stringify([label, description, form, body, widgets, start, added]);

const kindChanged = (code: string) =>
  problem(409, "The kind was changed meanwhile", `the kind ${code} was changed`, "kind_changed");

/** Every kind of the sample. The service supplies the default atom form even when a vocabulary kind has no template;
 * what the person added to a kind out of the box lies over it. library — with the stamp and the records put away. */
function kindViews(library: boolean): Schemas["TemplateView"][] {
  const stored = db.templates as unknown as Schemas["TemplateView"][];
  const form = stored.find((t) => t.code === "fact")?.form ?? [];
  const bare = vocabKind.filter((kind) => !stored.some((t) => t.code === kind.code));
  const plain = bare.map((kind): Schemas["TemplateView"] => ({
    code: kind.code,
    label: kind.label,
    family: kind.family as Schemas["TemplateView"]["family"],
    pack: kind.pack,
    target: "atom",
    applies_to: kind.code,
    description: null,
    form,
    body: "wanted",
    widgets: ["sources", "links"],
    editable: false,
  }));
  return [...stored, ...plain].map(({ start: shipped, ...kind }) => {
    const page = db.kindPages[kind.code];
    const start = page?.start ?? shipped;
    const records = db.records.filter((r) => r.kind_or_class === kind.code);
    const away = records.filter((r) => db.away[r.ref]).length;
    const view: Schemas["TemplateView"] = {
      ...kind,
      ...(hasText(start) ? { start } : {}),
      ...(kind.editable ? {} : { added: page?.added ?? [] }),
      records: records.length - away,
    };
    return library ? { ...view, away, stamp: stampOf(view) } : view;
  });
}

/** Счётчик запросов записи — e2e проверяет, что «Отменить» ничего не отправил. */
export const writeLog: string[] = [];

const MANUAL = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";
const manualText = normalize(textManual.pages.join("\n"));
const labelOf = (ref: string) =>
  db.records.find((r) => r.ref === ref)?.label ??
  (pickText((db.views[ref]?.payload as Payload | undefined)?.label) || undefined) ??
  ref;
const familyOf = (kind: string, _target?: string) =>
  isObjectKind(kind)
    ? "object"
    : ["fact", "parameter", "term", "requirement", "sensor_reading"].includes(kind)
      ? "source"
      : "work";

function check(proposals: Proposal[]): Issue[] {
  const out: Issue[] = [];
  proposals.forEach((p, i) => {
    const ref = `proposals[${i}]`;
    if (!hasText(p.payload.label))
      out.push({
        code: "required",
        severity: "violation",
        message: "Нужен заголовок",
        path: "label.ru",
        ref,
      });
    // папка — не часть ревизии: служба отклоняет scope.folder по схеме v1, перенос — POST /records/{ref}/folder
    if ((p.payload.scope as Record<string, unknown> | undefined)?.folder !== undefined)
      out.push({
        code: "schema",
        severity: "violation",
        message: "Breaks a rule of its kind: Extra inputs are not permitted",
        path: "scope.folder",
        ref,
      });
    // как шаблон ядра has_label: у каждого атома есть пояснение «простыми словами»; виду-объекту оно не нужно
    // (абстрактный шаблон object)
    if (!isObjectKind(p.payload.kind) && !hasText(p.payload.summary_plain))
      out.push({
        code: "required",
        severity: "violation",
        message: "Нет пояснения «простыми словами».",
        path: "summary_plain",
        ref,
      });
    const tpl = db.templates.find((t) => t.code === (p.payload.kind ?? p.payload.entity_class));
    for (const f of tpl?.form ?? []) {
      if (!f.required) continue;
      const v = f.path.startsWith("content.values")
        ? p.payload.content?.values?.[0]
        : (p.payload as Record<string, unknown>)[f.path];
      const empty =
        v == null ||
        (Array.isArray(v) && !v.length) ||
        (typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length);
      if (empty)
        out.push({
          code: "required",
          severity: "violation",
          message: `Нужно: ${pickText(f.label).toLowerCase()}`,
          path: f.path,
          ref,
        });
    }
    (p.payload.sources ?? []).forEach((s, j) => {
      if (s.object?.replace(/^obj:/, "") === MANUAL && s.quote && !manualText.includes(normalize(s.quote))) {
        const words = normalize(s.quote).split(" ").slice(0, 2).join(" ");
        const at = manualText.indexOf(words);
        const near = at >= 0 ? textManual.pages.join(" ").slice(at, at + 80) : "";
        out.push({
          code: "quote_not_found",
          severity: "violation",
          message: near ? `Цитаты на странице нет. Ближайшее в файле: «${near}»` : "Цитаты в файле нет",
          path: `sources[${j}].quote`,
          ref,
        });
      }
    });
  });
  return out;
}

function sourceViews(p: Payload) {
  return (p.sources ?? []).map((s) => {
    const id = s.object?.replace(/^obj:/, "") ?? "";
    const o = db.objects[id];
    return {
      object: id,
      object_name: o?.original_name,
      object_kind: o?.kind ?? "file",
      media_type: o?.media_type ?? undefined,
      object_version: s.object_version ?? 1,
      selectors: s.selectors ?? [],
      quote: s.quote ?? undefined,
      role: "primary",
      verdict: s.quote ? "ok" : "by_locator",
    };
  });
}

/** Карточка объекта образца отвечает на записанное: поле стало известно, вопрос открыт. */
function touchCard(p: Payload, ref: string) {
  const card = db.card;
  if (!p.about?.includes(card.record.ref)) return;
  const v = p.content?.values?.[0];
  const f = v?.property ? card.fields.find((x) => x.property === v.property) : undefined;
  if (!f || !v) return;
  const field = f as Record<string, unknown>;
  if (v.value_state === "unknown") {
    field.state = "asked";
    field.ask = pickText(p.label);
  } else {
    field.state = "known";
    field.value = { amount: v.amount, value_text: v.value_text, unit: v.unit };
    field.basis = p.basis ?? "author";
    field.by = "person";
  }
  field.atoms = [...((field.atoms as string[]) ?? []), ref];
}

function write(proposals: Proposal[], links: LinkP[], crystal?: string, sampleRef?: string) {
  const now = new Date().toISOString();
  const written = db.show ? sampleWriter() : { agent: session.agent };
  const temp = new Map<string, string>();
  const records = proposals.map((p) => {
    const kind = p.payload.kind ?? p.payload.entity_class ?? "note";
    const label = pickText(p.payload.label);
    if (p.record_id) {
      const v = db.views[p.record_id];
      if (!v) throw new Error(`нет записи ${p.record_id}`);
      // правка своей записи — «проверено» (3c); записи модели — статус прежний (решение 11.11.2026)
      const kept = !String(v.agent).startsWith("person:");
      const status = kept ? v.status : "verified";
      db.revisions[p.record_id] = { ...db.revisions[p.record_id], [v.revision]: v.payload };
      v.payload = p.payload as never;
      v.revision += 1;
      v.recorded_at = now;
      v.status = status as never;
      v.sources = sourceViews(p.payload) as never;
      const s = db.records.find((r) => r.ref === p.record_id);
      if (s) Object.assign(s, { label, recorded_at: now, status, tags: p.payload.tags ?? [] });
      if (s && db.show) {
        const about = (p.payload.about ?? []).map((ref) => ({ ref, label: labelOf(ref) }));
        Object.assign(s, written, { about, kind_or_class: kind });
        Object.assign(v, written, { about });
        db.records = [s, ...db.records.filter((row) => row !== s)];
      }
      db.events.push({
        type: "revision",
        id: newId("task"),
        at: now,
        ref: p.record_id,
        label,
        ...written,
        revision: v.revision,
      } as never);
      return {
        label,
        target: p.target,
        record_id: p.record_id,
        revision_id: newId("task"),
        created: false,
        status,
        review_state: "none",
      };
    }
    const ref = sampleRef ?? newId("atm");
    if (crystal && db.show) db.placement[ref] = crystal;
    if (p.payload.ref) temp.set(String(p.payload.ref), ref);
    const about = (p.payload.about ?? []).map((r) => ({ ref: r, label: labelOf(r) }));
    const folder = p.payload.scope?.folder ?? null;
    if (sampleRef) delete p.payload.scope;
    db.views[ref] = {
      ref,
      target: p.target,
      revision: 1,
      payload: p.payload,
      status: "verified",
      review_state: "none",
      recorded_at: now,
      ...written,
      folder,
      about,
      ancestors: [],
      sources: sourceViews(p.payload),
      open_items: [],
      usefulness: null,
    } as never;
    db.records.unshift({
      ref,
      target: p.target,
      label,
      kind_or_class: kind,
      status: "verified",
      folder,
      about,
      tags: p.payload.tags ?? [],
      recorded_at: now,
      ...written,
    } as never);
    db.graph.nodes.push({
      ref,
      label,
      kind_or_class: kind,
      family: familyOf(kind, p.target),
      status: "verified",
      pending: false,
      degree: about.length,
    } as never);
    for (const a of about)
      db.graph.edges.push({ src: ref, dst: a.ref, rel: "about", confidence: null } as never);
    db.events.push({
      type: "revision",
      id: newId("task"),
      at: now,
      ref,
      label,
      ...written,
      revision: 1,
    } as never);
    touchCard(p.payload, ref);
    return {
      label,
      ref,
      target: p.target,
      record_id: ref,
      revision_id: newId("task"),
      created: true,
      status: "verified",
      review_state: "none",
    };
  });
  for (const l of links) {
    const src = temp.get(l.src) ?? l.src;
    const dst = temp.get(l.dst) ?? l.dst;
    if (db.show && db.graph.edges.some((e) => e.src === src && e.dst === dst && e.rel === l.rel)) continue;
    db.graph.edges.push({ src, dst, rel: l.rel, confidence: null, ...(db.show ? { note: l.note } : {}) });
  }
  return records;
}

/** Give a note of the walkthrough the same list row, graph node and history as a typed note. */
export function writeSample(ref: string, payload: Payload, crystal?: string) {
  write([{ target: "atom", payload }], [], crystal, ref);
}

/** Запись человека (часть D): /submit с правилами уровней 1–2 образца, шаблоны, объекты, задачи, папки. */
type DeviceCopy = {
  v: 1;
  id: string;
  text: string;
  slot: "ru" | "en";
  about: string | null;
  updated: string;
  typing: boolean;
};
export const deviceDrafts = new Map<string, DeviceCopy>();

export const handlersD = [
  // поиск для выбора объекта или записи в правке: по подписи и кодам среди записей хранилища моков
  http.get("/api/v1/search", ({ request }) => {
    const u = new URL(request.url);
    const target = u.searchParams.get("target");
    if (!target) return; // обычный поиск — образец части A
    const raw = (u.searchParams.get("q") ?? "").toLowerCase();
    const q = raw === "*" ? "" : raw;
    const items = db.records
      .filter(
        (r) =>
          (target !== "entity" || isObjectKind(r.kind_or_class)) && (!q || r.label.toLowerCase().includes(q)),
      )
      .slice(0, Number(u.searchParams.get("limit") ?? 8))
      .map((r, i) => ({
        ref: r.ref,
        revision: 1,
        label: r.label,
        snippet: r.label,
        status: r.status,
        review_state: "none",
        asks: r.asks,
        kind: r.kind_or_class,
        about: r.about ?? [],
        score: 1 - i / 100,
        matches: [{ channel: "label", rank: i + 1 }],
      }));
    return HttpResponse.json({
      recipe: "exact_fact",
      semantic: "used",
      candidate_count: items.length,
      items,
      retrieval_id: null,
    });
  }),
  http.get("/api/v1/live/drafts", () => HttpResponse.json({ drafts: Object.values(db.liveDrafts) })),
  http.get("/api/v1/live/drafts/:ref", ({ params }) =>
    HttpResponse.json(db.liveDrafts[String(params.ref)] ?? { state: "none", payload: {} }),
  ),
  http.put("/api/v1/live/drafts/:ref", async ({ params, request }) => {
    const ref = String(params.ref);
    const draft = (await request.json()) as Schemas["LiveDraft"];
    db.liveDrafts[ref] = { ...draft, ref };
    db.save();
    return HttpResponse.json({ ref, saved: "device" });
  }),
  http.delete("/api/v1/live/drafts/:ref", ({ params }) => {
    delete db.liveDrafts[String(params.ref)];
    db.save();
    return new HttpResponse(null, { status: 204 });
  }),
  // Drafts on the device (amemo/drafts.py): the mock keeps them in memory with the service's answers.
  http.get("/api/v1/drafts", () =>
    HttpResponse.json({
      drafts: [...deviceDrafts.values()]
        .sort((a, b) => a.updated.localeCompare(b.updated))
        .map(({ typing, ...d }) => ({ ...d, file: `${d.id}.json`, state: typing ? "typing" : "pending" })),
    }),
  ),
  http.post("/api/v1/drafts/deliver", () => HttpResponse.json({ delivered: [], held: {}, failed: {} })),
  http.put("/api/v1/drafts/:id", async ({ request, params }) => {
    const id = String(params.id);
    const body = (await request.json()) as Pick<DeviceCopy, "text" | "slot"> & Partial<DeviceCopy>;
    const updated = new Date().toISOString();
    const { text, slot, about = null, typing = false } = body;
    deviceDrafts.set(id, { v: 1, id, text, slot, about, updated, typing });
    return HttpResponse.json({ id, saved: "device", updated });
  }),
  http.delete("/api/v1/drafts/:id", ({ params }) => {
    deviceDrafts.delete(String(params.id));
    return new HttpResponse(null, { status: 204 });
  }),
  http.post("/api/v1/submit", async ({ request }) => {
    const body = (await request.json()) as {
      proposals: Proposal[];
      links?: LinkP[];
      client_key?: string;
      crystal?: string;
    };
    writeLog.push("submit");
    db.submits += 1;
    const same = db.answered[body.client_key ?? ""];
    if (same) return HttpResponse.json({ ...same, replayed: true });
    // устаревший target entity (до 0.3.0): предложение — атом вида семьи object
    for (const p of body.proposals)
      if (p.target === "entity") {
        p.target = "atom";
        p.payload = { ...p.payload, kind: p.payload.kind ?? p.payload.entity_class };
        delete p.payload.entity_class;
      }
    // record_id — UUID без приставки: находим запись по atm:/ent:
    for (const p of body.proposals)
      if (p.record_id && !p.record_id.includes(":")) p.record_id = `atm:${p.record_id}`;
    const issues = check(body.proposals);
    if (issues.length)
      return HttpResponse.json(
        {
          type: "about:blank",
          title: "Проверка отклонила запись",
          status: 422,
          code: "check_rejected",
          issues,
        },
        { status: 422, headers: { "content-type": "application/problem+json" } },
      );
    const start = db.events.length;
    const changeset = db.show ? newId("task") : undefined;
    if (changeset) {
      for (const p of body.proposals) if (p.record_id) rememberEdit(p.record_id, changeset);
    }
    const inbox = db.show && db.crystals.find((c) => c.purpose === "inbox" && !c.retired);
    const records = write(body.proposals, body.links ?? [], body.crystal ?? inbox?.id);
    const changeset_id = changeset ?? newId("task");
    const answer = { changeset_id, complete: true, records, queued: [], report: {} };
    if (changeset) for (const e of db.events.slice(start)) e.changeset = changeset;
    if (body.client_key) db.answered[body.client_key] = answer;
    db.save();
    return HttpResponse.json(answer);
  }),

  http.get("/api/v1/templates", ({ request }) => {
    const query = new URL(request.url).searchParams;
    const library = query.get("view") === "library";
    return HttpResponse.json(
      kindViews(library).filter((t) => query.get("target") !== "entity" || t.family === "object"),
    );
  }),
  http.put("/api/v1/packs/mine/templates/:code", async ({ params, request }) => {
    const code = String(params.code);
    const { stamp, start, ...d } = (await request.json()) as Schemas["TemplateDraft"];
    const was = kindViews(true).find((t) => t.code === code);
    if (was && !was.editable)
      return problem(409, `Код «${code}» уже занят видом пакета ${was.pack}`, undefined, "template_exists");
    if (stamp !== undefined && stamp !== was?.stamp) return kindChanged(code);
    const issues: Issue[] = [];
    const missing = (message: string, path: string) =>
      issues.push({ code: "required", severity: "violation", message, path, ref: code });
    if (!hasText(d.label)) missing("Нужно имя вида", "label.ru");
    d.form.forEach((f, i) => {
      if (!hasText(f.label)) missing("Нужно имя свойства", `form[${i}].label.ru`);
    });
    if (issues.length)
      return HttpResponse.json(
        {
          type: "about:blank",
          title: "Шаблон не прошёл проверку",
          status: 422,
          code: "template_invalid",
          issues,
        },
        { status: 422, headers: { "content-type": "application/problem+json" } },
      );
    const text = start === undefined ? was?.start : startText(start);
    const stored = {
      ...d,
      code,
      pack: "mine",
      applies_to: code,
      description: d.description ?? null,
      editable: true,
      ...(text ? { start: text } : {}),
    };
    db.templates = [...db.templates.filter((t) => t.code !== code), stored as never];
    db.save();
    return HttpResponse.json(kindViews(true).find((t) => t.code === code));
  }),
  http.put("/api/v1/templates/:code/page", async ({ params, request }) => {
    const code = String(params.code);
    const body = (await request.json()) as Schemas["TemplatePage"];
    const was = kindViews(true).find((t) => t.code === code);
    if (!was) return problem(404, "Такого вида нет", undefined, "not_found");
    if (!was.added) return problem(409, "Это свой вид", undefined, "template_exists");
    if (body.stamp !== was.stamp) return kindChanged(code);
    db.kindPages[code] = {
      ...db.kindPages[code],
      ...(body.start === undefined ? {} : { start: startText(body.start) ?? {} }),
      ...(body.added ? { added: body.added } : {}),
    };
    db.save();
    return HttpResponse.json(kindViews(true).find((t) => t.code === code));
  }),
  http.delete("/api/v1/packs/mine/templates/:code", ({ params }) => {
    const n = db.records.filter((r) => r.kind_or_class === params.code).length;
    if (n) return problem(409, `Есть записи этого вида: ${n}`, "Сначала смените им вид", "template_in_use");
    db.templates = db.templates.filter((t) => t.code !== params.code);
    db.save();
    return new HttpResponse(null, { status: 204 });
  }),
  http.get("/api/v1/vocab/kind", () =>
    HttpResponse.json([
      ...vocabKind,
      ...db.templates
        .filter((t) => t.pack !== "core" && t.target === "atom")
        .map((t) => ({
          code: t.code,
          label: t.label,
          definition: t.description,
          pack: t.pack,
          broader: null,
        })),
    ]),
  ),
  http.get("/api/v1/vocab/property", () => HttpResponse.json(vocabProperty)),
  http.get("/api/v1/objects", ({ request }) => {
    const params = new URL(request.url).searchParams;
    const q = (params.get("q") ?? "").toLowerCase();
    // род файла — по расширению имени, как у службы (lookup.FILE_TYPES)
    const EXT: Record<string, string[]> = {
      pdf: ["pdf"],
      sheet: ["xlsx", "xlsm", "xls", "ods", "csv"],
      doc: ["docx", "doc", "odt", "rtf", "md", "txt"],
      slides: ["pptx", "ppt", "odp"],
      image: ["png", "jpg", "jpeg", "gif", "webp", "tif", "tiff", "bmp"],
    };
    const type = params.get("type");
    const items = Object.values(db.objects).filter(
      (o) =>
        (!q ||
          o.original_name.toLowerCase().includes(q) ||
          o.logical_paths.some((p) => p.toLowerCase().includes(q))) &&
        (!type || (EXT[type] ?? []).includes(o.original_name.toLowerCase().split(".").pop() ?? "")),
    );
    return HttpResponse.json({ items, next_cursor: null });
  }),
  http.post("/api/v1/objects", async ({ request }) => {
    const form = await request.formData();
    const file = form.get("file") as File | null;
    if (!file) return problem(422, "Нужен файл");
    const same = Object.values(db.objects).find((o) => o.original_name === file.name);
    if (same) return HttpResponse.json(same, { status: 200 });
    const id = newId("obj");
    const path = String(form.get("path") ?? `~/Документы/Загрузки/${file.name}`);
    const o = {
      id,
      kind: "file",
      original_name: file.name,
      media_type: file.type || null,
      url: null,
      logical_paths: [path],
      status: "skipped",
      pages: null,
      sheets: null,
      versions: [
        {
          n: 1,
          digest: `sha256:${id.slice(-6)}`,
          size: file.size,
          recorded_at: new Date().toISOString(),
          cited_by: 0,
        },
      ],
      cited_by: [],
    };
    db.objects[id] = o as never;
    db.save();
    return HttpResponse.json(o, { status: 201 });
  }),

  http.get("/api/v1/tasks", ({ request }) => {
    const u = new URL(request.url);
    const state = u.searchParams.get("state");
    const object = u.searchParams.get("object");
    return HttpResponse.json(
      db.tasks.filter((t) => (!state || t.state === state) && (!object || t.object === object)),
    );
  }),
  http.post("/api/v1/tasks", async ({ request }) => {
    const b = (await request.json()) as { object: string; version: number; note?: string };
    const t = {
      id: newId("task"),
      kind: "parse" as const,
      object: b.object,
      version: b.version,
      note: b.note ?? null,
      state: "open" as const,
      created_by: session.agent,
      claimed_by: null,
      claimed_until: null,
    };
    db.tasks.push(t);
    db.save();
    return HttpResponse.json({ task_id: t.id }, { status: 202 });
  }),

  http.post("/api/v1/folders", async ({ request }) => {
    const { path } = (await request.json()) as { path: string };
    const clean = path
      .trim()
      .replace(/\/+/g, "/")
      .replace(/^\/|\/$/g, "");
    if (!clean || clean.split("/").some((s) => !s.trim() || s.length > 80))
      return problem(422, "Имя папки — от 1 до 80 знаков, без пустых частей пути");
    if (db.folders.includes(clean)) return problem(409, "Такая папка уже есть", undefined, "folder_exists");
    db.folders.push(clean);
    db.save();
    return HttpResponse.json(
      { path: clean, name: clean.split("/").pop(), count: 0, children: [] },
      { status: 201 },
    );
  }),
  http.patch("/api/v1/folders/*", async ({ request, params }) => {
    const from = decodeURIComponent(String(params[0]));
    const { path: to } = (await request.json()) as { path: string };
    if (!db.folders.includes(from)) return problem(404, "Папки нет", undefined, "folder_not_found");
    if (db.folders.includes(to)) return problem(409, "Такая папка уже есть", undefined, "folder_exists");
    const move = (p: string) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
    const folders = db.folders.filter((p) => move(p) !== p).length;
    db.folders = db.folders.map(move);
    let records = 0;
    for (const r of db.records)
      if (r.folder && move(r.folder) !== r.folder) {
        r.folder = move(r.folder);
        records += 1;
      }
    db.save();
    return HttpResponse.json({ from, to, folders, records });
  }),
  http.delete("/api/v1/folders/*", ({ params }) => {
    const p = decodeURIComponent(String(params[0]));
    const busy =
      db.records.some((r) => r.folder === p || r.folder?.startsWith(`${p}/`)) ||
      db.folders.some((f) => f.startsWith(`${p}/`));
    if (busy) return problem(409, "В папке есть записи или вложенные папки");
    db.folders = db.folders.filter((f) => f !== p);
    db.save();
    return new HttpResponse(null, { status: 204 });
  }),
  // перенос списком: все или ни одной; ответ — прежние папки для отмены
  http.post("/api/v1/records/move", async ({ request }) => {
    const { refs, folder } = (await request.json()) as { refs: string[]; folder: string | null };
    const found = [...new Set(refs)].map((ref) => db.records.find((x) => x.ref === ref));
    const missing = refs.find((_, i) => !found[i]);
    if (found.some((r) => !r)) return problem(404, `Записи ${missing ?? ""} нет`, undefined, "not_found");
    writeLog.push("move");
    const moved = (found as (typeof db.records)[number][]).map((r) => {
      const from = r.folder ?? null;
      r.folder = folder;
      const v = db.views[r.ref];
      if (v) v.folder = folder;
      return { ref: r.ref, from, to: folder, moved: from !== folder };
    });
    if (folder && !db.folders.includes(folder)) db.folders.push(folder);
    db.save();
    return HttpResponse.json({ moved, count: moved.filter((m) => m.moved).length });
  }),
  http.patch("/api/v1/records/:ref/folder", async ({ params, request }) => {
    const { folder } = (await request.json()) as { folder: string | null };
    const r = db.records.find((x) => x.ref === params.ref);
    if (!r) return problem(404, `Записи ${params.ref} нет`, undefined, "not_found");
    writeLog.push("folder");
    r.folder = folder;
    const v = db.views[String(params.ref)];
    if (v) v.folder = folder;
    db.events.push({
      type: "folder",
      id: newId("task"),
      at: new Date().toISOString(),
      ref: r.ref,
      label: r.label,
      agent: session.agent,
    } as never);
    db.save();
    return HttpResponse.json(r);
  }),
  http.post("/api/v1/records/:ref/spoken", async ({ params, request }) => {
    if (!db.views[String(params.ref)]) return problem(404, "Записи нет", undefined, "not_found");
    const { order, text, selection } = (await request.json()) as Spoken;
    const digits = order.replace(/двенадцать|twelve/gi, "12").replace(/четырнадцать|fourteen/gi, "14");
    const [before, after] = digits.match(/\d+(?:[.,]\d+)?/g) ?? [];
    const at = before ? text.indexOf(before) : -1;
    const from = selection?.[0] ?? 0;
    const to = selection?.[1] ?? text.length;
    if (
      !/замени|измени|поменяй|исправь|вместо|replace|change|instead/i.test(order) ||
      !before ||
      !after ||
      before === after ||
      at < from ||
      at + before.length > to ||
      text.indexOf(before, at + 1) !== -1
    ) {
      return HttpResponse.json({ edits: [], numbers: [], negations: [] });
    }
    const numbers = [`${before} → ${after}`];
    return HttpResponse.json({ edits: [{ before, after }], numbers, negations: [] });
  }),
  http.post("/api/v1/records/:ref/tidy", async ({ params, request }) => {
    const { n } = (await request.json()) as { n: number };
    const ref = String(params.ref);
    const v = db.views[ref];
    if (!v) return problem(404, `Записи ${ref} нет`, undefined, "not_found");
    writeLog.push(`tidy ${n}`);
    const payload = tidied(v.payload as Record<string, unknown>);
    if (!payload) return HttpResponse.json({ ref, revision: v.revision, changed: false });
    if (n !== v.revision) return problem(409, "Версия записи уже другая");
    db.revisions[ref] = { ...db.revisions[ref], [v.revision]: v.payload };
    v.payload = payload as never;
    v.revision += 1;
    db.save();
    return HttpResponse.json({ ref, revision: v.revision, changed: true });
  }),
  http.post("/api/v1/review/enqueue", async () =>
    HttpResponse.json({ item_id: "7a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d" }),
  ),
];
