// Crystals on the memory map (Figma K-09): with «Все кристаллы» chosen, a record's crystal is told by the shape of its
// node — the main crystal keeps circles, the others take a diamond, a square, a triangle, a hexagon, a triangle down,
// a pentagon, a spark and a cross. The fill still tells the family and a dashed ring still means «on review». More
// crystals than shapes: the first ones keep a shape each and the rest share the last, and the legend says how many.
import type { MapNode } from "./model";

export type Shape =
  | "circle"
  | "diamond"
  | "square"
  | "triangle"
  | "hexagon"
  | "down"
  | "pentagon"
  | "spark"
  | "cross";
export const SHAPES: readonly Shape[] = [
  "circle",
  "diamond",
  "square",
  "triangle",
  "hexagon",
  "down",
  "pentagon",
  "spark",
  "cross",
];
/** Crystals that get a shape each; past it the last shape is shared. */
export const MAX_SHAPES = SHAPES.length;

export interface ShapePlan {
  /** Crystal id → shape; a crystal not in the map is drawn as a circle. */
  shapes: ReadonlyMap<string, Shape>;
  /** Legend rows in the order of the switcher; others — the number of crystals sharing the last row. */
  legend: (visible?: ReadonlySet<string>) => { shape: Shape; name: string; others?: number }[];
}

/** Shapes for crystals already in the switcher's order (main first). */
export function crystalShapes(crystals: readonly { id: string; name: string; main: boolean }[]): ShapePlan {
  const main = crystals.find((c) => c.main);
  // the main crystal keeps circles wherever the switcher puts it
  const ordered = main ? [main, ...crystals.filter((c) => c !== main)] : [...crystals];
  const shapes = new Map<string, Shape>();
  const rows = ordered.map(({ id, name }, i) => {
    const shape = SHAPES[Math.min(i, MAX_SHAPES - 1)] ?? "circle";
    shapes.set(id, shape);
    return { id, shape, name };
  });
  // Filtering the map never changes a marker. Count only the visible crystals sharing the last shape.
  const legend: ShapePlan["legend"] = (visible) => {
    const shown = visible ? rows.filter((row) => visible.has(row.id)) : rows;
    const shared = shown.filter((row) => row.shape === "cross").length;
    const single = shared > 1 ? shown.slice(0, -shared) : shown;
    const names: ReturnType<ShapePlan["legend"]> = single.map(({ shape, name }) => ({ shape, name }));
    if (shared > 1) names.push({ shape: "cross", name: "", others: shared });
    return names;
  };
  return { shapes, legend };
}

export const shapeOf = (n: Pick<MapNode, "crystal">, shapes?: ReadonlyMap<string, Shape>): Shape =>
  (n.crystal && shapes?.get(n.crystal)) || "circle";

type Path = { moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; closePath(): void };

/** Add one node outline to the current path. A diamond spans the circle's box; a square is a little smaller. */
export function traceShape(ctx: Path, shape: Exclude<Shape, "circle">, x: number, y: number, r: number) {
  if (shape === "diamond") {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
  } else if (shape === "square") {
    const h = r * 0.82;
    ctx.moveTo(x - h, y - h);
    ctx.lineTo(x + h, y - h);
    ctx.lineTo(x + h, y + h);
    ctx.lineTo(x - h, y + h);
  } else if (shape === "triangle") {
    const h = r * 1.1;
    ctx.moveTo(x, y - h);
    ctx.lineTo(x + h * 0.94, y + h * 0.62);
    ctx.lineTo(x - h * 0.94, y + h * 0.62);
  } else if (shape === "down") {
    const h = r * 1.1;
    ctx.moveTo(x, y + h);
    ctx.lineTo(x + h * 0.94, y - h * 0.62);
    ctx.lineTo(x - h * 0.94, y - h * 0.62);
  } else if (shape === "cross") {
    const a = r * 0.9;
    const b = r * 0.34;
    const pts = [
      [-b, -a],
      [b, -a],
      [b, -b],
      [a, -b],
      [a, b],
      [b, b],
      [b, a],
      [-b, a],
      [-b, b],
      [-a, b],
      [-a, -b],
      [-b, -b],
    ];
    pts.forEach(([dx, dy], i) => {
      if (i === 0) ctx.moveTo(x + (dx ?? 0), y + (dy ?? 0));
      else ctx.lineTo(x + (dx ?? 0), y + (dy ?? 0));
    });
  } else {
    // a hexagon, a pentagon and a spark: points around the centre (the spark alternates an inner radius)
    const n = shape === "hexagon" ? 6 : shape === "pentagon" ? 5 : 10;
    const start = shape === "hexagon" ? 0 : -Math.PI / 2;
    for (let i = 0; i < n; i++) {
      const a = start + ((Math.PI * 2) / n) * i;
      const rr = shape === "spark" ? (i % 2 ? r * 0.5 : r * 1.15) : shape === "pentagon" ? r * 1.05 : r;
      const px = x + rr * Math.cos(a);
      const py = y + rr * Math.sin(a);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
  }
  ctx.closePath();
}
