// Live physics of the memory map (spec 2026-12-08, part 3). At rest the map keeps the placement from placeMap and
// nothing moves. Dragging a record turns forces on: link springs at their placed lengths, short-range repulsion and a
// weak centring of the moving records. Neighbours follow, others give way. After release the map settles within
// SETTLE_MS and stops. With reduced motion the map relaxes in one go on release. Positions live until the page is
// reloaded (rememberPositions / recallPositions).
import { PLACE_SPACING } from "./layout";

export interface LiveNode {
  id: string;
  x?: number;
  y?: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
  fx?: number;
  fy?: number;
  fz?: number;
}
export interface LiveLink {
  source: string | { id: string };
  target: string | { id: string };
  /** Spring length: the placed distance (layout.ts restLength). */
  rest?: number;
}

/** Up to this many records the whole map moves with a drag. */
export const LIVE_ALL = 400;
/** On larger maps only the dragged record and its neighbours within two links move, at most this many. */
export const LIVE_CAP = 600;
/** A released map stops at the latest this long after release. */
export const SETTLE_MS = 1500;

const DRAG_ALPHA = 0.3;
const ALPHA_MIN = 0.005;
/** 0.3 → 0.005 in about 90 frames: 1.5 s at 60 fps. */
const ALPHA_DECAY = 0.045;
const VELOCITY_DECAY = 0.4;
/** Repulsion between moving records, as d3's many-body force with strength −30, cut at three link lengths. */
const CHARGE = 30;
const CHARGE_RANGE2 = (3 * PLACE_SPACING) ** 2;
/** Share of the drift of the moving records' common centre undone per frame: a shift, never a squeeze. */
const CENTRING = 0.1;
const RELAX_TICKS = 300;

const idOf = (end: string | { id: string }) => (typeof end === "string" ? end : end.id);

/** Records that move with a drag of `id`: null — all of them (small map); otherwise `id` and two hops, breadth first. */
export function liveScope(
  neighbours: ReadonlyMap<string, ReadonlySet<string>>,
  id: string,
  total: number,
): Set<string> | null {
  if (total <= LIVE_ALL) return null;
  const out = new Set([id]);
  let ring = [id];
  for (let hop = 0; hop < 2; hop++) {
    const next: string[] = [];
    for (const from of ring)
      for (const n of neighbours.get(from) ?? []) {
        if (out.has(n)) continue;
        if (out.size >= LIVE_CAP) return out;
        out.add(n);
        next.push(n);
      }
    ring = next;
  }
  return out;
}

interface Spring {
  a: LiveNode;
  b: LiveNode;
  rest: number;
  k: number;
  bias: number;
  moveA: boolean;
  moveB: boolean;
}

export interface LiveOptions {
  dims: 2 | 3;
  reducedMotion: () => boolean;
  /** Forces start: the renderer keeps its library's engine idle and repaints every frame. */
  onStart: () => void;
  /** After each simulation step while the map moves. */
  onFrame: () => void;
  /** The map came to rest; `all` holds every record of the map with its final position. */
  onSettle: (all: Iterable<LiveNode>) => void;
  frame?: (step: () => void) => number;
  cancelFrame?: (handle: number) => void;
  now?: () => number;
}

export class LivePhysics {
  private readonly o: LiveOptions;
  private readonly frame: (step: () => void) => number;
  private readonly cancelFrame: (handle: number) => void;
  private readonly now: () => number;
  private nodes: ReadonlyMap<string, LiveNode> = new Map();
  private links: readonly LiveLink[] = [];
  private neighbours: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  private members: LiveNode[] = [];
  private springs: Spring[] = [];
  /** The record the drag started from: centring leaves it out, so its release does not jolt the rest. */
  private held: string | null = null;
  private centre = { x: 0, y: 0, z: 0 };
  private alpha = 0;
  private target = 0;
  private grabbed: string | null = null;
  private releasedAt = 0;
  private handle: number | null = null;

  constructor(options: LiveOptions) {
    this.o = options;
    this.frame = options.frame ?? ((step) => requestAnimationFrame(step));
    this.cancelFrame = options.cancelFrame ?? ((handle) => cancelAnimationFrame(handle));
    this.now = options.now ?? (() => performance.now());
  }

  /** Forces are on: a record is held or the map is still settling. */
  get running() {
    return this.grabbed !== null || this.handle !== null;
  }

  /** Records that move with the current drag; 0 at rest. */
  get scope() {
    return this.members.length;
  }

  /** New data for the same renderer. A moving map comes to rest first. */
  setGraph(
    nodes: ReadonlyMap<string, LiveNode>,
    links: readonly LiveLink[],
    neighbours: ReadonlyMap<string, ReadonlySet<string>>,
  ) {
    if (this.running) this.settle();
    this.nodes = nodes;
    this.links = links;
    this.neighbours = neighbours;
  }

  /** The pointer drags `id`. Called on every drag event; only the first one of a gesture starts the forces. */
  grab(id: string) {
    if (this.grabbed === id || !this.nodes.has(id)) return;
    this.grabbed = id;
    this.enter(id);
    this.target = DRAG_ALPHA;
    this.alpha = Math.max(this.alpha, DRAG_ALPHA);
    this.o.onStart();
    if (!this.o.reducedMotion()) this.schedule();
  }

  /** The pointer let go. The library has already cleared the record's fx/fy: it is free again. */
  release() {
    if (this.grabbed === null) return;
    this.grabbed = null;
    this.target = 0;
    this.releasedAt = this.now();
    if (!this.o.reducedMotion()) return;
    if (this.handle !== null) this.cancelFrame(this.handle);
    this.handle = null;
    for (let i = 0; i < RELAX_TICKS && this.alpha >= ALPHA_MIN; i++) this.step();
    this.settle();
  }

  /** Unmount: stop without remembering positions. */
  stop() {
    if (this.handle !== null) this.cancelFrame(this.handle);
    this.handle = null;
    this.grabbed = null;
    this.held = null;
    this.members = [];
    this.springs = [];
    this.alpha = 0;
    this.target = 0;
  }

  /** One simulation step (velocity Verlet with decay, as d3-force). */
  step() {
    const three = this.o.dims === 3;
    this.alpha += (this.target - this.alpha) * ALPHA_DECAY;
    const alpha = this.alpha;
    for (const s of this.springs) {
      const { a, b } = s;
      const dx = (b.x ?? 0) + (b.vx ?? 0) - (a.x ?? 0) - (a.vx ?? 0);
      const dy = (b.y ?? 0) + (b.vy ?? 0) - (a.y ?? 0) - (a.vy ?? 0);
      const dz = three ? (b.z ?? 0) + (b.vz ?? 0) - (a.z ?? 0) - (a.vz ?? 0) : 0;
      const length = Math.hypot(dx, dy, dz) || 1e-6;
      const f = ((length - s.rest) / length) * alpha * s.k;
      if (s.moveB) {
        const w = f * (s.moveA ? s.bias : 1);
        b.vx = (b.vx ?? 0) - dx * w;
        b.vy = (b.vy ?? 0) - dy * w;
        if (three) b.vz = (b.vz ?? 0) - dz * w;
      }
      if (s.moveA) {
        const w = f * (s.moveB ? 1 - s.bias : 1);
        a.vx = (a.vx ?? 0) + dx * w;
        a.vy = (a.vy ?? 0) + dy * w;
        if (three) a.vz = (a.vz ?? 0) + dz * w;
      }
    }
    const m = this.members;
    for (let i = 0; i < m.length; i++) {
      const p = m[i] as LiveNode;
      for (let j = i + 1; j < m.length; j++) {
        const q = m[j] as LiveNode;
        let dx = (q.x ?? 0) - (p.x ?? 0);
        let dy = (q.y ?? 0) - (p.y ?? 0);
        const dz = three ? (q.z ?? 0) - (p.z ?? 0) : 0;
        let d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > CHARGE_RANGE2) continue;
        if (d2 < 1) {
          // two records on one spot: part them along a fixed direction, so the result does not depend on timing
          dx = p.id < q.id ? 1 : -1;
          dy = 0;
          d2 = 1;
        }
        const w = (CHARGE * alpha) / d2;
        p.vx = (p.vx ?? 0) - dx * w;
        p.vy = (p.vy ?? 0) - dy * w;
        q.vx = (q.vx ?? 0) + dx * w;
        q.vy = (q.vy ?? 0) + dy * w;
        if (three) {
          p.vz = (p.vz ?? 0) - dz * w;
          q.vz = (q.vz ?? 0) + dz * w;
        }
      }
    }
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let free = 0;
    for (const n of m) {
      if (n.id === this.held) continue;
      cx += n.x ?? 0;
      cy += n.y ?? 0;
      cz += n.z ?? 0;
      free++;
    }
    if (free) {
      const sx = (this.centre.x - cx / free) * CENTRING;
      const sy = (this.centre.y - cy / free) * CENTRING;
      const sz = three ? (this.centre.z - cz / free) * CENTRING : 0;
      for (const n of m) {
        if (n.id === this.held) continue;
        n.x = (n.x ?? 0) + sx;
        n.y = (n.y ?? 0) + sy;
        if (three) n.z = (n.z ?? 0) + sz;
      }
    }
    const keep = 1 - VELOCITY_DECAY;
    for (const n of m) {
      if (n.fx != null) {
        n.x = n.fx;
        n.vx = 0;
      } else {
        n.vx = (n.vx ?? 0) * keep;
        n.x = (n.x ?? 0) + n.vx;
      }
      if (n.fy != null) {
        n.y = n.fy;
        n.vy = 0;
      } else {
        n.vy = (n.vy ?? 0) * keep;
        n.y = (n.y ?? 0) + n.vy;
      }
      if (!three) continue;
      if (n.fz != null) {
        n.z = n.fz;
        n.vz = 0;
      } else {
        n.vz = (n.vz ?? 0) * keep;
        n.z = (n.z ?? 0) + n.vz;
      }
    }
  }

  private schedule() {
    if (this.handle !== null) return;
    this.handle = this.frame(() => {
      this.handle = null;
      this.step();
      this.o.onFrame();
      const done =
        this.grabbed === null && (this.alpha < ALPHA_MIN || this.now() - this.releasedAt > SETTLE_MS);
      if (done) this.settle();
      else this.schedule();
    });
  }

  private settle() {
    this.stop();
    this.o.onSettle(this.nodes.values());
  }

  private enter(id: string) {
    const scope = liveScope(this.neighbours, id, this.nodes.size);
    this.members = [];
    for (const key of scope ?? this.nodes.keys()) {
      const n = this.nodes.get(key);
      if (n?.x == null || n.y == null) continue;
      n.vx = 0;
      n.vy = 0;
      if (this.o.dims === 3) n.vz = 0;
      this.members.push(n);
    }
    const inside = new Set(this.members);
    const count = new Map<LiveNode, number>();
    const ends: [LiveNode, LiveNode, number][] = [];
    for (const l of this.links) {
      const a = this.nodes.get(idOf(l.source));
      const b = this.nodes.get(idOf(l.target));
      if (!a || !b || a === b || a.x == null || b.x == null) continue;
      if (!inside.has(a) && !inside.has(b)) continue;
      ends.push([a, b, l.rest ?? PLACE_SPACING]);
      count.set(a, (count.get(a) ?? 0) + 1);
      count.set(b, (count.get(b) ?? 0) + 1);
    }
    this.springs = ends.map(([a, b, rest]) => {
      const ca = count.get(a) ?? 1;
      const cb = count.get(b) ?? 1;
      return {
        a,
        b,
        rest,
        k: 1 / Math.min(ca, cb),
        bias: ca / (ca + cb),
        moveA: inside.has(a),
        moveB: inside.has(b),
      };
    });
    this.held = id;
    let x = 0;
    let y = 0;
    let z = 0;
    let free = 0;
    for (const n of this.members) {
      if (n.id === id) continue;
      x += n.x ?? 0;
      y += n.y ?? 0;
      z += n.z ?? 0;
      free++;
    }
    const k = Math.max(1, free);
    this.centre = { x: x / k, y: y / k, z: z / k };
  }
}

type Point = { x: number; y: number; z?: number };
const session = new Map<string, Map<string, Point>>();

/** Keep every record's position of a settled map until the page reloads. `key` names the view and the map. */
export function rememberPositions(key: string, nodes: Iterable<LiveNode>) {
  const points = new Map<string, Point>();
  for (const n of nodes) if (n.x != null && n.y != null) points.set(n.id, { x: n.x, y: n.y, z: n.z });
  session.set(key, points);
}

/** Records without a position take the place they had when this map last settled in this session. */
export function recallPositions(key: string, nodes: Iterable<LiveNode>) {
  const points = session.get(key);
  if (!points) return;
  for (const n of nodes) {
    const p = n.x == null ? points.get(n.id) : undefined;
    if (!p) continue;
    n.x = p.x;
    n.y = p.y;
    n.vx = 0;
    n.vy = 0;
    if (p.z != null) {
      n.z = p.z;
      n.vz = 0;
    }
  }
}

/** Tests only. */
export function forgetPositions() {
  session.clear();
}
