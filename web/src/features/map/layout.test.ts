import {
  fillPositions,
  PLACE_SPACING as L,
  type PlaceInput,
  type Point3,
  placeMap,
  restLength,
} from "./layout";

type Raw = { source: string; target: string; rel: string };

const key = (i: number) => `atm:g${String(i).padStart(4, "0")}`;

/**
 * The topology of the 1138-record reference fixture: two 550-cycles with eleven
 * fan hubs each and chords, a six-record bridge, twenty isolates and twelve
 * objects linked by "about". Ids and edges only; nothing from a vault.
 */
function reference(): PlaceInput {
  const edges: [number, string, number][] = [];
  for (const base of [0, 550])
    for (let j = 0; j < 550; j++) {
      edges.push([base + j, "refines", base + ((j + 1) % 550)]);
      const hub = Math.floor(j / 50) * 50;
      if (j !== hub) edges.push([base + j, "depends_on", base + hub]);
    }
  const from = [0, 1100, 1101, 1102, 1103, 1104, 1105];
  const to = [1100, 1101, 1102, 1103, 1104, 1105, 550];
  from.forEach((a, i) => {
    edges.push([a, "example_of", to[i] as number]);
  });
  for (let j = 0; j < 12; j++) edges.push([(j % 6) * 50 + (j >= 6 ? 550 : 0), "about", 1126 + j]);
  edges.push([0, "example_of", 1], [1, "refines", 49], [488, "refines", 1038]);
  for (let j = 0; j < 550 && edges.length < 2488; j++)
    for (const base of [0, 550])
      if (edges.length < 2488) edges.push([base + j, "example_of", base + ((j + 13) % 550)]);
  return {
    nodes: Array.from({ length: 1138 }, (_, i) => ({ id: key(i) })),
    links: edges.map(([a, rel, b]) => ({ source: key(a), target: key(b), rel })),
  };
}

function shuffled<T>(xs: readonly T[], seed: number) {
  const out = [...xs];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const dist = (a: Point3, b: Point3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))] as number;
};
const lengths = (p: Map<string, Point3>, links: readonly Raw[]) =>
  links.map((l) => dist(p.get(l.source) as Point3, p.get(l.target) as Point3));

let big: Map<string, Point3>;
let big3: Map<string, Point3>;
const fixture = reference();
beforeAll(() => {
  big = placeMap(fixture);
  big3 = placeMap(fixture, 3);
});

test("the reference topology has 1138 records, 2488 links and 20 isolates", () => {
  expect(fixture.nodes).toHaveLength(1138);
  expect(fixture.links).toHaveLength(2488);
  const touched = new Set(fixture.links.flatMap((l) => [l.source, l.target]));
  expect(fixture.nodes.filter((n) => !touched.has(n.id))).toHaveLength(20);
});

test("empty and single-record maps", () => {
  expect(placeMap({ nodes: [], links: [] }).size).toBe(0);
  const one = placeMap({ nodes: [{ id: "atm:a" }], links: [] });
  expect(one.get("atm:a")).toEqual({ x: 0, y: 0, z: 0 });
  expect(placeMap({ nodes: [{ id: "atm:a" }], links: [] }, 3).get("atm:a")).toEqual({ x: 0, y: 0, z: 0 });
});

test("every record gets finite coordinates; links that point outside the map are ignored", () => {
  const p = placeMap({
    nodes: [{ id: "a" }, { id: "b" }, { id: "a" }],
    links: [
      { source: "a", target: "b", rel: "refines" },
      { source: "a", target: "ghost", rel: "refines" },
      { source: "b", target: "b", rel: "refines" },
    ],
  });
  expect(p.size).toBe(2);
  for (const v of p.values()) for (const c of [v.x, v.y, v.z]) expect(Number.isFinite(c)).toBe(true);
  expect(dist(p.get("a") as Point3, p.get("b") as Point3)).toBeGreaterThan(L * 0.5);
  expect(dist(p.get("a") as Point3, p.get("b") as Point3)).toBeLessThan(L * 2);
});

test("coordinates do not depend on record order, link order or link direction", () => {
  const mirrored: PlaceInput = {
    nodes: shuffled(fixture.nodes, 7),
    links: shuffled(fixture.links, 11).map((l) => ({ source: l.target, target: l.source, rel: l.rel })),
  };
  const again = placeMap(mirrored);
  expect(again.size).toBe(big.size);
  for (const [id, p] of big) expect(again.get(id)).toEqual(p);
  const again3 = placeMap(mirrored, 3);
  for (const [id, p] of big3) expect(again3.get(id)).toEqual(p);
});

test("authors, kinds and labels are not inputs: only ids and links place records", () => {
  const chain = ["atm:h1", "atm:a1", "atm:h2", "atm:a2"];
  const links = chain.slice(1).map((id, i) => ({ source: chain[i] as string, target: id, rel: "refines" }));
  const plain = placeMap({ nodes: chain.map((id) => ({ id })), links });
  const decorated = placeMap({
    nodes: chain.map((id, i) => ({ id, origin: i % 2 ? "model:x" : "person:y", kind: "note", label: id })),
    links,
  } as PlaceInput);
  expect(decorated).toEqual(plain);
});

test("the main fabric fills its frame: even spacing, no long empty links, no stacked points", () => {
  const isolated = new Set(Array.from({ length: 20 }, (_, i) => key(1106 + i)));
  const fabric = [...big].filter(([id]) => !isolated.has(id)).map(([, p]) => p);
  const len = lengths(big, fixture.links);
  // Long empty links between compact clumps are what the old map showed.
  expect(quantile(len, 0.5)).toBeLessThan(L * 2.2);
  expect(quantile(len, 0.95)).toBeLessThan(L * 5);
  // Occupancy: share of 2L cells inside the fabric's bounding box that hold a record.
  const xs = fabric.map((p) => p.x);
  const ys = fabric.map((p) => p.y);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const cols = Math.ceil((Math.max(...xs) - x0) / (2 * L)) + 1;
  const rows = Math.ceil((Math.max(...ys) - y0) / (2 * L)) + 1;
  const cells = new Set(
    fabric.map((p) => `${Math.floor((p.x - x0) / (2 * L))},${Math.floor((p.y - y0) / (2 * L))}`),
  );
  expect(cells.size / (cols * rows)).toBeGreaterThan(0.45);
  // Landscape, to use a wide window.
  expect(Math.max(...xs) - x0).toBeGreaterThanOrEqual(Math.max(...ys) - y0);
  // Points stay distinguishable.
  const pts = [...big.values()];
  let stacked = 0;
  for (const a of pts) if (pts.every((b) => b === a || dist(a, b) >= L * 0.3) === false) stacked++;
  expect(stacked / pts.length).toBeLessThan(0.02);
});

test("a hub's fan opens around it instead of collapsing into a clump", () => {
  const hub = big.get(key(100)) as Point3;
  const leaves = Array.from({ length: 49 }, (_, j) => big.get(key(101 + j)) as Point3);
  const radii = leaves.map((p) => dist(p, hub));
  expect(quantile(radii, 0.5)).toBeGreaterThan(L * 1.5);
  // Leaves are spread in several directions around the hub.
  const sectors = new Set(
    leaves.map((p) => Math.floor(((Math.atan2(p.y - hub.y, p.x - hub.x) + Math.PI) / (2 * Math.PI)) * 8)),
  );
  expect(sectors.size).toBeGreaterThanOrEqual(5);
});

test("the six-record bridge lies between the two themes it joins", () => {
  const centroid = (from: number, to: number) => {
    let x = 0;
    let y = 0;
    for (let i = from; i < to; i++) {
      x += (big.get(key(i)) as Point3).x / (to - from);
      y += (big.get(key(i)) as Point3).y / (to - from);
    }
    return { x, y };
  };
  const a = centroid(0, 550);
  const b = centroid(550, 1100);
  const ab = { x: b.x - a.x, y: b.y - a.y };
  const span = Math.hypot(ab.x, ab.y);
  expect(span).toBeGreaterThan(L * 5);
  for (let i = 1100; i < 1106; i++) {
    const p = big.get(key(i)) as Point3;
    const t = ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / (span * span);
    expect(t).toBeGreaterThan(-0.25);
    expect(t).toBeLessThan(1.25);
  }
});

test("isolates sit around the fabric at a readable, bounded distance", () => {
  const isolated = Array.from({ length: 20 }, (_, i) => big.get(key(1106 + i)) as Point3);
  const fabric = Array.from({ length: 1106 }, (_, i) => big.get(key(i)) as Point3);
  const maxR = Math.max(...fabric.map((p) => Math.hypot(p.x, p.y)));
  for (const p of isolated) {
    const nearest = Math.min(...fabric.map((q) => dist(p, q)));
    expect(nearest).toBeGreaterThan(L);
    expect(Math.hypot(p.x, p.y)).toBeLessThan(maxR + L * 6);
  }
  // Spread around the fabric, not stacked on one side.
  const quadrants = new Set(isolated.map((p) => `${Math.sign(p.x)},${Math.sign(p.y)}`));
  expect(quadrants.size).toBe(4);
});

test("a base with no links lays its records in an even disc", () => {
  const nodes = Array.from({ length: 40 }, (_, i) => ({ id: `atm:${i}` }));
  const p = [...placeMap({ nodes, links: [] }).values()];
  const min = Math.min(...p.flatMap((a, i) => p.slice(i + 1).map((b) => dist(a, b))));
  expect(min).toBeGreaterThan(L);
  expect(Math.max(...p.map((a) => Math.hypot(a.x, a.y)))).toBeLessThan(L * 15);
});

test("a cross-author chain through two themes stays one connected neighbourhood", () => {
  // Two small themes (cycles) joined by person → model → person notes.
  const nodes: { id: string }[] = [];
  const links: Raw[] = [];
  for (const theme of ["t1", "t2"])
    for (let i = 0; i < 12; i++) {
      nodes.push({ id: `atm:${theme}-${i}` });
      links.push({ source: `atm:${theme}-${i}`, target: `atm:${theme}-${(i + 1) % 12}`, rel: "refines" });
      links.push({ source: `atm:${theme}-${i}`, target: `atm:${theme}-${(i + 4) % 12}`, rel: "see_also" });
    }
  const chain = ["atm:t1-0", "atm:person-note", "atm:model-note", "atm:t2-0"];
  nodes.push({ id: "atm:person-note" }, { id: "atm:model-note" });
  for (let i = 1; i < chain.length; i++)
    links.push({ source: chain[i - 1] as string, target: chain[i] as string, rel: "example_of" });
  const p = placeMap({ nodes, links });
  const human = p.get("atm:person-note") as Point3;
  const agent = p.get("atm:model-note") as Point3;
  expect(dist(human, agent)).toBeLessThan(L * 2.5);
  for (let i = 1; i < chain.length; i++)
    expect(dist(p.get(chain[i - 1] as string) as Point3, p.get(chain[i] as string) as Point3)).toBeLessThan(
      L * 3,
    );
  // The two themes are apart and the chain crosses between them.
  const c = (t: string) => {
    const pts = nodes.filter((n) => n.id.includes(t)).map((n) => p.get(n.id) as Point3);
    return {
      x: pts.reduce((s, q) => s + q.x, 0) / pts.length,
      y: pts.reduce((s, q) => s + q.y, 0) / pts.length,
    };
  };
  const [a, b] = [c("t1-"), c("t2-")];
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(L * 3);
});

test("a structural object hub does not swallow the notes that mention it", () => {
  const nodes = [{ id: "ent:obj" }, ...Array.from({ length: 30 }, (_, i) => ({ id: `atm:${i}` }))];
  const links: Raw[] = [];
  for (let i = 0; i < 30; i++) {
    links.push({ source: `atm:${i}`, target: "ent:obj", rel: "about" });
    links.push({ source: `atm:${i}`, target: `atm:${(i + 1) % 30}`, rel: "refines" });
  }
  const p = placeMap({ nodes, links });
  const obj = p.get("ent:obj") as Point3;
  const radii = nodes.slice(1).map((n) => dist(p.get(n.id) as Point3, obj));
  // Semantic neighbours stay closer to each other than to the shared object.
  const semantic = lengths(
    p,
    links.filter((l) => l.rel === "refines"),
  );
  expect(quantile(semantic, 0.5)).toBeLessThan(quantile(radii, 0.5));
});

test("3D keeps the 2D neighbourhoods and adds depth", () => {
  const len3 = lengths(big3, fixture.links);
  expect(quantile(len3, 0.95)).toBeLessThan(L * 5);
  let drift = 0;
  let zs = 0;
  for (const [id, p] of big) {
    const q = big3.get(id) as Point3;
    drift += Math.hypot(p.x - q.x, p.y - q.y) / big.size;
    zs += Math.abs(q.z) / big.size;
  }
  expect(drift).toBeLessThan(L * 1.5);
  expect(zs).toBeGreaterThan(L * 0.5);
  for (const p of big.values()) expect(p.z).toBe(0);
});

test("the reference layout is fast enough for the main thread", () => {
  const t = performance.now();
  placeMap(fixture);
  expect(performance.now() - t).toBeLessThan(1500);
});

test("records that keep their place stay put; returning records land where the full map put them", () => {
  // "All → Mine → All": the narrowed map keeps positions, the wider map
  // returns the others to the places a fresh full placement gives them.
  const kept = [...big].slice(0, 300).map(([id, p]) => ({ id, x: p.x + 40, y: p.y - 25 }));
  const back: { id: string; x?: number; y?: number }[] = [
    ...kept.map((n) => ({ ...n })),
    ...[...big.keys()].slice(300).map((id) => ({ id })),
  ];
  fillPositions(back, big, 2);
  for (const n of back.slice(0, 300))
    expect(kept.find((k) => k.id === n.id)).toMatchObject({ x: n.x, y: n.y });
  for (const n of back.slice(300)) {
    const p = big.get(n.id) as Point3;
    expect(n.x).toBeCloseTo(p.x + 40, 6);
    expect(n.y).toBeCloseTo(p.y - 25, 6);
  }
});

test("renderer springs rest at the placed lengths", () => {
  expect(restLength({ x: 0, y: 0 }, { x: 30, y: 40 })).toBe(50);
  expect(restLength({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 2 })).toBe(L * 0.5);
  expect(restLength(undefined, { x: 1, y: 1 })).toBe(L);
});
