// Начальная укладка карты по её рёбрам: чистая функция без DOM, общая для 2D и 3D.
//
// Positions come from the displayed edges only. Labels, kinds, authors and
// input order do not enter the computation, so the same graph always lands on
// the same coordinates. Steps:
//   1. canonical graph: ids sorted, edges undirected and deduplicated;
//   2. per connected component, pivot MDS over hop distances (global shape);
//   3. local refinement: springs on edges, short-range repulsion, cooling
//      (even local density, so fans open and bridges stay visible);
//   4. orientation: principal axis horizontal, sign fixed by skew;
//   5. smaller components and isolates around the main fabric at a short,
//      fixed gap, so outliers stay readable without stretching the frame.
// 3D starts from the 2D result and lets depth grow while x/y stay anchored.

export interface PlaceInput {
  nodes: readonly { id: string }[];
  links: readonly { source: string; target: string; rel: string }[];
}
export interface Point3 {
  x: number;
  y: number;
  z: number;
}

/** Typical distance between linked records, graph units. */
export const PLACE_SPACING = 18;
const L = PLACE_SPACING;
/** Links that tie a note to an object it mentions, rather than to another thought. */
const STRUCTURAL = new Set(["about"]);
const PIVOTS = 48;

interface Edge {
  a: number;
  b: number;
  w: number;
  rest: number;
}
type V = Point3;
type XY = [number, number];

/** Element of an array whose index is known to be in range. */
const at = <T>(xs: ArrayLike<T>, i: number) => xs[i] as T;

function hash(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
/** Two deterministic values in [-0.5, 0.5) from an id. */
function jitter(id: string, salt: number): XY {
  const h = hash(`${salt}:${id}`);
  return [(h & 0xffff) / 0x10000 - 0.5, (h >>> 16) / 0x10000 - 0.5];
}

function canonical(input: PlaceInput) {
  const ids = [...new Set(input.nodes.map((n) => n.id))].sort();
  const index = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const pairs = new Map<number, { semantic: number; structural: number }>();
  for (const l of input.links) {
    const s = index.get(l.source);
    const t = index.get(l.target);
    if (s == null || t == null || s === t) continue;
    const key = Math.min(s, t) * n + Math.max(s, t);
    const p = pairs.get(key) ?? { semantic: 0, structural: 0 };
    if (STRUCTURAL.has(l.rel)) p.structural++;
    else p.semantic++;
    pairs.set(key, p);
  }
  const keys = [...pairs.keys()].sort((x, y) => x - y);
  const adj: number[][] = ids.map(() => []);
  for (const k of keys) {
    at(adj, Math.floor(k / n)).push(k % n);
    at(adj, k % n).push(Math.floor(k / n));
  }
  for (const list of adj) list.sort((x, y) => x - y);
  const deg = adj.map((x) => x.length);
  const edges: Edge[] = keys.map((k) => {
    const a = Math.floor(k / n);
    const b = k % n;
    const p = pairs.get(k) ?? { semantic: 0, structural: 1 };
    // Several typed relations between the same pair pull a little harder;
    // a structural "about" link pulls less than a link between thoughts.
    const w = p.semantic ? Math.min(1.6, 1 + 0.3 * (p.semantic - 1)) : 0.35;
    // A link into a hub is longer, so a large fan opens into a disc instead
    // of collapsing into a clump. Growth is sublinear in the hub's degree.
    const da = at(deg, a);
    const db = at(deg, b);
    const spread = 1 + 0.12 * Math.sqrt(Math.abs(da - db));
    return { a, b, w, rest: L * spread * (p.semantic ? 1 : 1.4) };
  });
  return { ids, adj, deg, edges };
}

function components(adj: number[][]) {
  const comp = new Int32Array(adj.length).fill(-1);
  const out: number[][] = [];
  for (let s = 0; s < adj.length; s++) {
    if (at(comp, s) >= 0) continue;
    const members = [s];
    comp[s] = out.length;
    for (let i = 0; i < members.length; i++)
      for (const v of at(adj, at(members, i)))
        if (at(comp, v) < 0) {
          comp[v] = out.length;
          members.push(v);
        }
    members.sort((x, y) => x - y);
    out.push(members);
  }
  return out;
}

/** Hop distances from `from` to every member (indexed by local position). */
function hops(adj: number[][], from: number, local: Map<number, number>, size: number) {
  const out = new Float64Array(size).fill(-1);
  out[local.get(from) ?? 0] = 0;
  const queue = [from];
  for (let i = 0; i < queue.length; i++) {
    const u = at(queue, i);
    const du = at(out, local.get(u) ?? 0);
    for (const v of at(adj, u)) {
      const j = local.get(v) ?? 0;
      if (at(out, j) < 0) {
        out[j] = du + 1;
        queue.push(v);
      }
    }
  }
  return out;
}

/** Pivot MDS (Brandes & Pich) over hop distances of one component, in the x/y plane. */
function pivotMds(members: number[], adj: number[][], deg: number[], ids: string[]): V[] {
  const m = members.length;
  const local = new Map(members.map((v, i) => [v, i]));
  const k = Math.min(PIVOTS, m);
  const dist: Float64Array[] = [];
  const nearest = new Float64Array(m).fill(Number.POSITIVE_INFINITY);
  // First pivot: the best-connected record (ties: smallest id), then farthest-first.
  let next = members.reduce((best, v) => (at(deg, v) > at(deg, best) ? v : best), at(members, 0));
  for (let p = 0; p < k; p++) {
    const d = hops(adj, next, local, m);
    dist.push(d);
    let far = 0;
    for (let i = 0; i < m; i++) {
      nearest[i] = Math.min(at(nearest, i), at(d, i));
      if (at(nearest, i) > at(nearest, far)) far = i;
    }
    next = at(members, far);
  }
  // Double-centred squared distances C (m × k).
  const C = new Float64Array(m * k);
  const colMean = new Float64Array(k);
  const rowMean = new Float64Array(m);
  let all = 0;
  for (let i = 0; i < m; i++)
    for (let p = 0; p < k; p++) {
      const v = (at(at(dist, p), i) * L) ** 2;
      C[i * k + p] = v;
      colMean[p] = at(colMean, p) + v / m;
      rowMean[i] = at(rowMean, i) + v / k;
      all += v / (m * k);
    }
  for (let i = 0; i < m; i++)
    for (let p = 0; p < k; p++)
      C[i * k + p] = -0.5 * (at(C, i * k + p) - at(colMean, p) - at(rowMean, i) + all);
  // Two leading eigenvectors of CᵀC (k × k), power iteration with deflation.
  const M = new Float64Array(k * k);
  for (let i = 0; i < m; i++)
    for (let p = 0; p < k; p++) {
      const c = at(C, i * k + p);
      if (c) for (let q = 0; q < k; q++) M[p * k + q] = at(M, p * k + q) + c * at(C, i * k + q);
    }
  const vecs: Float64Array[] = [];
  for (let d = 0; d < 2; d++) {
    let v = new Float64Array(k).map((_, p) => 1 + ((p * 7 + d * 13) % 11) / 11);
    for (let it = 0; it < 200; it++) {
      const w = new Float64Array(k);
      for (let p = 0; p < k; p++) {
        let s = 0;
        for (let q = 0; q < k; q++) s += at(M, p * k + q) * at(v, q);
        w[p] = s;
      }
      for (const u of vecs) {
        let dot = 0;
        for (let p = 0; p < k; p++) dot += at(w, p) * at(u, p);
        for (let p = 0; p < k; p++) w[p] = at(w, p) - dot * at(u, p);
      }
      const norm = Math.hypot(...w);
      if (!norm) break;
      v = w.map((x) => x / norm);
    }
    vecs.push(v);
  }
  const pos: V[] = members.map((_, i) => {
    const c = [0, 0];
    for (let d = 0; d < 2; d++)
      for (let p = 0; p < k; p++) c[d] = at(c, d) + at(C, i * k + p) * at(at(vecs, d), p);
    return { x: at(c, 0), y: at(c, 1), z: 0 };
  });
  // Scale so that a typical edge has length L, then break exact ties
  // (leaves of one hub share all hop distances) with id-based jitter.
  let sum = 0;
  let count = 0;
  for (const u of members)
    for (const v of at(adj, u))
      if (v > u) {
        const a = at(pos, local.get(u) ?? 0);
        const b = at(pos, local.get(v) ?? 0);
        sum += Math.hypot(a.x - b.x, a.y - b.y);
        count++;
      }
  const scale = count && sum ? (L * count) / sum : 1;
  return pos.map((p, i) => {
    const [jx, jy] = jitter(at(ids, at(members, i)), 1);
    return { x: p.x * scale + jx * L * 0.6, y: p.y * scale + jy * L * 0.6, z: 0 };
  });
}

/**
 * Springs on edges, repulsion only within a short radius (a spatial hash),
 * and a weak pull to the centroid. Short-range repulsion keeps density even
 * across the component, so groups do not shrink into clumps joined by long
 * empty links. With anchors, x/y stay close to a given flat layout and only
 * depth is free (3D).
 */
function refine(pos: V[], edges: Edge[], iterations: number, anchor?: V[], startTemp = L * 2) {
  const m = pos.length;
  if (m < 2) return;
  const deep = !!anchor;
  const R = L * 2.6;
  const disp: V[] = pos.map(() => ({ x: 0, y: 0, z: 0 }));
  // Cell keys wrap every 1024 cells; a collision only adds pairs that the
  // distance test then rejects.
  const keyOf = (cx: number, cy: number, cz: number) =>
    ((cx & 1023) << 20) | ((cy & 1023) << 10) | (cz & 1023);
  const around: [number, number, number][] = [];
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dz = deep ? -1 : 0; dz <= (deep ? 1 : 0); dz++) around.push([dx, dy, dz]);
  for (let it = 0; it < iterations; it++) {
    const temp = startTemp * (1 - it / iterations) + L * 0.02;
    for (const d of disp) d.x = d.y = d.z = 0;
    const grid = new Map<number, number[]>();
    pos.forEach((p, i) => {
      const key = keyOf(Math.floor(p.x / R), Math.floor(p.y / R), Math.floor(p.z / R));
      const cell = grid.get(key);
      if (cell) cell.push(i);
      else grid.set(key, [i]);
    });
    for (let i = 0; i < m; i++) {
      const p = at(pos, i);
      const di = at(disp, i);
      const cx = Math.floor(p.x / R);
      const cy = Math.floor(p.y / R);
      const cz = Math.floor(p.z / R);
      for (const [dx, dy, dz] of around) {
        const cell = grid.get(keyOf(cx + dx, cy + dy, cz + dz));
        if (!cell) continue;
        for (const j of cell) {
          if (j <= i) continue;
          const q = at(pos, j);
          let ux = p.x - q.x;
          let uy = p.y - q.y;
          let uz = p.z - q.z;
          let d = ux * ux + uy * uy + uz * uz;
          if (d >= R * R) continue;
          d = Math.sqrt(d);
          if (d < 1e-6) {
            ux = ((i * 31 + j * 17) % 7) - 3 || 1;
            uy = ((i * 13 + j * 29) % 5) - 2 || 1;
            uz = 0;
            d = Math.hypot(ux, uy);
          }
          // L²/d, faded to zero at the cutoff so there is no step.
          const f = (((L * L) / d) * (1 - d / R) ** 2) / d;
          const dj = at(disp, j);
          di.x += ux * f;
          di.y += uy * f;
          di.z += uz * f;
          dj.x -= ux * f;
          dj.y -= uy * f;
          dj.z -= uz * f;
        }
      }
    }
    for (const e of edges) {
      const p = at(pos, e.a);
      const q = at(pos, e.b);
      const ux = q.x - p.x;
      const uy = q.y - p.y;
      const uz = q.z - p.z;
      const d = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1e-6;
      const f = (e.w * (d - e.rest)) / d;
      const da = at(disp, e.a);
      const db = at(disp, e.b);
      da.x += ux * f;
      da.y += uy * f;
      da.z += uz * f;
      db.x -= ux * f;
      db.y -= uy * f;
      db.z -= uz * f;
    }
    const g = centroid(pos);
    pos.forEach((p, i) => {
      const d = at(disp, i);
      d.x += (g.x - p.x) * 0.004;
      d.y += (g.y - p.y) * 0.004;
      d.z += (g.z - p.z) * 0.004;
      if (anchor) {
        d.x += (at(anchor, i).x - p.x) * 0.2;
        d.y += (at(anchor, i).y - p.y) * 0.2;
      }
      const len = Math.hypot(d.x, d.y, d.z);
      if (!len) return;
      const step = Math.min(len, temp) / len;
      p.x += d.x * step;
      p.y += d.y * step;
      if (deep) p.z += d.z * step;
    });
  }
}

function centroid(pos: V[]): V {
  const g = { x: 0, y: 0, z: 0 };
  for (const p of pos) {
    g.x += p.x / pos.length;
    g.y += p.y / pos.length;
    g.z += p.z / pos.length;
  }
  return g;
}

/** Centre, rotate the principal axis to x, fix signs by skew. In place, x/y only. */
function orient(pos: V[]) {
  if (!pos.length) return;
  const g = centroid(pos);
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of pos) {
    p.x -= g.x;
    p.y -= g.y;
    sxx += p.x * p.x;
    syy += p.y * p.y;
    sxy += p.x * p.y;
  }
  const angle = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const c = Math.cos(-angle);
  const s = Math.sin(-angle);
  let kx = 0;
  let ky = 0;
  for (const p of pos) {
    const { x, y } = p;
    p.x = x * c - y * s;
    p.y = x * s + y * c;
    kx += p.x ** 3;
    ky += p.y ** 3;
  }
  for (const p of pos) {
    if (kx < 0) p.x = -p.x;
    if (ky < 0) p.y = -p.y;
  }
}

function extent(pos: V[]) {
  let hx = 0;
  let hy = 0;
  for (const p of pos) {
    hx = Math.max(hx, Math.abs(p.x));
    hy = Math.max(hy, Math.abs(p.y));
  }
  return { hx, hy };
}

/** Points along an ellipse ring outside half-extents (hx, hy); rings grow outwards as needed. */
function ring(count: number, hx: number, hy: number, gap: number, step: number, phase: number) {
  const out: XY[] = [];
  for (let level = 0; out.length < count; level++) {
    const a = hx + gap + level * step;
    const b = hy + gap + level * step;
    // Ramanujan's perimeter of the ellipse.
    const perimeter = Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
    const take = Math.min(Math.max(1, Math.floor(perimeter / step)), count - out.length);
    for (let i = 0; i < take; i++) {
      const t = phase + (2 * Math.PI * (i + 0.5 * (level % 2))) / take;
      out.push([a * Math.cos(t), b * Math.sin(t)]);
    }
  }
  return out;
}

/**
 * Points that follow the outline of what is already placed, a fixed gap
 * outside it, evenly spaced along the way; further rings when one is full.
 */
function outline(count: number, points: V[], gap: number, step: number, phase: number) {
  const BINS = 120;
  const bin = (t: number) => ((Math.floor(((t + Math.PI) / (2 * Math.PI)) * BINS) % BINS) + BINS) % BINS;
  const profile = new Float64Array(BINS);
  for (const p of points) {
    const b = bin(Math.atan2(p.y, p.x));
    profile[b] = Math.max(at(profile, b), Math.hypot(p.x, p.y));
  }
  // Widen each peak a little: a record's glyph and its neighbours' angles.
  const reach = profile.map((_, b) => {
    let r = 0;
    for (let k = -3; k <= 3; k++) r = Math.max(r, at(profile, (b + k + BINS) % BINS));
    return r;
  });
  const out: XY[] = [];
  for (let level = 0; out.length < count; level++) {
    const path: XY[] = [];
    const arc: number[] = [];
    for (let i = 0; i <= BINS * 8; i++) {
      const t = phase + (2 * Math.PI * i) / (BINS * 8);
      const r = at(reach, bin(Math.atan2(Math.sin(t), Math.cos(t)))) + gap + level * step;
      const point: XY = [r * Math.cos(t), r * Math.sin(t)];
      const last = path[path.length - 1];
      arc.push(last ? at(arc, arc.length - 1) + Math.hypot(point[0] - last[0], point[1] - last[1]) : 0);
      path.push(point);
    }
    const total = at(arc, arc.length - 1);
    const take = Math.min(Math.max(1, Math.floor(total / step)), count - out.length);
    let j = 0;
    for (let i = 0; i < take; i++) {
      const want = (total * (i + 0.5 * (level % 2))) / take;
      while (j < arc.length - 2 && at(arc, j + 1) < want) j++;
      out.push(at(path, j));
    }
  }
  return out;
}

/** Even disc for a base with no links at all. */
function sunflower(count: number, step: number) {
  const golden = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: count }, (_, i): XY => {
    const r = step * Math.sqrt(i + (count > 1 ? 0.5 : 0));
    return [r * Math.cos(i * golden), r * Math.sin(i * golden)];
  });
}

/** Flat layouts of components, reused by 3D and by renders that show a component again. */
const flatCache = new Map<string, V[]>();

/** Initial coordinates for every displayed record, keyed by id. In 2D, z is 0. */
export function placeMap(input: PlaceInput, dims: 2 | 3 = 2): Map<string, Point3> {
  const { ids, adj, deg, edges } = canonical(input);
  const out = new Map<string, Point3>();
  if (!ids.length) return out;
  const comps = components(adj);
  const linked = comps.filter((c) => c.length > 1).sort((a, b) => b.length - a.length || at(a, 0) - at(b, 0));
  const isolates = comps.filter((c) => c.length === 1).map((c) => at(c, 0));
  const local = new Int32Array(ids.length);
  const placed: { members: number[]; pos: V[] }[] = [];
  for (const members of linked) {
    members.forEach((v, i) => {
      local[v] = i;
    });
    const set = new Set(members);
    const own = edges
      .filter((e) => set.has(e.a))
      .map((e) => ({ ...e, a: at(local, e.a), b: at(local, e.b) }));
    const sig = `${members.map((v) => at(ids, v)).join("\n")}|${own.map((e) => `${e.a}-${e.b}-${e.w}`).join(",")}`;
    let flat = flatCache.get(sig);
    if (!flat) {
      flat = pivotMds(members, adj, deg, ids);
      refine(flat, own, members.length > 400 ? 260 : 320);
      orient(flat);
      flatCache.set(sig, flat);
      const oldest = flatCache.keys().next().value;
      if (flatCache.size > 32 && oldest != null) flatCache.delete(oldest);
    }
    const pos = flat.map((p) => ({ ...p }));
    if (dims === 3) {
      pos.forEach((p, i) => {
        p.z = jitter(at(ids, at(members, i)), 3)[0] * L * 4;
      });
      refine(pos, own, 120, flat, L);
      const g = centroid(pos);
      for (const p of pos) p.z -= g.z;
    }
    placed.push({ members, pos });
  }
  // The largest component sits at the origin; smaller ones and isolates
  // follow around it at a short gap.
  const [first, ...rest] = placed;
  if (first) {
    first.members.forEach((v, i) => {
      out.set(at(ids, v), at(first.pos, i));
    });
    if (rest.length) {
      const { hx, hy } = extent(first.pos);
      const radius = Math.max(
        ...rest.map((c) => {
          const e = extent(c.pos);
          return Math.hypot(e.hx, e.hy);
        }),
      );
      const step = 2 * radius + L * 1.5;
      const slots = ring(rest.length, hx, hy, radius + L * 2, step, 0.3);
      rest.forEach((comp, c) => {
        const [sx, sy] = at(slots, c);
        comp.members.forEach((v, i) => {
          const p = at(comp.pos, i);
          out.set(at(ids, v), { x: p.x + sx, y: p.y + sy, z: p.z });
        });
      });
    }
  }
  if (isolates.length) {
    const step = L * 1.8;
    const phase = (hash(at(ids, at(isolates, 0))) / 2 ** 32) * Math.PI * 2;
    const slots = out.size
      ? outline(isolates.length, [...out.values()], L * 2.2, step, phase)
      : sunflower(isolates.length, step);
    isolates.forEach((v, i) => {
      const [x, y] = at(slots, i);
      out.set(at(ids, v), { x, y, z: 0 });
    });
  }
  return out;
}

/**
 * Rest length for a renderer's link spring: the placed distance, so the
 * placed map is already at rest and a drag or a new record moves only what
 * it touches. Links to a record without a position get the usual spacing.
 */
export function restLength(a?: { x?: number; y?: number; z?: number }, b?: typeof a) {
  if (a?.x == null || a.y == null || b?.x == null || b.y == null) return L;
  return Math.max(L * 0.5, Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0)));
}

type Positioned = { id: string; x?: number; y?: number; z?: number; vx?: number; vy?: number; vz?: number };

/**
 * Give records without a position their place from a placement. The
 * placement is shifted onto records that keep theirs, so a returning scope
 * lands where it was and new records join the same frame. Mutates `nodes`.
 */
export function fillPositions(nodes: Iterable<Positioned>, placed: ReadonlyMap<string, Point3>, dims: 2 | 3) {
  const all = [...nodes];
  const missing = all.filter((n) => n.x == null || n.y == null || (dims === 3 && n.z == null));
  if (!missing.length) return;
  const open = new Set(missing);
  const shift = { x: 0, y: 0, z: 0 };
  let kept = 0;
  for (const n of all) {
    const p = placed.get(n.id);
    if (!p || n.x == null || n.y == null || open.has(n)) continue;
    shift.x += n.x - p.x;
    shift.y += n.y - p.y;
    shift.z += dims === 3 ? (n.z ?? 0) - p.z : 0;
    kept++;
  }
  const k = Math.max(1, kept);
  for (const n of missing) {
    const p = placed.get(n.id);
    if (!p) continue;
    n.x = p.x + shift.x / k;
    n.y = p.y + shift.y / k;
    n.vx = 0;
    n.vy = 0;
    if (dims === 3) {
      n.z = p.z + shift.z / k;
      n.vz = 0;
    }
  }
}
