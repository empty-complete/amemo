import type { components } from "../../api/schema";
import base from "../../mocks/fixtures/graph-base.json";
import {
  ATOM_LABEL_ZOOM,
  arrowNeighbour,
  buildMap,
  labelCandidates,
  labelCount,
  labelOrder,
  nodeRadius,
  POINT_RADIUS,
  placeLabels,
  visibleLabels,
} from "./model";
import { paintRadius } from "./paint";

const E3 = "atm:0193b7c2-5e1a-7d40-9f2e-000000000003";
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

test("one size rule for every record: distinct neighbours over any link, objects included", () => {
  const hub = atom("atm:hub");
  const twin = atom("atm:twin");
  const object = { ...atom("ent:object"), family: "object" as const, degree: 0 };
  const lonelyObject = { ...atom("ent:lonely"), family: "object" as const, degree: 12 };
  const alone = atom("atm:alone");
  const leaves = Array.from({ length: 8 }, (_, i) => atom(`atm:leaf-${i}`));
  const graph: Graph = {
    ref: null,
    truncated: false,
    total: 13,
    nodes: [hub, twin, object, lonelyObject, alone, ...leaves],
    edges: [
      ...leaves.map((leaf) => edge(leaf.ref, hub.ref, "about")),
      ...leaves.map((leaf) => edge(leaf.ref, hub.ref, "refines")), // the same neighbour twice counts once
      ...leaves.slice(0, 4).map((leaf) => edge(leaf.ref, object.ref, "about")),
      ...leaves.slice(0, 4).map((leaf) => edge(twin.ref, leaf.ref, "see_also")),
    ],
  };
  const map = buildMap(graph);
  const r = (ref: string) => map.byId.get(ref)?.r ?? Number.NaN;
  expect(r(alone.ref)).toBe(POINT_RADIUS);
  expect(r(lonelyObject.ref)).toBe(POINT_RADIUS); // an object without links is a dot, whatever its stored degree
  expect(r(hub.ref)).toBeCloseTo(nodeRadius(8));
  expect(r(object.ref)).toBeCloseTo(nodeRadius(4));
  expect(r(twin.ref)).toBe(r(object.ref)); // an atom and an object with as many neighbours are the same size
  expect(r(hub.ref)).toBeGreaterThan(r(object.ref));
});

test("node radius grows sublinearly from a dot and stops at four dots", () => {
  expect(nodeRadius(0)).toBe(POINT_RADIUS);
  expect(nodeRadius(3) - nodeRadius(0)).toBeGreaterThan(nodeRadius(6) - nodeRadius(3));
  for (let n = 0; n < 200; n++) expect(nodeRadius(n + 1)).toBeGreaterThanOrEqual(nodeRadius(n));
  expect(nodeRadius(1000)).toBe(4 * POINT_RADIUS);
});

test("a bounded view ignores missing endpoints and collapses duplicate records and triples", () => {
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
  expect(s.byId.get(a.ref)?.r).toBeCloseTo(nodeRadius(3)); // b, c and the object, over any link
  expect(s.byId.get(object.ref)?.r).toBeCloseTo(nodeRadius(1));
  expect(s.neighbours.get(a.ref)).toEqual(new Set([b.ref, c.ref, object.ref]));
  expect(s.total).toBe(80);
});

test("a record is as large as the number of its neighbours", () => {
  const s = model();
  expect(s.byId.get(E3)?.r).toBeCloseTo(nodeRadius(s.neighbours.get(E3)?.size ?? 0));
  expect(s.neighbours.get(A3)?.has(E3)).toBe(true);
  expect(s.total).toBe(31);
});

test("the full overview names the largest five points on desktop and three on a phone, plus focus", () => {
  const graph = { ...model(), center: null };
  const hubs = [...graph.hubs.keys()];
  expect([...visibleLabels(graph, null, 0.1, 0, labelCount(1024))]).toEqual(hubs.slice(0, 5));
  expect([...visibleLabels(graph, null, 0.1, 0, labelCount(390))]).toEqual(hubs.slice(0, 3));
  expect(visibleLabels(graph, A3, 0.1)).toEqual(new Set([A3, ...hubs.slice(0, 5)]));
  expect(visibleLabels({ ...graph, center: A3 }, null, 0.1)).toContain(A3);
  expect(visibleLabels(graph, null, 3).has(A3)).toBe(true);
});

test("a dense fitted map stays quiet at a high-resolution viewport's actual fit scale", () => {
  const sample = base as Graph;
  const graph = buildMap(sample);
  const full = buildMap({
    ...sample,
    nodes: [...sample.nodes, ...Array.from({ length: 150 }, (_, i) => atom(`atm:extra${i}`))],
  });
  const top = [...full.hubs.keys()].slice(0, 5);
  expect([...visibleLabels(full, null, 0.78, 0.78)]).toEqual(top);
  expect(visibleLabels(full, A3, 0.78, 0.78)).toEqual(new Set([A3, ...top]));
  expect(visibleLabels(full, null, 1.5, 0.78).size).toBe(12);
  expect(visibleLabels(graph, null, 1.5, 1.5)).toContain(E3);
});

test("labels start with the twelve largest radii, tied by id regardless of stored degree", () => {
  const nodes = [..."mlkjihgfedcba"].map((id) => ({ ...atom(id), degree: 2 }));
  nodes.unshift({ ...atom("p"), family: "object", degree: 0 });
  nodes.push({ ...atom("n"), family: "source", degree: 3 });
  const graph = buildMap({
    ref: null,
    nodes,
    edges: [edge("l", "m", "about")],
    total: nodes.length,
    truncated: false,
  });
  const best = [..."lmabcdefghij"];
  expect([...visibleLabels(graph, null, 0.6)]).toEqual(best);
  expect([...labelCandidates(graph, 1)]).toEqual(best);
  const close = visibleLabels(graph, null, ATOM_LABEL_ZOOM);
  expect(close.size).toBe(nodes.length);
  expect([...labelCandidates(graph, ATOM_LABEL_ZOOM)]).toEqual([...close]);
  const order = labelOrder(graph, null, close).map((n) => n.id);
  expect(order.slice(0, 12)).toEqual(best);
  const centred = { ...graph, center: "p" };
  const focused = labelOrder(centred, "l", visibleLabels(centred, "l"));
  expect(focused.map((n) => n.id)).toEqual(["l", "p", ...best.slice(1)]);
});

test("a crowded cluster keeps its largest names inside the canvas without covering another name", () => {
  const bounds = { x: 0, y: 0, w: 200, h: 180 };
  const items = [..."abcdef"].map((id, i) => ({
    id,
    keep: i < 5,
    x: 22,
    y: 90,
    r: 8,
    w: 145,
    h: 18,
  }));
  const dots = Array.from({ length: 10 }, (_, i) => ({
    id: `dot${i}`,
    x: 70,
    y: i * 18,
    r: 2,
    w: 0,
    h: 0,
  }));
  const placed = placeLabels(items, 3, dots, bounds);
  const boxes = [...placed.values()].filter((b) => b !== null);
  expect(boxes).toHaveLength(5);
  expect(placed.get("f")).toBeNull();
  for (const box of boxes) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.w).toBeLessThanOrEqual(bounds.w);
    for (const other of boxes) if (box !== other) expect(overlap(box, other)).toBe(false);
  }
});

test("a large point without free room is named where it covers the least, never a named point", () => {
  const strip = { x: 0, y: 0, w: 60, h: 16 };
  const hub = { id: "hub", x: 6, y: 8, r: 5, w: 40, h: 12, keep: true };
  const dot = { id: "dot", x: 24, y: 8, r: 2, w: 10, h: 12 };
  const pair = [dot, { ...dot, id: "extra", x: 40 }];
  expect(placeLabels([hub], 2, pair, strip).get("hub")?.side).toBe("right");
  expect(placeLabels([{ ...hub, keep: false }], 2, [dot], strip).get("hub")).toBeNull();
  expect(placeLabels([hub, { ...dot, keep: true }], 2, [dot], strip).get("hub")).toBeNull();
  // a covered point has no name of its own
  const both = placeLabels([hub, dot], 2, [dot], strip);
  expect(both.get("hub")?.side).toBe("right");
  expect(both.get("dot")).toBeNull();
  const selected = { ...hub, keep: false, selected: true };
  expect(placeLabels([selected], 2, pair, strip).get("hub")?.side).toBe("right");

  const middle = { ...hub, x: 50, y: 30 };
  const room = { x: 0, y: 24, w: 100, h: 12 };
  const right = [64, 74, 84].map((x) => ({ ...dot, id: `r${x}`, x, y: 30 }));
  const left = { ...dot, id: "left", x: 30, y: 30 };
  expect(placeLabels([middle], 2, [...right, left], room).get("hub")?.side).toBe("left");
  const rawRadius = nodeRadius(1);
  const enlarged = { ...left, rawRadius, r: paintRadius(rawRadius, 0.3) };
  expect(placeLabels([middle], 2, [...right.slice(1), enlarged], room).get("hub")?.side).toBe("left");
  const large = { ...left, rawRadius: nodeRadius(8), r: 5 };
  expect(placeLabels([middle], 2, [...right.slice(1), large], room).get("hub")?.side).toBe("right");
});

test("a name leaves its point only past other names, not past records", () => {
  const bounds = { x: 0, y: 0, w: 200, h: 400 };
  const far = { id: "far", x: 60, y: 30, r: 8, w: 195, h: 18, keep: true };
  const hub = { ...far, id: "hub", y: 200 };
  const dots = Array.from({ length: 40 }, (_, i) => ({ id: `d${i}`, x: 100, y: i * 10, r: 2, w: 0, h: 0 }));
  expect(placeLabels([far, hub], 3, dots, bounds).get("hub")?.y).toBe(211);
  const twin = { ...hub, id: "twin" };
  expect(placeLabels([hub, twin], 3, dots, bounds).get("twin")?.y).toBe(171);
});

test("on a map of two thousand records the five largest keep their names beside their points", () => {
  const bounds = { x: 0, y: 0, w: 1000, h: 650 };
  const dots = Array.from({ length: 2000 }, (_, i) => ({
    id: `d${i}`,
    x: 10 + (i % 50) * 20,
    y: 8 + Math.floor(i / 50) * 16,
    r: 2.6,
    w: 0,
    h: 0,
  }));
  const hubs = [
    [150, 100],
    [420, 110],
    [700, 320],
    [300, 480],
    [800, 560],
  ].map(([x = 0, y = 0], i) => ({ id: `hub${i}`, x, y, r: 10, w: 217, h: 18, keep: true }));
  const placed = placeLabels(hubs, 3, [...dots, ...hubs], bounds);
  const boxes = hubs.map((h) => placed.get(h.id)).filter((b) => b != null);
  expect(boxes).toHaveLength(5);
  for (const hub of hubs) {
    const box = placed.get(hub.id);
    if (!box) continue;
    expect(Math.abs(box.y + box.h / 2 - hub.y)).toBeLessThanOrEqual(22);
    for (const other of hubs) {
      if (other === hub) continue;
      expect(overlap(box, { x: other.x - other.r, y: other.y - other.r, w: 20, h: 20 })).toBe(false);
      expect(boxes.filter((b) => overlap(box, b))).toEqual([box]);
    }
  }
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

test("even the first label leaves an unlabelled point uncovered", () => {
  const selected = { id: "selected", x: 45, y: 30, r: 3, w: 30, h: 12 };
  const obstacle = { id: "other", x: 45, y: 30, r: 50, w: 0, h: 0 };
  const bounds = { x: 0, y: 0, w: 100, h: 64 };
  expect(placeLabels([selected], 2, [obstacle], bounds).get("selected")).toBeNull();
  const right = { ...obstacle, x: 65, r: 3 };
  expect(placeLabels([selected], 2, [right], bounds).get("selected")?.side).toBe("left");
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
