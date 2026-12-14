// Painting of the 2D memory map in batches: one fill per family and opacity, rings only for the few records that
// need one. force-graph fills every record separately; at 10 000 records that kept a moving map at 13.7 fps
// (benchmark, CI run 47935426708).
import type { Family, MapModel, MapNode } from "./model";
import { type Shape, shapeOf, traceShape } from "./shapes";

export type PaintedNode = MapNode & { x?: number; y?: number };
export type PaintContext = Pick<
  CanvasRenderingContext2D,
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "closePath"
  | "arc"
  | "fill"
  | "stroke"
  | "setLineDash"
  | "fillStyle"
  | "strokeStyle"
  | "lineWidth"
  | "globalAlpha"
>;
export interface PaintState {
  model: Pick<MapModel, "neighbours">;
  selected: string | null;
  dim: ReadonlySet<string>;
  hidden?: ReadonlySet<string>;
  group?: { members: ReadonlySet<string> };
  colors: { ink: string; focus: string; fam: Record<Family, string> };
  /** Node shape by crystal id (a map of every crystal); absent — circles. */
  shapes?: ReadonlyMap<string, Shape>;
}
/** The visible part of the graph, graph units. */
export interface ViewBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** At overview scale the smallest point still spans two CSS pixels; glyphs, hit areas and labels share the floor. */
export const paintRadius = (r: number, scale: number) => r * Math.max(1, 0.4 / scale);
/** Room around a record for its rings and the flash of a new record, CSS pixels. */
const RING_ROOM = 16;
const TAU = Math.PI * 2;

export function paintNodes(
  ctx: PaintContext,
  nodes: Iterable<PaintedNode>,
  scale: number,
  s: PaintState,
  view: ViewBox,
  flashes: ReadonlyMap<string, number>,
  now: number,
) {
  const near = s.selected ? s.model.neighbours.get(s.selected) : undefined;
  const batches = new Map<string, { family: Family; alpha: number; shape: Shape; dots: number[] }>();
  const rings: { n: PaintedNode; x: number; y: number; r: number; alpha: number }[] = [];
  const room = RING_ROOM / scale;
  for (const n of nodes) {
    const { x, y } = n;
    if (x == null || y == null || s.hidden?.has(n.id)) continue;
    const selected = n.id === s.selected;
    const r = selected ? n.r * 1.35 : n.r;
    const reach = paintRadius(r, scale) + room;
    if (x + reach < view.x0 || x - reach > view.x1 || y + reach < view.y0 || y - reach > view.y1) continue;
    const alpha = s.dim.has(n.id) ? 0.18 : s.selected && !selected && !near?.has(n.id) ? 0.45 : 1;
    const shape = shapeOf(n, s.shapes);
    const key = `${n.family}|${alpha}|${shape}`;
    let batch = batches.get(key);
    if (!batch) {
      batch = { family: n.family, alpha, shape, dots: [] };
      batches.set(key, batch);
    }
    batch.dots.push(x, y, paintRadius(r, scale));
    if (n.pending || selected || s.group?.members.has(n.id) || flashes.has(n.id))
      rings.push({ n, x, y, r, alpha });
  }
  for (const { family, alpha, shape, dots } of batches.values()) {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = s.colors.fam[family];
    ctx.beginPath();
    for (let i = 0; i < dots.length; i += 3) {
      const x = dots[i] ?? 0;
      const y = dots[i + 1] ?? 0;
      const r = dots[i + 2] ?? 0;
      if (shape !== "circle") {
        traceShape(ctx, shape, x, y, r);
        continue;
      }
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }
  for (const { n, x, y, r, alpha } of rings) {
    ctx.globalAlpha = alpha;
    if (n.pending) {
      ctx.strokeStyle = s.colors.ink;
      ctx.lineWidth = 1.2 / scale;
      ctx.setLineDash([2 / scale, 2 / scale]);
      ctx.beginPath();
      ctx.arc(x, y, paintRadius(r + 3, scale), 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (s.group?.members.has(n.id)) {
      // group member: an accent ring outside the selection ring, the fill keeps its family colour
      ctx.globalAlpha = 1;
      ctx.strokeStyle = s.colors.focus;
      ctx.lineWidth = 2.4 / scale;
      ctx.beginPath();
      ctx.arc(x, y, paintRadius(r + 7, scale), 0, TAU);
      ctx.stroke();
    }
    if (n.id === s.selected) {
      ctx.strokeStyle = s.colors.ink;
      ctx.lineWidth = 2 / scale;
      ctx.beginPath();
      ctx.arc(x, y, paintRadius(r + 4, scale), 0, TAU);
      ctx.stroke();
    }
    const flash = flashes.get(n.id);
    if (flash != null) {
      const t = Math.min(1, (now - flash) / 600);
      ctx.globalAlpha = 1 - t;
      ctx.strokeStyle = s.colors.fam[n.family];
      ctx.lineWidth = 2 / scale;
      ctx.beginPath();
      ctx.arc(x, y, paintRadius(r + 14 * t, scale), 0, TAU);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}
