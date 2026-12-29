// Модель карты: чистые функции без DOM — записи, соседи, подписи без наложений, переход стрелками.
import type { components } from "../../api/schema";

type Graph = components["schemas"]["GraphResult"];
export type Family = "source" | "work" | "object";

export interface MapNode {
  id: string;
  label: string;
  kind: string;
  family: Family;
  status: string;
  degree: number;
  depth: number;
  r: number;
  /** Original author relative to the owner of the base; unknown when the origin is not recorded. */
  author?: "owner" | "agent" | "keeper" | "person" | "unknown";
  /** Crystal id of the record (amemo.crystals); its node shape on a map of every crystal. */
  crystal?: string;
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
  /** Up to twelve records in label order, with their zero-based ranks. */
  hubs: ReadonlyMap<string, number>;
  total: number;
  truncated: boolean;
}

/** Radius of a record without links, graph units. */
export const POINT_RADIUS = 2.6;

/**
 * One size rule for every record, objects included: the radius grows with the number of distinct neighbours over
 * any displayed link, «о чём» too. No links — a dot; growth is sublinear so hubs stay legible at Fit; the cap is
 * four dots. Kinds differ by family colour only.
 */
export function nodeRadius(neighbours: number) {
  return Math.min(4 * POINT_RADIUS, POINT_RADIUS + 1.2 * (Math.sqrt(1 + neighbours) - 1));
}

const bySize = (a: MapNode, b: MapNode) => b.r - a.r || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function hubsOf(nodes: MapNode[]) {
  const ranked = [...nodes].sort(bySize);
  return new Map(ranked.slice(0, 12).map((n, i) => [n.id, i]));
}

/** Keyboard navigation starts at the most connected record, including links outside this map. */
export function mostConnected(nodes: MapNode[]) {
  let best: MapNode | undefined;
  for (const n of nodes) {
    if (!best || n.degree > best.degree || (n.degree === best.degree && n.id < best.id)) best = n;
  }
  return best?.id;
}

export function buildMap(g: Graph): MapModel {
  const records = new Map<string, Graph["nodes"][number]>();
  const neighbours = new Map<string, Set<string>>();
  for (const n of g.nodes) {
    if (records.has(n.ref)) continue;
    records.set(n.ref, n);
    neighbours.set(n.ref, new Set());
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
  }
  const nodes: MapNode[] = Array.from(records.values(), (n) => {
    const degree = n.degree ?? neighbours.get(n.ref)?.size ?? 0;
    return {
      id: n.ref,
      label: n.label,
      kind: n.kind_or_class,
      family: n.family,
      status: n.status,
      degree,
      depth: n.depth ?? 0,
      author: n.author ?? "unknown",
      ...(n.crystal ? { crystal: n.crystal.id } : {}),
      r: nodeRadius(neighbours.get(n.ref)?.size ?? 0),
    };
  });
  return {
    center: g.ref ?? null,
    nodes,
    links,
    byId: new Map(nodes.map((n) => [n.id, n])),
    neighbours,
    hubs: hubsOf(nodes),
    total: g.total ?? nodes.length,
    truncated: g.truncated,
  };
}

/** At close zoom every record has a label if space permits. */
export const ATOM_LABEL_ZOOM = 2.5;

/** Only some records get labels. Every visible marker reserves room. */
export function labelCandidates(model: MapModel, zoom: number) {
  return (zoom >= ATOM_LABEL_ZOOM ? model.byId : model.hubs).keys();
}

export const labelCount = (width: number) => (width <= 640 ? 3 : 5);

export function visibleLabels(model: MapModel, selected: string | null, zoom = 1, fitZoom = 0, keep = 5) {
  const out = new Set<string>();
  if (model.center) out.add(model.center);
  const focus = selected ?? model.center;
  if (focus) out.add(focus);
  // Wide screens and compact layouts can fit hundreds of records at reading zoom.
  const fullOverview = model.nodes.length >= 100 && zoom <= fitZoom * 1.05;
  if (zoom < 0.6 || fullOverview) {
    for (const [id, rank] of model.hubs) if (rank < keep) out.add(id);
    return out;
  }
  for (const id of labelCandidates(model, zoom)) out.add(id);
  if (focus) for (const n of model.neighbours.get(focus) ?? []) out.add(n);
  return out;
}

export interface LabelItem {
  id: string;
  keep?: boolean;
  selected?: boolean;
  /** Before the minimum painted size enlarges a dot at overview zoom. */
  rawRadius?: number;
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

/** What a name costs by the records it covers: a small one 1, a larger or a nameable one 3. */
const SMALL = 1;
const LARGE = 3;

/**
 * Жадная раскладка подписей в порядке важности (порядок входа): справа → слева → под → над → по диагоналям.
 * Крупная и выбранная точки всегда с именем: без свободного места оно стоит там, где закрывает меньше всего, и не
 * закрывает точку с именем. Остальные имена чужих точек не закрывают.
 */
export function placeLabels(
  items: LabelItem[],
  gap = 3,
  obstacles: LabelItem[] = items,
  bounds?: { x: number; y: number; w: number; h: number },
  separation = 0,
): Map<string, Placed | null> {
  const inside = (b: Placed) =>
    !bounds ||
    (b.x >= bounds.x &&
      b.y >= bounds.y &&
      b.x + b.w <= bounds.x + bounds.w &&
      b.y + b.h <= bounds.y + bounds.h);
  const out = new Map<string, Placed | null>();
  const boxes: Placed[] = [];
  const nameable = new Set(items.map((s) => s.id));
  // Records that have a name or are sure to get one. Nothing covers them.
  const named = new Set(items.filter((s) => s.keep || s.selected).map((s) => s.id));
  const small = nodeRadius(1);
  const discs = obstacles.map((s) => ({
    id: s.id,
    cost: (s.rawRadius ?? s.r) <= small && !nameable.has(s.id) ? SMALL : LARGE,
    x: s.x - s.r - 1,
    y: s.y - s.r - 1,
    w: 2 * s.r + 2,
    h: 2 * s.r + 2,
  }));
  const covered = new Set<string>();
  for (const it of items) {
    if (covered.has(it.id)) {
      out.set(it.id, null);
      continue;
    }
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
    const keep = it.keep || it.selected;
    const clear = (b: Placed) => inside(b) && !boxes.some((p) => hits(b, p));
    let ok: Placed | undefined;
    let best = Number.POSITIVE_INFINITY;
    const weigh = (b: Placed) => {
      if (!clear(b)) return;
      let cost = 0;
      for (const p of discs) {
        if (p.id === it.id || !hits(b, p)) continue;
        if (!keep || named.has(p.id)) return;
        cost += p.cost;
      }
      if (cost >= best) return;
      best = cost;
      ok = b;
    };
    for (const b of tries) weigh(b);
    if (!ok && keep) {
      const start = it.x - it.w / 2;
      const x = bounds ? Math.max(bounds.x, Math.min(start, bounds.x + bounds.w - it.w)) : start;
      // Line by line past the names already there. The first line without a name is the last one on its side: records
      // do not send a name away from its own.
      const sides = new Set(["below", "above"] as const);
      for (let i = 0; !ok && sides.size && i <= boxes.length * 2; i++) {
        const offset = it.r + gap + i * (it.h + separation);
        for (const side of sides) {
          const y = side === "below" ? it.y + offset : it.y - offset - it.h;
          const b: Placed = { side, x, y, w: it.w, h: it.h };
          if (boxes.some((p) => hits(b, p))) continue;
          sides.delete(side);
          weigh(b);
        }
      }
      // The selected record comes first, even on a canvas too narrow for a name beside it.
      if (!ok && it.selected) {
        const top = it.y + it.r + gap;
        const y = bounds ? Math.min(top, bounds.y + bounds.h - it.h) : top;
        ok = tries.find(clear) ?? { side: "below", x, y, w: it.w, h: it.h };
      }
    }
    out.set(it.id, ok ?? null);
    if (ok) {
      named.add(it.id);
      for (const p of discs) if (p.id !== it.id && hits(ok, p)) covered.add(p.id);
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

/** Keep focus first, then label by painted size, with a stable tie break even at reading zoom. */
export function labelOrder(model: MapModel, selected: string | null, visible: Set<string>): MapNode[] {
  const rank = (s: MapNode) => {
    if (s.id === selected) return 0;
    if (s.id === model.center) return 1;
    return 2;
  };
  return Array.from(visible, (id) => model.byId.get(id))
    .filter((s): s is MapNode => !!s)
    .sort((a, b) => rank(a) - rank(b) || bySize(a, b));
}
