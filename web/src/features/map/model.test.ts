import type { components } from "../../api/schema";
import base from "../../mocks/fixtures/graph-base.json";
import { arrowNeighbour, buildMap, dimmed, labelOrder, placeLabels, visibleLabels } from "./model";

const E3 = "ent:0193b7c2-5e1a-7d40-9f2e-000000000003";
const A3 = "atm:0193b7c2-5e1a-7d40-9f2e-00000000000b";
const model = () => buildMap(base as never);
const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

type Graph = components["schemas"]["GraphResult"];
const atom = (ref: string): Graph["nodes"][number] => ({
  ref,
  label: ref,
  kind_or_class: "note",
  family: "work",
  status: "verified",
  pending: false,
  degree: 999,
});
const edge = (src: string, dst: string, rel: string) => ({ src, dst, rel });

test("atom radius follows distinct displayed atom neighbours across current explicit relations", () => {
  const relations = [
    "answers",
    "refines",
    "depends_on",
    "contradicts",
    "example_of",
    "see_also",
    "supersedes",
    "same_as",
  ];
  const fan = atom("atm:fan");
  const leaves = relations.map((rel) => atom(`atm:${rel}`));
  const object = { ...atom("ent:one"), family: "object" as const, degree: 0 };
  const isolate = atom("atm:alone");
  const graph: Graph = {
    ref: null,
    truncated: true,
    total: 1300,
    nodes: [fan, ...leaves, isolate, object],
    edges: relations.map((rel) => edge(`atm:${rel}`, fan.ref, rel)),
  };
  const size = (g: Graph, ref: string) => {
    const node = buildMap(g).byId.get(ref);
    if (!node) throw new Error(`Missing node ${ref}`);
    return node.r;
  };
  const baseSize = size(graph, isolate.ref);
  expect(baseSize).toBe(2.6);
  expect(size(graph, "atm:answers")).toBe(baseSize);
  // Each listed code can supply the second, distinct neighbour, in either direction.
  for (const rel of relations) {
    const pair = [edge(fan.ref, isolate.ref, "refines"), edge(`atm:${rel}`, fan.ref, rel)];
    expect(size({ ...graph, edges: pair }, fan.ref)).toBeGreaterThan(baseSize);
  }
  const fanSize = size(graph, fan.ref);
  expect(fanSize).toBeGreaterThan(size({ ...graph, edges: graph.edges.slice(0, 2) }, fan.ref));
  expect(fanSize).toBeLessThan(size(graph, object.ref));
  expect(size({ ...graph, edges: [] }, fan.ref)).toBe(baseSize);
  const many = Array.from({ length: 1024 }, (_, i) => atom(`atm:many-${i}`));
  const large = { ...graph, nodes: [fan, ...many], edges: many.map((n) => edge(fan.ref, n.ref, "refines")) };
  const hubSize = size({ ...large, edges: large.edges.slice(0, 51) }, fan.ref);
  expect(hubSize).toBeGreaterThan(3.5 * baseSize);
  expect(hubSize).toBeGreaterThan(fanSize);
  expect(size(large, fan.ref)).toBeGreaterThanOrEqual(hubSize);
  expect(size(large, fan.ref)).toBeLessThanOrEqual(4 * baseSize);
});

test("a bounded view ignores structural and missing endpoints, and collapses duplicate records and triples", () => {
  const a = atom("atm:a");
  const b = { ...atom("atm:b"), family: "source" as const };
  const c = atom("atm:c");
  const object = { ...atom("ent:o"), family: "object" as const, degree: 4 };
  const ab = edge(a.ref, b.ref, "answers");
  const edges = [
    ab,
    ab,
    edge(b.ref, a.ref, "answers"),
    edge(a.ref, b.ref, "refines"),
    edge(a.ref, c.ref, "about"),
    edge(a.ref, c.ref, "part_of"),
    edge(a.ref, c.ref, "derived_from"),
    edge(a.ref, c.ref, "supports"),
    edge(a.ref, c.ref, "used_in"),
    edge(a.ref, object.ref, "depends_on"),
    edge(a.ref, a.ref, "answers"),
    edge(a.ref, "atm:offscreen", "refines"),
  ];
  const s = buildMap({ ref: a.ref, total: 80, truncated: true, nodes: [a, b, c, object, { ...a }], edges });
  expect(s.nodes.map((n) => n.id)).toEqual([a.ref, b.ref, c.ref, object.ref]);
  expect(s.links).toHaveLength(edges.length - 3);
  expect(s.byId.get(a.ref)?.r).toBe(2.6);
  expect(s.byId.get(object.ref)?.r).toBe(8.2);
  expect(s.neighbours.get(a.ref)).toEqual(new Set([b.ref, c.ref, object.ref]));
  expect(s.total).toBe(80);
});

test("атомы: объекты крупнее и растут со степенью, атомы — точки; ждущие помечены", () => {
  const s = model();
  const e3 = s.byId.get(E3);
  const a3 = s.byId.get(A3);
  expect(e3?.object).toBe(true);
  expect(e3?.r).toBeGreaterThan(a3?.r ?? 99);
  expect(a3?.pending).toBe(true);
  expect(s.neighbours.get(A3)?.has(E3)).toBe(true);
  expect(s.total).toBe(31);
});

test("фильтр приглушает, а не убирает", () => {
  const s = model();
  const d = dimmed(s, { families: new Set(["object"]), pendingOnly: false });
  expect(d.has(A3)).toBe(true);
  expect(d.has(E3)).toBe(false);
  expect(s.nodes).toHaveLength(31);
  const p = dimmed(s, { families: new Set(), pendingOnly: true });
  expect(p.has(A3)).toBe(false);
  expect(p.has(E3)).toBe(true);
});

test("the full overview leaves lines clear, selection and zoom reveal record titles", () => {
  const graph = { ...model(), center: null };
  expect([...visibleLabels(graph, null, 0.1)]).toEqual([]);
  expect([...visibleLabels(graph, A3, 0.1)]).toEqual([A3]);
  expect([...visibleLabels({ ...graph, center: E3 }, null, 0.1)]).toEqual([E3]);
  expect(visibleLabels(graph, null, 3).has(A3)).toBe(true);
});

test("a dense fitted map stays quiet at a high-resolution viewport's actual fit scale", () => {
  const sample = base as Graph;
  const graph = buildMap(sample);
  const full = buildMap({
    ...sample,
    nodes: [...sample.nodes, ...Array.from({ length: 150 }, (_, i) => atom(`atm:extra${i}`))],
  });
  expect(visibleLabels(full, null, 0.78, 0.78).size).toBe(0);
  expect(visibleLabels(full, A3, 0.78, 0.78)).toEqual(new Set([A3]));
  expect(visibleLabels(full, null, 1.5, 0.78)).toContain(E3);
  expect(visibleLabels(graph, null, 1.5, 1.5)).toContain(E3);
});

test("at reading scale the map labels objects, the selection and its neighbours", () => {
  const s = model();
  expect(visibleLabels(s, null).has(A3)).toBe(false);
  expect(visibleLabels(s, null).has(E3)).toBe(true);
  expect(visibleLabels(s, A3).has(A3)).toBe(true);
  expect(labelOrder(s, A3, visibleLabels(s, A3))[0]?.id).toBe(A3);
});

test("раскладка подписей: справа, слева, под, над — без наложений, иначе прячет", () => {
  const nodes = [
    { id: "a", x: 0, y: 0, r: 4, w: 60, h: 14 },
    { id: "b", x: 20, y: 0, r: 4, w: 60, h: 14 },
    { id: "c", x: 10, y: 2, r: 4, w: 60, h: 14 },
    { id: "d", x: 500, y: 500, r: 4, w: 60, h: 14 },
  ];
  const placed = placeLabels(nodes, 2);
  const boxes = [...placed.values()].filter((b) => b !== null);
  for (const p of boxes) for (const q of boxes) if (p !== q) expect(overlap(p, q)).toBe(false);
  expect(placed.get("a")).not.toBeNull();
  expect(placed.get("d")?.side).toBe("right");
  expect(boxes.length).toBeGreaterThanOrEqual(2);
});

test("close-zoom labels leave reading space even when the text boxes could fit side by side", () => {
  const items = [
    { id: "first", x: 2, y: 10, r: 1, w: 25, h: 10 },
    { id: "second", x: 33, y: 10, r: 1, w: 25, h: 10 },
  ];
  const bounds = { x: 0, y: 3, w: 62, h: 14 };
  expect(placeLabels(items, 1, [], bounds).get("second")).toBeTruthy();
  const spaced = placeLabels(items, 1, [], bounds, 16);
  expect(spaced.get("first")).toBeTruthy();
  expect(spaced.get("second")).toBeNull();
});

test("the selected title stays inside the viewport when all adjacent positions overlap another glyph", () => {
  const selected = { id: "selected", x: 45, y: 30, r: 3, w: 30, h: 12 };
  const obstacle = { id: "other", x: 45, y: 30, r: 50, w: 0, h: 0 };
  const bounds = { x: 0, y: 0, w: 100, h: 64 };
  expect(placeLabels([selected], 2, [obstacle], bounds).get("selected")).toBeNull();
  const label = placeLabels([selected], 2, [obstacle], bounds, 0, "selected").get("selected");
  expect(label).toBeTruthy();
  expect((label?.x ?? -1) + selected.w).toBeLessThanOrEqual(bounds.w);
});

test("стрелки: ближайший сосед в направлении нажатия", () => {
  const pos = new Map([
    ["c", { x: 0, y: 0 }],
    ["r", { x: 10, y: 1 }],
    ["l", { x: -10, y: 0 }],
    ["u", { x: 0, y: -10 }],
  ]);
  const nb = new Set(["r", "l", "u"]);
  expect(arrowNeighbour("c", nb, pos, "ArrowRight")).toBe("r");
  expect(arrowNeighbour("c", nb, pos, "ArrowUp")).toBe("u");
  expect(arrowNeighbour("c", nb, pos, "ArrowDown")).toBeNull();
  expect(arrowNeighbour("c", new Set(), pos, "ArrowUp")).toBeNull();
});

test("подпись не выходит за край холста: у правого края ставится слева", () => {
  const placed = placeLabels([{ id: "e", x: 95, y: 50, r: 3, w: 40, h: 12 }], 2, [], {
    x: 0,
    y: 0,
    w: 100,
    h: 100,
  });
  expect(placed.get("e")?.side).toBe("left");
});
