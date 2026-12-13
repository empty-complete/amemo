// Crystals on the memory map (Figma K-09): with «Все кристаллы» chosen, a record's crystal is told by the shape of its
// node — the main crystal keeps circles, the others take a diamond, a square, a triangle and a hexagon. The fill still
// tells the family and a dashed ring still means «on review». More than five crystals: every crystal but the main one
// shares the diamond, and the legend says so.
import type { MapNode } from "./model";

export type Shape = "circle" | "diamond" | "square" | "triangle" | "hexagon";
export const SHAPES: readonly Shape[] = ["circle", "diamond", "square", "triangle", "hexagon"];
/** Crystals that get a shape each; past it the others share one. */
export const MAX_SHAPES = SHAPES.length;

export interface ShapePlan {
  /** Crystal id → shape; a crystal not in the map is drawn as a circle. */
  shapes: ReadonlyMap<string, Shape>;
  /** Legend rows in the order of the switcher; others — the number of crystals sharing the last row. */
  legend: { shape: Shape; name: string; others?: number }[];
}

/** Shapes for crystals already in the switcher's order (main first). */
export function crystalShapes(crystals: readonly { id: string; name: string; main: boolean }[]): ShapePlan {
  const shapes = new Map<string, Shape>();
  if (crystals.length <= MAX_SHAPES) {
    crystals.forEach((c, i) => {
      shapes.set(c.id, SHAPES[i] ?? "circle");
    });
    return {
      shapes,
      legend: crystals.map((c, i) => ({ shape: SHAPES[i] ?? "circle", name: c.name })),
    };
  }
  const main = crystals.find((c) => c.main) ?? crystals[0];
  const legend: ShapePlan["legend"] = [];
  for (const c of crystals) shapes.set(c.id, c.id === main?.id ? "circle" : "diamond");
  if (main) legend.push({ shape: "circle", name: main.name });
  legend.push({ shape: "diamond", name: "", others: crystals.length - (main ? 1 : 0) });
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
  } else {
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i;
      const px = x + r * Math.cos(a);
      const py = y + r * Math.sin(a);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
  }
  ctx.closePath();
}
