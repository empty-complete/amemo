import { delay, HttpResponse, http } from "msw";
import { byCrystal } from "./crystals";
import { card, db, graphEdges, inLibrary } from "./db";
import graphA3 from "./fixtures/graph-a3.json";
import baseFx from "./fixtures/graph-base.json";
import big from "./fixtures/graph-big.json";
import graphE3 from "./fixtures/graph-e3.json";
import { isObjectKind } from "./objects";

const around: Record<string, typeof graphE3> = { [graphE3.ref]: graphE3, [graphA3.ref]: graphA3 };

/** Окрестность глубины depth из образца глубины 2. */
function cut(g: typeof graphE3, depth: number) {
  const nodes = g.nodes.filter((n) => (n.depth ?? 0) <= depth);
  const keep = new Set(nodes.map((n) => n.ref));
  return {
    ...g,
    nodes,
    edges: g.edges.filter((e) => keep.has(e.src) && keep.has(e.dst)),
    total: nodes.length,
  };
}

/** Обзор базы вместе с тем, что записано в этой сессии. */
const baseNow = (query?: URLSearchParams) => ({
  ...baseFx,
  nodes: [...baseFx.nodes, ...db.graph.nodes]
    .map((node) => {
      if (!db.show) return node;
      const row = db.records.find((r) => r.ref === node.ref);
      return row ? { ...node, label: row.label, kind_or_class: row.kind_or_class, status: row.status } : node;
    })
    .filter(
      (node) =>
        !db.show ||
        !query ||
        (inLibrary(node, query) && (query.getAll("kind").includes("document") || !card(node))),
    ),
  edges: graphEdges(),
  total: baseFx.total + db.graph.nodes.length,
});

export function limitOverview(graph: typeof baseFx, limit?: number, candidates = graph.nodes) {
  const nodes = candidates.slice(0, limit);
  const keep = new Set(nodes.map((n) => n.ref));
  const edges = graph.edges.filter((e) => keep.has(e.src) && keep.has(e.dst));
  return { ...graph, nodes, edges, truncated: nodes.length < candidates.length, total: candidates.length };
}

/** Nodes with their crystal; with ?crystal= only that crystal's nodes and the edges between them. */
function placeGraph<G extends { nodes: { ref: string }[]; edges: { src: string; dst: string }[] }>(
  g: G,
  crystal: string | null,
): G {
  const nodes = byCrystal(g.nodes, crystal);
  if (!crystal) return { ...g, nodes };
  const keep = new Set(nodes.map((n) => n.ref));
  return { ...g, nodes, edges: g.edges.filter((e) => keep.has(e.src) && keep.has(e.dst)) };
}

/** Карта (часть C): обзор базы, окрестности объекта и записи, большая и пустая база. */
export const handlersC = [
  http.get("/api/v1/graph", async ({ request }) => {
    await delay(120);
    const url = new URL(request.url);
    const ref = url.searchParams.get("ref");
    const project = url.searchParams.get("project");
    const depth = Number(url.searchParams.get("depth") ?? 1);
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === "all" ? undefined : Number(rawLimit || 300);
    if (
      (ref && rawLimit === "all") ||
      (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 1000))
    ) {
      return HttpResponse.json(
        {
          type: "about:blank",
          title: "Bad request",
          status: 400,
          code: "bad_request",
          detail: "Invalid graph limit",
        },
        { status: 400, headers: { "Content-Type": "application/problem+json" } },
      );
    }
    if (!ref) {
      if (project === "empty")
        return HttpResponse.json({ ref: null, nodes: [], edges: [], truncated: false, total: 0 });
      // фильтры обзора, как у службы: теги — все сразу (и объекты, связанные с отобранными), вид, папка
      const tags = url.searchParams.getAll("tag").filter(Boolean);
      const kinds = url.searchParams.getAll("kind").filter(Boolean);
      const folder = url.searchParams.get("folder");
      const graph = project === "big" ? big : baseNow(url.searchParams);
      const g = placeGraph(graph, url.searchParams.get("crystal"));
      if (!tags.length && !kinds.length && !folder) return HttpResponse.json(limitOverview(g, limit));
      const rec = new Map(db.records.map((r) => [r.ref, r]));
      const inFolder = (f: string | null | undefined) =>
        !folder || (folder === "-" ? !f : f === folder || !!f?.startsWith(`${folder}/`));
      const atoms = g.nodes.filter((n) => {
        const r = rec.get(n.ref);
        return (
          !isObjectKind(n.kind_or_class) &&
          (!kinds.length || kinds.includes(n.kind_or_class)) &&
          inFolder(r?.folder) &&
          (!tags.length || tags.every((t) => r?.tags?.includes(t)))
        );
      });
      const picked = new Set(atoms.map((n) => n.ref));
      const near = new Set(
        g.edges.flatMap((e) => (picked.has(e.src) ? [e.dst] : picked.has(e.dst) ? [e.src] : [])),
      );
      const ents = g.nodes.filter(
        (n) =>
          isObjectKind(n.kind_or_class) &&
          (!kinds.length || kinds.includes(n.kind_or_class)) &&
          inFolder(rec.get(n.ref)?.folder) &&
          (!tags.length || near.has(n.ref)),
      );
      return HttpResponse.json(limitOverview(g, limit, [...atoms, ...ents]));
    }
    const g0 = !db.show && around[ref];
    if (g0) {
      // записанное в этой сессии рядом с окрестностью — тоже на карте
      const inside = new Set(g0.nodes.map((n) => n.ref));
      const edges = db.graph.edges.filter((e) => inside.has(e.dst) || inside.has(e.src));
      const extra = db.graph.nodes
        .filter((n) => edges.some((e) => e.src === n.ref || e.dst === n.ref))
        .map((n) => ({ ...n, depth: 1 }));
      const g = { ...g0, nodes: [...g0.nodes, ...extra], edges: [...g0.edges, ...edges] };
      return HttpResponse.json(cut(g as typeof g0, depth));
    }
    // остальные: центр и его прямые соседи из обзора базы
    const base = baseNow();
    const es = base.edges.filter((e) => e.src === ref || e.dst === ref);
    const keep = new Set([ref, ...es.flatMap((e) => [e.src, e.dst])]);
    const nodes = base.nodes
      .filter((n) => keep.has(n.ref))
      .map((n) => ({ ...n, depth: n.ref === ref ? 0 : 1 }));
    return HttpResponse.json({ ref, nodes, edges: es, truncated: false, total: nodes.length });
  }),
];
