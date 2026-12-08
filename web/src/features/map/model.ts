// Модель карты: чистые функции без DOM — атомы, соседи, приглушение, подписи без наложений, переход стрелками.
import type { components } from "../../api/schema";

type Graph = components["schemas"]["GraphResult"];
export type Family = "source" | "work" | "object";

export interface MapNode {
  id: string;
  label: string;
  kind: string;
  family: Family;
  status: string;
  pending: boolean;
  object: boolean;
  degree: number;
  depth: number;
  r: number;
  /** Original author relative to the owner of the base; unknown when the origin is not recorded. */
  author?: "owner" | "agent" | "person" | "unknown";
}
export interface Link {
  source: string;
  target: string;
  rel: string;
}
export interface MapModel {
  center: string | null;
  nodes: MapNode[];
  links: Link[];
  byId: Map<string, MapNode>;
  neighbours: Map<string, Set<string>>;
  total: number;
  truncated: boolean;
}

// Core rel codes permitting explicit atom-to-atom links, excluding containment.
const atomFanRelations = new Set([
  "answers",
  "contradicts",
  "depends_on",
  "example_of",
  "refines",
  "same_as",
  "see_also",
  "supersedes",
]);

export const ATOM_POINT_RADIUS = 2.6;

function atomRadius(neighbours: number) {
  // Isolates and leaves keep their point. Sublinear growth keeps large fans legible at Fit.
  const growth = 1.2 * (Math.sqrt(Math.max(1, neighbours)) - 1);
  return Math.min(4 * ATOM_POINT_RADIUS, ATOM_POINT_RADIUS + growth);
}

export function buildMap(g: Graph): MapModel {
  const records = new Map<string, Graph["nodes"][number]>();
  const neighbours = new Map<string, Set<string>>();
  const atomNeighbours = new Map<string, Set<string>>();
  for (const n of g.nodes) {
    if (records.has(n.ref)) continue;
    records.set(n.ref, n);
    neighbours.set(n.ref, new Set());
    if (n.family !== "object") atomNeighbours.set(n.ref, new Set());
  }
  const links: Link[] = [];
  const seen = new Set<string>();
  for (const { src, dst, rel } of g.edges) {
    if (src === dst || !records.has(src) || !records.has(dst)) continue;
    const triple = JSON.stringify([src, dst, rel]);
    if (seen.has(triple)) continue;
    seen.add(triple);
    links.push({ source: src, target: dst, rel });
    neighbours.get(src)?.add(dst);
    neighbours.get(dst)?.add(src);
    const a = atomNeighbours.get(src);
    const b = atomNeighbours.get(dst);
    if (a && b && atomFanRelations.has(rel)) {
      a.add(dst);
      b.add(src);
    }
  }
  const nodes: MapNode[] = Array.from(records.values(), (n) => {
    const object = n.family === "object";
    const degree = n.degree ?? neighbours.get(n.ref)?.size ?? 0;
    return {
      id: n.ref,
      label: n.label,
      kind: n.kind_or_class,
      family: n.family,
      status: n.status,
      pending: n.pending ?? n.status === "needs_review",
      object,
      degree,
      depth: n.depth ?? 0,
      author: n.author ?? "unknown",
      r: object
        ? Math.min(14, 5 + 1.6 * Math.sqrt(degree))
        : atomRadius(atomNeighbours.get(n.ref)?.size ?? 0),
    };
  });
  return {
    center: g.ref ?? null,
    nodes,
    links,
    byId: new Map(nodes.map((n) => [n.id, n])),
    neighbours,
    total: g.total ?? nodes.length,
    truncated: g.truncated,
  };
}

export interface Filter {
  families: Set<Family>;
  pendingOnly: boolean;
}

/** Какие атомы приглушить: фильтр не убирает, а гасит (разд. 5.2). Пустой набор семей — все. */
export function dimmed(model: MapModel, f: Filter): Set<string> {
  const out = new Set<string>();
  for (const s of model.nodes) {
    const famOk = f.families.size === 0 || f.families.has(s.family);
    if (!famOk || (f.pendingOnly && !s.pending)) out.add(s.id);
  }
  return out;
}

/** At overview scale only the focus is labelled. Close zoom also reveals ordinary notes. */
export const ATOM_LABEL_ZOOM = 2.5;

export function visibleLabels(model: MapModel, selected: string | null, zoom = 1, fitZoom = 0): Set<string> {
  const out = new Set<string>();
  if (model.center) out.add(model.center);
  const focus = selected ?? model.center;
  if (focus) out.add(focus);
  // Wide screens and compact layouts can fit hundreds of records at reading zoom.
  const fullOverview = model.nodes.length >= 100 && zoom <= fitZoom * 1.05;
  if (zoom < 0.6 || fullOverview) return out;
  for (const s of model.nodes) if (s.object || zoom >= ATOM_LABEL_ZOOM) out.add(s.id);
  if (focus) for (const n of model.neighbours.get(focus) ?? []) out.add(n);
  return out;
}

export interface LabelItem {
  id: string;
  x: number;
  y: number;
  r: number;
  w: number;
  h: number;
}
export interface Placed {
  x: number;
  y: number;
  w: number;
  h: number;
  side: "right" | "left" | "below" | "above";
}

const hits = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Жадная раскладка подписей в порядке важности (порядок входа): справа → слева → под → над → по диагоналям.
 * Подпись не пересекает поставленные подписи и чужие атомы; места нет — null (подсказка при наведении остаётся).
 */
export function placeLabels(
  items: LabelItem[],
  gap = 3,
  obstacles: LabelItem[] = items,
  bounds?: { x: number; y: number; w: number; h: number },
  separation = 0,
  focus?: string | null,
): Map<string, Placed | null> {
  const inside = (b: Placed) =>
    !bounds ||
    (b.x >= bounds.x &&
      b.y >= bounds.y &&
      b.x + b.w <= bounds.x + bounds.w &&
      b.y + b.h <= bounds.y + bounds.h);
  const out = new Map<string, Placed | null>();
  const boxes: Placed[] = [];
  const discs = obstacles.map((s) => ({
    id: s.id,
    x: s.x - s.r - 1,
    y: s.y - s.r - 1,
    w: 2 * s.r + 2,
    h: 2 * s.r + 2,
  }));
  for (const it of items) {
    const d = (it.r + gap) * 0.7;
    const tries: Placed[] = [
      { side: "right", x: it.x + it.r + gap, y: it.y - it.h / 2, w: it.w, h: it.h },
      { side: "left", x: it.x - it.r - gap - it.w, y: it.y - it.h / 2, w: it.w, h: it.h },
      { side: "below", x: it.x - it.w / 2, y: it.y + it.r + gap, w: it.w, h: it.h },
      { side: "above", x: it.x - it.w / 2, y: it.y - it.r - gap - it.h, w: it.w, h: it.h },
      { side: "right", x: it.x + d, y: it.y + d, w: it.w, h: it.h },
      { side: "right", x: it.x + d, y: it.y - d - it.h, w: it.w, h: it.h },
      { side: "left", x: it.x - d - it.w, y: it.y + d, w: it.w, h: it.h },
      { side: "left", x: it.x - d - it.w, y: it.y - d - it.h, w: it.w, h: it.h },
    ];
    let ok = tries.find(
      (b) => inside(b) && !boxes.some((p) => hits(b, p)) && !discs.some((d) => d.id !== it.id && hits(b, d)),
    );
    if (!ok && it.id === focus) {
      // The focused title is the first label placed. If all sides touch other
      // nodes, keep it near its own marker on the least obstructed side.
      let fewest = Infinity;
      for (const candidate of tries.filter(inside)) {
        const blocked = discs.filter((d) => d.id !== it.id && hits(candidate, d)).length;
        if (blocked < fewest) {
          fewest = blocked;
          ok = candidate;
        }
      }
    }
    out.set(it.id, ok ?? null);
    if (ok) {
      boxes.push({
        ...ok,
        x: ok.x - separation,
        y: ok.y - separation,
        w: ok.w + 2 * separation,
        h: ok.h + 2 * separation,
      });
    }
  }
  return out;
}

const DIR: Record<string, [number, number]> = {
  ArrowRight: [1, 0],
  ArrowLeft: [-1, 0],
  ArrowDown: [0, 1],
  ArrowUp: [0, -1],
};

/** Сосед в направлении стрелки: ближний и с меньшим отклонением, не дальше ~70° от направления. */
export function arrowNeighbour(
  id: string,
  neighbours: Set<string>,
  pos: Map<string, { x: number; y: number }>,
  key: string,
): string | null {
  const d = DIR[key];
  const p = pos.get(id);
  if (!d || !p) return null;
  let best: string | null = null;
  let score = Number.POSITIVE_INFINITY;
  for (const n of neighbours) {
    const q = pos.get(n);
    if (!q) continue;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const dist = Math.hypot(dx, dy) || 1e-6;
    const cos = (dx * d[0] + dy * d[1]) / dist;
    if (cos < 0.35) continue; // в пределах ~70° от направления
    const s = dist * (1 + 2 * Math.acos(Math.min(1, cos)));
    if (s < score) {
      score = s;
      best = n;
    }
  }
  return best;
}

/** The current selection and its immediate context take the first free label positions. */
export function labelOrder(model: MapModel, selected: string | null, visible: Set<string>): MapNode[] {
  const neighbours = model.neighbours.get(selected ?? model.center ?? "");
  const rank = (s: MapNode) => {
    if (s.id === selected) return 0;
    if (s.id === model.center) return 1;
    if (neighbours?.has(s.id)) return 2;
    return s.object ? 3 + 1 / (1 + s.degree) : 5;
  };
  return Array.from(visible, (id) => model.byId.get(id))
    .filter((s): s is MapNode => !!s)
    .sort((a, b) => rank(a) - rank(b));
}
