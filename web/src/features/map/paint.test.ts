import type { MapNode } from "./model";
import { type PaintContext, type PaintedNode, type PaintState, paintNodes } from "./paint";

class Recorder {
  fillStyle = "";
  strokeStyle = "";
  lineWidth = 1;
  globalAlpha = 1;
  arcs = 0;
  fills: string[] = [];
  strokes: string[] = [];
  beginPath() {}
  moveTo() {}
  lines = 0;
  lineTo() {
    this.lines++;
  }
  closePath() {}
  arc() {
    this.arcs++;
  }
  fill() {
    this.fills.push(`${this.fillStyle} ${this.globalAlpha}`);
  }
  stroke() {
    this.strokes.push(this.strokeStyle);
  }
  setLineDash() {}
}

const node = (
  id: string,
  family: MapNode["family"],
  x: number,
  y: number,
  extra: Partial<MapNode> = {},
): PaintedNode => ({
  id,
  label: id,
  kind: "note",
  family,
  status: "verified",
  pending: false,
  object: false,
  degree: 0,
  depth: 0,
  r: 2.6,
  x,
  y,
  ...extra,
});

const state = (over: Partial<PaintState> = {}): PaintState => ({
  model: { neighbours: new Map() },
  selected: null,
  dim: new Set(),
  colors: { ink: "ink", focus: "focus", fam: { source: "blue", work: "green", object: "amber" } },
  ...over,
});
const VIEW = { x0: 0, y0: 0, x1: 100, y1: 100 };
const paint = (nodes: PaintedNode[], s: PaintState) => {
  const ctx = new Recorder();
  paintNodes(ctx as unknown as PaintContext, nodes, 1, s, VIEW, new Map(), 0);
  return ctx;
};

test("one fill per family and opacity, whatever the number of records", () => {
  const families = ["source", "work", "object"] as const;
  const nodes = Array.from({ length: 900 }, (_, i) =>
    node(`n${i}`, families[i % 3] ?? "work", i % 100, (i * 7) % 100),
  );
  const ctx = paint(nodes, state());
  expect(ctx.arcs).toBe(900);
  expect(ctx.fills.sort()).toEqual(["amber 1", "blue 1", "green 1"]);
  expect(ctx.strokes).toEqual([]);
});

test("records outside the view and hidden records are not painted", () => {
  const nodes = [node("in", "work", 50, 50), node("out", "work", 400, 50), node("hidden", "work", 60, 60)];
  const ctx = paint(nodes, state({ hidden: new Set(["hidden"]) }));
  expect(ctx.arcs).toBe(1);
});

test("a selection fades records that are not its neighbours and rings the selected and the pending", () => {
  const nodes = [
    node("a", "work", 10, 10),
    node("b", "work", 20, 10),
    node("c", "work", 30, 10, { pending: true }),
  ];
  const ctx = paint(nodes, state({ selected: "a", model: { neighbours: new Map([["a", new Set(["b"])]]) } }));
  expect(ctx.fills.sort()).toEqual(["green 0.45", "green 1"]);
  expect(ctx.strokes).toEqual(["ink", "ink"]); // a's selection ring and c's pending ring
});

test("a map of every crystal draws each crystal's records with its shape, one fill per shape", () => {
  const nodes = [
    node("a", "work", 10, 10, { crystal: "main" }),
    node("b", "work", 20, 20, { crystal: "obsidian" }),
    node("c", "work", 30, 30, { crystal: "obsidian" }),
    node("d", "work", 40, 40, { crystal: "lab" }),
  ];
  const shapes = new Map([
    ["main", "circle" as const],
    ["obsidian", "diamond" as const],
    ["lab", "square" as const],
  ]);
  const ctx = paint(nodes, state({ shapes }));
  expect(ctx.arcs).toBe(1);
  expect(ctx.lines).toBe(3 + 3 + 3);
  expect(ctx.fills).toEqual(["green 1", "green 1", "green 1"]);
});
