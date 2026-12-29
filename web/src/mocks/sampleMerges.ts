// The pair in News, both record pages and the map change together.
import { HttpResponse, http } from "msw";
import type { MergeText } from "../api/queries/duplicates";
import type { components } from "../api/schema";
import { crystalIdOf } from "./crystals";
import { db, edgeId, live, newId, rememberEdit, restoreEdit, sampleWriter } from "./db";
import { problem } from "./documents";
import { needsMock } from "./needs";

type S = components["schemas"];

function pair(a: string, b: string, done: boolean) {
  const row = needsMock.rows.find(
    (r) => r.kind === "edit" && r.refs.some((v) => v.ref === a) && r.refs.some((v) => v.ref === b),
  );
  if (!row || !db.show) return;
  if (done) needsMock.gone.add(row.key);
  else needsMock.gone.delete(row.key);
  db.show.gone = [...needsMock.gone];
}

export function joinedText(a: string, b: string) {
  const left = db.views[a]?.payload as MergeText | undefined;
  const right = db.views[b]?.payload as MergeText | undefined;
  const parts = [left?.body?.ru, right?.body?.ru].filter(Boolean);
  return { ...left, body: { ...left?.body, ru: [...new Set(parts)].join("\n\n") } };
}

export function undoMerged(changeset: string) {
  const merge = db.show?.merges?.[changeset];
  if (!merge || !db.show?.merges) return;
  const { survivor, retired, added, previous } = merge;
  for (const ref of [survivor, retired]) {
    const before = db.show.edits[changeset]?.[ref];
    if (!before || db.views[ref]?.revision !== before.view.revision + 1) return;
  }
  restoreEdit(survivor, changeset);
  restoreEdit(retired, changeset);
  db.graph.edges = db.graph.edges.filter((edge) => !added.includes(edgeId(edge)));
  db.graph.edges.push(...previous);
  delete db.show.merges[changeset];
  pair(survivor, retired, false);
  db.save();
  return { changeset_id: newId("task"), survivor, retired, links: previous.length };
}

function undo(ref: string, id?: string) {
  if (!db.show) return;
  const entry = Object.entries(db.show.merges ?? {}).find(([, m]) =>
    id ? db.views[m.retired]?.merge?.into?.id === id : m.retired === ref,
  );
  const result = entry && undoMerged(entry[0]);
  return result ? HttpResponse.json(result) : problem(409, "merge_not_undoable", { why: "edited_later" });
}

export const handlersMerges = [
  http.post("/api/v1/merges", async ({ request }) => {
    if (!db.show) return;
    const { survivor, retired, text } = (await request.json()) as {
      survivor: string;
      retired: string;
      text?: MergeText;
    };
    const one = db.views[survivor];
    const other = db.views[retired];
    const row = db.records.find((r) => r.ref === survivor);
    const old = db.records.find((r) => r.ref === retired);
    if (!one || !other || !row || !old) return problem(409, "merge_missing");
    if (one === other) return problem(409, "merge_self");
    if (!live(row) || !live(old)) return problem(409, "merge_retired");
    if (row.kind_or_class !== old.kind_or_class) return problem(409, "merge_kind");
    if (crystalIdOf(survivor) !== crystalIdOf(retired)) return problem(409, "merge_crystal");
    const id = newId("task");
    const changeset = newId("task");
    rememberEdit(survivor, changeset);
    rememberEdit(retired, changeset);
    const payload = { ...joinedText(survivor, retired), ...text };
    const at = new Date().toISOString();
    const written = sampleWriter();
    const details = { id, at, agent: written.agent, auto: false, undoable: true };
    const merged = [...(one.merge?.merged ?? []), { ...details, ref: retired, label: old.label }];
    const revision = one.revision + 1;
    Object.assign(one, written, { payload, revision, recorded_at: at, merge: { into: null, merged } });
    const label = payload.label?.ru ?? row.label;
    Object.assign(row, written, { label, recorded_at: at });
    other.merge = { into: { ...details, ref: survivor, label }, merged: other.merge?.merged ?? [] };
    other.revision++;
    other.status = old.status = "superseded";
    old.merged = true;
    const event = { type: "revision", id: newId("task"), ref: survivor, at, label, revision, changeset };
    db.events.push({ ...event, ...written } as (typeof db.events)[number]);

    const previous = db.graph.edges.filter((e) => e.src === retired || e.dst === retired);
    db.graph.edges = db.graph.edges.filter((e) => !previous.includes(e));
    const moved: S["MergeResult"]["moved"] = [];
    const added: string[] = [];
    for (const edge of previous) {
      const src = edge.src === retired ? survivor : edge.src;
      const dst = edge.dst === retired ? survivor : edge.dst;
      const next = { ...edge, src, dst };
      const to = src === dst ? null : edgeId(next);
      const duplicate = db.graph.edges.some((e) => edgeId(e) === to);
      moved.push({ from: edgeId(edge), to, how: !to ? "dropped" : duplicate ? "collapsed" : "moved" });
      if (to && !duplicate) {
        added.push(to);
        db.graph.edges.push(next);
      }
    }
    db.show.merges ??= {};
    db.show.merges[changeset] = { survivor, retired, previous, added };
    pair(survivor, retired, true);
    db.save();
    const result = { id, changeset_id: changeset, survivor, retired, revision, moved, auto: false };
    return HttpResponse.json(result satisfies S["MergeResult"], { status: 201 });
  }),
  http.post("/api/v1/merges/:id/undo", ({ params }) => undo("", String(params.id))),
  http.post("/api/v1/records/:ref/merge/undo", ({ params }) => undo(String(params.ref))),
  http.post("/api/v1/duplicates/distinct", async ({ request }) => {
    if (!db.show) return;
    const { a, b, reason = "" } = (await request.json()) as { a: string; b: string; reason?: string };
    if (!db.views[a] || !db.views[b] || a === b) return problem(409, "changed_since");
    const id = newId("task");
    const both = [
      [a, b],
      [b, a],
    ] as const;
    for (const [ref, target] of both) {
      const view = db.views[ref];
      if (!view) continue;
      const other = { ref: target, label: db.views[target]?.payload.label.ru ?? null };
      const mark = { id, other, reason, agent: db.person.agent, by_person: true };
      view.distinct = [...(view.distinct ?? []), mark];
    }
    pair(a, b, true);
    db.save();
    return HttpResponse.json({ id, a, b, reason }, { status: 201 });
  }),
  http.post("/api/v1/duplicates/distinct/:id/withdraw", ({ params }) => {
    if (!db.show) return;
    const id = String(params.id);
    const refs = Object.keys(db.views).filter((ref) => db.views[ref]?.distinct?.some((d) => d.id === id));
    const [a, b] = refs;
    if (!a || !b) return problem(409, "changed_since");
    for (const ref of refs) {
      const view = db.views[ref];
      if (view) view.distinct = view.distinct?.filter((d) => d.id !== id);
    }
    pair(a, b, false);
    db.save();
    return HttpResponse.json({ id, a, b });
  }),
];
