import { HttpResponse, http } from "msw";
import type { components } from "../api/schema";

type S = components["schemas"];

// Splits and named groups (contract: RecordDerived, SplitOp, Molecule). State lives in memory per page load / test
// file; resetDerived() clears it. The text is synthetic: two independent thoughts and one shared qualifier.
export const DERIVED_TEXT = "Проверить крепление. После испытания сравнить два покрытия.";
const NOW = "2026-12-04T10:00:00+00:00";
const OP = "0193b7c2-5e1a-7d40-9f2e-0000000d0001";
const MOL = "0193b7c2-5e1a-7d40-9f2e-0000000d0101";
const CS = "0193b7c2-5e1a-7d40-9f2e-0000000d0201";
const child = (i: number) => `atm:0193b7c2-5e1a-7d40-9f2e-0000000d00${10 + i}`;

let ops: Record<string, S["SplitOp"]> = {};
let groups: Record<string, S["Molecule"]> = {};
const labels: Record<string, S["DerivedRecord"]> = {};
export function resetDerived() {
  ops = {};
  groups = {};
}

const problem = (status: number, code: string, detail: string) =>
  HttpResponse.json(
    { type: "about:blank", title: code, status, code, detail },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );
const cps = (s: string) => Array.from(s);
const rec = (ref: string, label?: string): S["DerivedRecord"] =>
  labels[ref] ?? { ref, label: label ?? ref, status: "draft", revision: 1 };

function view(ref: string): S["RecordDerived"] {
  const asParent = Object.values(ops).filter((o) => o.parent === ref);
  const asChild = Object.values(ops).find((o) => o.children.some((c) => c.ref === ref));
  const part = asChild?.children.find((c) => c.ref === ref);
  const mols = Object.values(groups).filter(
    (m) => m.state === "active" && m.members.some((x) => x.ref === ref),
  );
  const named = [ref, ...asParent.flatMap((o) => o.children.map((c) => c.ref))];
  if (asChild) named.push(asChild.parent);
  return {
    ref,
    revision: 1,
    text: DERIVED_TEXT,
    can_edit: true,
    as_parent: asParent,
    as_child:
      asChild && part
        ? {
            op_id: asChild.op_id,
            parent: asChild.parent,
            revision: asChild.revision,
            quote: part.quote ?? "",
            start: part.start ?? 0,
            end: part.end ?? 1,
            state: asChild.state,
            stale: false,
          }
        : null,
    molecules: mols.map((m) => ({ id: m.id, name: m.name, version: m.version, members: m.members })),
    labels: Object.fromEntries(named.map((r) => [r, rec(r)])),
  };
}

function bump(
  m: S["Molecule"],
  action: S["Molecule"]["history"][number]["action"],
  detail: Record<string, unknown>,
) {
  m.version += 1;
  m.history.push({ version: m.version, action, detail, agent: "person:anna", changeset_id: CS, at: NOW });
  return HttpResponse.json({ ...m, changeset_id: CS, replayed: false });
}

function locked(id: string, version: unknown) {
  const m = groups[id];
  if (!m) return { error: problem(404, "no_molecule", "no such group") };
  if (version !== m.version) return { error: problem(409, "version_conflict", "the group changed") };
  return { m };
}

export const handlersDerived = [
  http.get("/api/v1/records/:ref/derived", ({ params }) => {
    const ref = decodeURIComponent(String(params.ref));
    if (!ref.startsWith("atm:")) return problem(400, "not_atom", "not an atom");
    return HttpResponse.json(view(ref));
  }),
  http.post("/api/v1/records/:ref/split/preview", async ({ params, request }) => {
    const ref = decodeURIComponent(String(params.ref));
    const body = (await request.json()) as { parts: S["SplitPartInput"][] };
    const text = cps(DERIVED_TEXT);
    return HttpResponse.json({
      parent: ref,
      revision: 1,
      parts: body.parts.map((p) => {
        const quote = text.slice(p.start, p.end).join("");
        return { quote, start: p.start, end: p.end, text: p.text ?? quote, kind: "fact" };
      }),
      warnings: Object.values(ops).some((o) => o.parent === ref && o.state === "applied")
        ? [{ code: "already_split" as const, op_id: OP }]
        : [],
    } satisfies S["SplitPreview"]);
  }),
  http.post("/api/v1/records/:ref/split", async ({ params, request }) => {
    const ref = decodeURIComponent(String(params.ref));
    const body = (await request.json()) as { parts: S["SplitPartInput"][]; client_key?: string };
    const seen = Object.values(ops).find((o) => o.parent === ref && o.state === "applied");
    if (seen) return problem(409, "already_split", "already split");
    const text = cps(DERIVED_TEXT);
    const op: S["SplitOp"] = {
      op_id: OP,
      parent: ref,
      revision: 1,
      state: "applied",
      agent: "person:anna",
      changeset_id: CS,
      undo_changeset_id: null,
      created_at: NOW,
      undone_at: null,
      stale: false,
      replayed: false,
      children: body.parts.map((p, i) => {
        const quote = text.slice(p.start, p.end).join("");
        labels[child(i)] = { ref: child(i), label: p.text ?? quote, status: "draft", revision: 1 };
        return {
          ref: child(i),
          position: i,
          quote,
          start: p.start,
          end: p.end,
          revision: 1,
          status: "draft",
          current_revision: 1,
        };
      }),
    };
    ops[OP] = op;
    return HttpResponse.json(
      { ...op, labels: Object.fromEntries(op.children.map((c) => [c.ref, rec(c.ref)])) },
      { status: 201 },
    );
  }),
  http.post("/api/v1/splits/:id/undo", ({ params }) => {
    const op = ops[String(params.id)];
    if (!op) return problem(404, "no_split", "no such split");
    op.state = "undone";
    op.undo_changeset_id = CS;
    op.undone_at = NOW;
    for (const c of op.children) c.status = "deprecated";
    return HttpResponse.json({
      op_id: op.op_id,
      state: "undone",
      changeset_id: CS,
      children: op.children.map((c) => c.ref),
      modified: [],
      external_links: [],
      molecules: [],
      replayed: false,
    } satisfies S["SplitUndo"]);
  }),
  http.post("/api/v1/molecules", async ({ request }) => {
    const body = (await request.json()) as { name: string; rationale?: string; members: string[] };
    const m: S["Molecule"] = {
      id: MOL,
      name: body.name,
      rationale: body.rationale ?? body.name,
      state: "active",
      version: 1,
      agent: "person:anna",
      created_at: NOW,
      members: body.members.map((r) => rec(r)),
      links: body.members
        .slice(1)
        .map((r, i) => ({ link_id: `ln-m${i}`, rel: "see_also", src: body.members[0] as string, dst: r })),
      provenance: [],
      history: [
        {
          version: 1,
          action: "create",
          detail: { name: body.name },
          agent: "person:anna",
          changeset_id: CS,
          at: NOW,
        },
      ],
      can_edit: true,
    };
    groups[MOL] = m;
    return HttpResponse.json({ ...m, changeset_id: CS, replayed: false }, { status: 201 });
  }),
  http.get("/api/v1/molecules/:id", ({ params }) => {
    const m = groups[String(params.id)];
    return m ? HttpResponse.json(m) : problem(404, "no_molecule", "no such group");
  }),
  http.post("/api/v1/molecules/:id/members/:action", async ({ params, request }) => {
    const body = (await request.json()) as { ref: string; version: number; reason?: string };
    const { m, error } = locked(String(params.id), body.version);
    if (error) return error;
    if (params.action === "add") m.members.push(rec(body.ref));
    else m.members = m.members.filter((x) => x.ref !== body.ref);
    return bump(m, params.action === "add" ? "add" : "remove", { atom: body.ref, reason: body.reason });
  }),
  http.post("/api/v1/molecules/:id/:action", async ({ params, request }) => {
    const body = (await request.json()) as { version: number; reason?: string };
    const { m, error } = locked(String(params.id), body.version);
    if (error) return error;
    m.state = params.action === "dissolve" ? "dissolved" : "active";
    return bump(m, params.action === "dissolve" ? "dissolve" : "restore", { reason: body.reason });
  }),
];
