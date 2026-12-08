// Холст карты на force-graph (canvas 2D, d3-force). Модуль грузится лениво и не входит в первую загрузку.
import ForceGraph from "force-graph";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { MapColors } from "./colors";
import { fillPositions, placeMap, restLength } from "./layout";
import {
  ATOM_LABEL_ZOOM,
  labelOrder,
  type MapModel,
  type MapNode,
  placeLabels,
  visibleLabels,
} from "./model";
import { clip, LABEL_DEFAULT } from "./prefs";
import type { Camera2D, MapView } from "./view";

type N = MapNode & { x?: number; y?: number; vx?: number; vy?: number; fx?: number; fy?: number };
type L = { source: string | N; target: string | N; rel: string; rest?: number };

export interface MapCanvasApi {
  view: () => MapView;
  fit: () => void;
  focus: (id: string) => void;
  positions: (ids: string[]) => Map<string, { x: number; y: number }>;
  screen: (id: string) => { x: number; y: number } | null;
}

export interface MapCanvasProps {
  initialCamera?: Camera2D;
  model: MapModel;
  selected: string | null;
  dim: Set<string>;
  /** Nodes outside the author scope: kept in the layout, neither drawn nor picked, with their links. */
  hidden?: Set<string>;
  /** Highlighted named group: visible members and the keys (linkKey) of the real links among them. */
  group?: { members: ReadonlySet<string>; links: ReadonlySet<string> };
  colors: MapColors;
  reducedMotion: boolean;
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;
  onHover?: (id: string | null) => void;
  /** Предел длины подписи, знаков (настройка); полное название — в карточке атома. */
  labelMax?: number;
}

const idOf = (x: string | N) => (typeof x === "string" ? x : x.id);
const groupKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const MIN_ZOOM = 0.3;
// At overview scale the smallest point still spans two CSS pixels. Apply the
// same floor to glyphs, hit areas and label clearance in graph coordinates.
const paintRadius = (r: number, scale: number) => r * Math.max(1, 0.4 / scale);

const MapCanvas = forwardRef<MapCanvasApi, MapCanvasProps>(function MapCanvas(props, ref) {
  const box = useRef<HTMLDivElement>(null);
  const fg = useRef<ForceGraph<N, L> | null>(null);
  const live = useRef(props);
  live.current = props;
  const nodes = useRef(new Map<string, N>());
  const flashes = useRef(new Map<string, number>());
  const needFit = useRef(true);
  const fit = useRef({ zoom: props.initialCamera?.fitZoom ?? 0, at: 0 });
  const touched = useRef(false);
  const pendingCamera = useRef(props.initialCamera);

  // один экземпляр force-graph на окно
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const g = new ForceGraph<N, L>(el);
    fg.current = g;
    const saved = live.current.initialCamera;
    pendingCamera.current = saved;
    if (saved) {
      needFit.current = false;
      touched.current = true;
      g.width(el.clientWidth).height(el.clientHeight);
      // The library applies its own starting zoom when graphData attaches.
      // Restore once that graph has coordinates, before painting its first frame.
      g.onRenderFramePre(() => {
        if (g.graphData().nodes[0]?.x == null) return;
        g.minZoom(saved.minZoom).zoom(saved.zoom).centerAt(saved.center.x, saved.center.y);
        pendingCamera.current = undefined;
        g.onRenderFramePre(() => {});
      });
    }
    let lastClick = { id: "", at: 0 };
    let lastBg = 0;
    g.backgroundColor("rgba(0,0,0,0)")
      .nodeId("id")
      .nodeLabel((n) => {
        const label = document.createElement("span");
        label.textContent = n.label;
        return label;
      })
      .nodeRelSize(1)
      .nodeVal((n) => n.r * n.r)
      .linkSource("source")
      .linkTarget("target")
      .cooldownTime(1600)
      .d3VelocityDecay(0.35)
      .minZoom(MIN_ZOOM)
      .maxZoom(8)
      .nodeCanvasObject((n, ctx, scale) => drawNode(n, ctx, scale, live.current, flashes.current))
      .nodeVisibility((n) => !live.current.hidden?.has(n.id))
      .linkVisibility((l) => {
        const hidden = live.current.hidden;
        return !hidden?.has(idOf(l.source)) && !hidden?.has(idOf(l.target));
      })
      .nodePointerAreaPaint((n, color, ctx, scale) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(n.x ?? 0, n.y ?? 0, paintRadius(n.r + 4, scale), 0, Math.PI * 2);
        ctx.fill();
      })
      .linkColor((l) => {
        const p = live.current;
        const s = idOf(l.source);
        const t = idOf(l.target);
        if (p.dim.has(s) || p.dim.has(t)) return withAlpha(p.colors.muted, 0.08);
        if (p.group?.links.has(groupKey(s, t))) return withAlpha(p.colors.focus, 0.9);
        if (p.selected && (s === p.selected || t === p.selected)) return withAlpha(p.colors.ink, 0.75);
        return withAlpha(p.colors.muted, p.selected ? 0.18 : 0.38);
      })
      .linkWidth((l) => {
        const p = live.current;
        if (p.group?.links.has(groupKey(idOf(l.source), idOf(l.target)))) return 2;
        return p.selected && (idOf(l.source) === p.selected || idOf(l.target) === p.selected) ? 1.6 : 0.8;
      })
      .onNodeClick((n) => {
        const now = performance.now();
        if (lastClick.id === n.id && now - lastClick.at < 320) live.current.onOpen(n.id);
        else live.current.onSelect(n.id);
        lastClick = { id: n.id, at: now };
      })
      .onNodeHover((n) => {
        el.style.cursor = n ? "pointer" : "grab";
        live.current.onHover?.(n?.id ?? null);
      })
      .onBackgroundClick(() => {
        const now = performance.now();
        if (now - lastBg < 320) fitCapped(g, live.current.reducedMotion, fit.current);
        else live.current.onSelect(null);
        lastBg = now;
      })
      .onZoom((t) => {
        // зум от колеса или перетаскивания фона — карта «тронуто»
        if (t && performance.now() - fit.current.at > 600) touched.current = true;
      })
      .onNodeDragEnd((n) => {
        n.fx = undefined;
        n.fy = undefined;
      })
      .onRenderFramePost((ctx, scale) =>
        drawLabels(ctx, scale, live.current, nodes.current, fit.current.zoom),
      )
      .onEngineStop(() => {
        // вписываем, когда укладка остыла, — один раз на новые данные
        // вписываем на каждой остановке, пока карту не трогали руками
        if (needFit.current || !touched.current) {
          needFit.current = false;
          fitCapped(g, live.current.reducedMotion, fit.current);
        }
      });
    // Placement comes from placeMap. The simulation keeps only link springs
    // at the placed lengths: the map rests as placed, a dragged or new record
    // moves only its own links.
    g.d3Force("charge", null).d3Force("center", null);
    const link = g.d3Force("link") as unknown as { distance?: (f: (l: L) => number) => void } | undefined;
    link?.distance?.((l) => l.rest ?? restLength());
    let resizeT: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = el;
      if (g.width() === width && g.height() === height) return;
      // force-graph derives its resize offset from the integral backing store.
      // Keep the user's world centre across resizes on fractional-DPR displays.
      const center = touched.current ? g.centerAt() : null;
      g.width(width).height(height);
      if (center) g.centerAt(center.x, center.y);
      // пока карту не трогали руками, после смены размера вписываем заново
      clearTimeout(resizeT);
      if (!touched.current) resizeT = setTimeout(() => fitCapped(g, true, fit.current), 60);
    });
    ro.observe(el);
    return () => {
      clearTimeout(resizeT);
      ro.disconnect();
      g._destructor();
      fg.current = null;
    };
  }, []);

  // данные: позиции сохраняются по id, карта не перестраивается целиком;
  // атомы, появившиеся в уже уложенной карте, встают рядом с соседом и вспыхивают
  useEffect(() => {
    const g = fg.current;
    if (!g) return;
    const prev = nodes.current;
    const next = new Map<string, N>();
    for (const s of props.model.nodes) next.set(s.id, Object.assign(prev.get(s.id) ?? {}, s));
    const added = prev.size ? [...next.keys()].filter((k) => !prev.has(k)) : [];
    const incremental = prev.size > 0 && added.length > 0 && added.length <= 3;
    for (const id of incremental ? added : []) {
      const nb = [...(props.model.neighbours.get(id) ?? [])]
        .map((k) => prev.get(k))
        .find((m) => m?.x != null);
      const n = next.get(id);
      if (n && nb) {
        n.x = (nb.x ?? 0) + 12;
        n.y = (nb.y ?? 0) + 12;
      }
    }
    // Records that already have a place keep it; the rest take the placement
    // computed from the displayed links. A placed map needs no simulation.
    if (!incremental && [...next.values()].some((n) => n.x == null))
      fillPositions(next.values(), placeMap(props.model), 2);
    nodes.current = next;
    if (!incremental) g.warmupTicks(0).cooldownTicks(0);
    else if (props.reducedMotion) g.warmupTicks(300).cooldownTicks(0);
    else g.warmupTicks(0).cooldownTicks(Number.POSITIVE_INFINITY);
    g.graphData({
      nodes: [...next.values()],
      links: props.model.links.map((l) => ({
        ...l,
        rest: restLength(next.get(l.source), next.get(l.target)),
      })),
    });
    if (incremental) {
      // укладывается только новый атом: остальные на миг закреплены
      const pinned = [...next.values()].filter((m) => !added.includes(m.id) && m.fx == null);
      for (const m of pinned) {
        m.fx = m.x;
        m.fy = m.y;
      }
      const t = setTimeout(() => {
        for (const m of pinned) {
          m.fx = undefined;
          m.fy = undefined;
        }
      }, 900);
      if (!props.reducedMotion) {
        const now = performance.now();
        for (const id of added) flashes.current.set(id, now);
        g.autoPauseRedraw(false);
        setTimeout(() => {
          for (const id of added) flashes.current.delete(id);
          g.autoPauseRedraw(true);
        }, 700);
      }
      return () => clearTimeout(t);
    }
    if (added.length || (!prev.size && !live.current.initialCamera)) {
      const t = setTimeout(
        () => fitCapped(g, props.reducedMotion, fit.current),
        props.reducedMotion ? 0 : 900,
      );
      return () => clearTimeout(t);
    }
  }, [props.model, props.reducedMotion]);

  // выбор, приглушение, цвета — только перерисовка (холст читает их из live.current)
  // biome-ignore lint/correctness/useExhaustiveDependencies: зависимости — триггер перерисовки, внутри они не читаются
  useEffect(() => {
    fg.current?.autoPauseRedraw(false);
    const t = setTimeout(() => fg.current?.autoPauseRedraw(true), 50);
    return () => clearTimeout(t);
  }, [props.selected, props.dim, props.hidden, props.group, props.colors]);

  useImperativeHandle(ref, () => ({
    view() {
      const g = fg.current;
      if (pendingCamera.current) return { mode: "2d", camera: pendingCamera.current };
      return {
        mode: "2d",
        camera: g
          ? { center: g.centerAt(), zoom: g.zoom(), minZoom: g.minZoom(), fitZoom: fit.current.zoom }
          : undefined,
      };
    },
    fit() {
      if (fg.current) fitCapped(fg.current, live.current.reducedMotion, fit.current);
    },
    focus(id) {
      const n = nodes.current.get(id);
      if (n?.x != null && n.y != null) fg.current?.centerAt(n.x, n.y, live.current.reducedMotion ? 0 : 300);
    },
    positions(ids) {
      const points = new Map<string, { x: number; y: number }>();
      for (const id of ids) {
        const n = nodes.current.get(id);
        if (n) points.set(id, { x: n.x ?? 0, y: n.y ?? 0 });
      }
      return points;
    },
    screen(id) {
      const n = nodes.current.get(id);
      const g = fg.current;
      if (!n || !g || n.x == null || n.y == null) return null;
      const p = g.graph2ScreenCoords(n.x, n.y);
      const r = box.current?.getBoundingClientRect();
      return r ? { x: r.left + p.x, y: r.top + p.y } : null;
    },
  }));

  return <div ref={box} className="memory-map__canvas" />;
});

export default MapCanvas;

/** Вписать карту с полями под заголовок и легенду; маленькую базу не раздувать сильнее 1.6×. */
function fitCapped(g: ForceGraph<N, L>, reduced: boolean, fit: { at: number; zoom: number }) {
  const bounds = g.getGraphBbox((n) => Number.isFinite(n.x) && Number.isFinite(n.y));
  const width = g.width();
  const height = g.height();
  if (!bounds || !width || !height) return;
  const { x, y } = bounds;
  const padding = Math.min(96, Math.min(width, height) * 0.15);
  const zoom = Math.min(1.6, (width - 2 * padding) / (x[1] - x[0]), (height - 2 * padding) / (y[1] - y[0]));
  const ms = reduced ? 0 : 400;
  fit.at = performance.now();
  fit.zoom = zoom;
  g.minZoom(Math.min(MIN_ZOOM, zoom))
    .centerAt((x[0] + x[1]) / 2, (y[0] + y[1]) / 2, ms)
    .zoom(zoom, ms);
}

function withAlpha(color: string, a: number) {
  return `color-mix(in oklab, ${color} ${Math.round(a * 100)}%, transparent)`;
}

function drawNode(
  n: N,
  ctx: CanvasRenderingContext2D,
  scale: number,
  p: MapCanvasProps,
  flashes: Map<string, number>,
) {
  const x = n.x ?? 0;
  const y = n.y ?? 0;
  const sel = p.selected === n.id;
  const near = p.selected ? p.model.neighbours.get(p.selected)?.has(n.id) : false;
  const faded = p.dim.has(n.id) || (p.selected && !sel && !near);
  const r = sel ? n.r * 1.35 : n.r;
  ctx.globalAlpha = p.dim.has(n.id) ? 0.18 : faded ? 0.45 : 1;
  ctx.fillStyle = p.colors.fam[n.family];
  ctx.beginPath();
  ctx.arc(x, y, paintRadius(r, scale), 0, Math.PI * 2);
  ctx.fill();
  const lw = 1.2 / scale;
  if (n.object) {
    ctx.strokeStyle = withAlpha(p.colors.ink, 0.5);
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.arc(x, y, paintRadius(r + 2.5, scale), 0, Math.PI * 2);
    ctx.stroke();
  }
  if (n.pending) {
    ctx.strokeStyle = p.colors.ink;
    ctx.lineWidth = lw;
    ctx.setLineDash([2 / scale, 2 / scale]);
    ctx.beginPath();
    ctx.arc(x, y, paintRadius(r + (n.object ? 5 : 3), scale), 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (p.group?.members.has(n.id)) {
    // group member: an accent ring outside the selection ring, the fill keeps its family colour
    ctx.globalAlpha = 1;
    ctx.strokeStyle = p.colors.focus;
    ctx.lineWidth = 2.4 / scale;
    ctx.beginPath();
    ctx.arc(x, y, paintRadius(r + 7, scale), 0, Math.PI * 2);
    ctx.stroke();
  }
  if (sel) {
    ctx.strokeStyle = p.colors.ink;
    ctx.lineWidth = 2 / scale;
    ctx.beginPath();
    ctx.arc(x, y, paintRadius(r + 4, scale), 0, Math.PI * 2);
    ctx.stroke();
  }
  const f = flashes.get(n.id);
  if (f != null) {
    const t = Math.min(1, (performance.now() - f) / 600);
    ctx.globalAlpha = 1 - t;
    ctx.strokeStyle = p.colors.fam[n.family];
    ctx.lineWidth = 2 / scale;
    ctx.beginPath();
    ctx.arc(x, y, paintRadius(r + 14 * t, scale), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawLabels(
  ctx: CanvasRenderingContext2D,
  scale: number,
  p: MapCanvasProps,
  nodes: Map<string, N>,
  fitZoom: number,
) {
  const visible = visibleLabels(p.model, p.selected, scale, fitZoom);
  if (!visible.size) return;
  const m = ctx.getTransform().inverse();
  const a = m.transformPoint({ x: 0, y: 0 });
  const b = m.transformPoint({ x: ctx.canvas.width, y: ctx.canvas.height });
  for (const id of visible) {
    const n = nodes.get(id);
    if (
      !n ||
      n.x == null ||
      n.y == null ||
      n.x < a.x ||
      n.x > b.x ||
      n.y < a.y ||
      n.y > b.y ||
      p.dim.has(id) ||
      p.hidden?.has(id)
    )
      visible.delete(id);
  }
  if (!visible.size) return;
  const size = 12 / scale;
  ctx.font = `500 ${size}px ${p.colors.font}`;
  ctx.textBaseline = "middle";
  const order = labelOrder(p.model, p.selected, visible);
  const pad = 3 / scale;
  const h = size + 2 * pad;
  const items = order.flatMap((s) => {
    const n = nodes.get(s.id);
    if (!n || n.x == null || n.y == null) return [];
    const text = clip(s.label, p.labelMax ?? LABEL_DEFAULT);
    return [
      {
        id: s.id,
        text,
        x: n.x,
        y: n.y,
        r: paintRadius(n.r, scale) + 2 / scale,
        w: ctx.measureText(text).width + 2 * pad,
        h,
      },
    ];
  });
  const closeZoom = scale >= ATOM_LABEL_ZOOM;
  const obstacles = [...nodes.values()]
    .filter(
      (n) =>
        (n.object || closeZoom) &&
        n.x != null &&
        n.y != null &&
        n.x >= a.x &&
        n.x <= b.x &&
        n.y >= a.y &&
        n.y <= b.y,
    )
    .map((n) => ({ id: n.id, x: n.x ?? 0, y: n.y ?? 0, r: paintRadius(n.r, scale), w: 0, h: 0 }));
  const bounds = { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  const placed = placeLabels(
    items,
    3 / scale,
    obstacles,
    bounds,
    closeZoom ? 32 / scale : 0,
    p.selected ?? p.model.center,
  );
  for (const it of items) {
    const b = placed.get(it.id);
    if (!b) continue;
    ctx.fillStyle = withAlpha(p.colors.bg, 0.72);
    ctx.beginPath();
    ctx.roundRect(b.x, b.y, b.w, b.h, 3 / scale);
    ctx.fill();
    ctx.fillStyle = it.id === p.selected ? p.colors.ink : withAlpha(p.colors.ink, 0.86);
    ctx.fillText(it.text, b.x + pad, b.y + b.h / 2);
  }
}
