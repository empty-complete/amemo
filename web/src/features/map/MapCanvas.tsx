// Холст карты на force-graph (canvas 2D, d3-force). Модуль грузится лениво и не входит в первую загрузку.
import ForceGraph from "force-graph";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { MapColors } from "./colors";
import { fillPositions, placeMap, restLength } from "./layout";
import {
  ATOM_LABEL_ZOOM,
  type LabelItem,
  labelCount,
  labelOrder,
  type MapModel,
  type MapNode,
  placeLabels,
  visibleLabels,
} from "./model";
import { paintNodes, paintRadius, type ViewBox } from "./paint";
import { LivePhysics, recallPositions, rememberPositions } from "./physics";
import { clip, LABEL_DEFAULT } from "./prefs";
import type { Shape } from "./shapes";
import type { Camera2D, MapView } from "./view";

type N = MapNode & { x?: number; y?: number; vx?: number; vy?: number; fx?: number; fy?: number };
type L = { source: string | N; target: string | N; rel: string; rest?: number };

export interface MapCanvasApi {
  view: () => MapView;
  fit: () => void;
  focus: (id: string) => void;
  positions: (ids: string[]) => Map<string, { x: number; y: number }>;
  screen: (id: string) => { x: number; y: number } | null;
  world: (ids: string[]) => Map<string, { x: number; y: number; z: number }>;
  live: () => { running: boolean; scope: number };
}

export interface MapCanvasProps {
  initialCamera?: Camera2D;
  model: MapModel;
  /** Visible graph for labels, while the full graph keeps its coordinates. */
  labelModel: MapModel;
  selected: string | null;
  aboveCard?: boolean;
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
  /** Names this map for positions kept until reload (physics.ts). */
  sessionKey: string;
  /** Node shape by crystal id on a map of every crystal (shapes.ts). */
  shapes?: ReadonlyMap<string, Shape>;
}

const idOf = (x: string | N) => (typeof x === "string" ? x : x.id);
const groupKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const MIN_ZOOM = 0.3;

const MapCanvas = forwardRef<MapCanvasApi, MapCanvasProps>(function MapCanvas(props, ref) {
  const box = useRef<HTMLDivElement>(null);
  const fg = useRef<ForceGraph<N, L> | null>(null);
  const live = useRef(props);
  live.current = props;
  const nodes = useRef(new Map<string, N>());
  /** Records from small to large: larger ones are painted and hit on top of the small ones they overlap. */
  const order = useRef<N[]>([]);
  const flashes = useRef(new Map<string, number>());
  const needFit = useRef(true);
  const fit = useRef({ zoom: props.initialCamera?.fitZoom ?? 0, at: 0 });
  const touched = useRef(false);
  const pendingCamera = useRef(props.initialCamera);
  const linkStyle = useRef(linkStyles(props.colors));
  const physics = useRef<LivePhysics | null>(null);
  const relabel = useRef(true);

  // один экземпляр force-graph на окно
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const g = new ForceGraph<N, L>(el);
    fg.current = g;
    // Live physics (physics.ts) runs from the first drag event until the map settles. force-graph's own engine stays
    // idle on full loads (warmupTicks 0, cooldownTicks 0): the map opens at rest where placeMap put it.
    const engine = new LivePhysics({
      dims: 2,
      reducedMotion: () => live.current.reducedMotion,
      onStart: () => {
        // a new record's flash may still run the library's link-only engine: stop it, one engine moves records
        g.cooldownTicks(0).autoPauseRedraw(false);
      },
      onFrame: () => {},
      onSettle: (all) => {
        rememberPositions(`2d|${live.current.sessionKey}`, all);
        relabel.current = true;
        g.autoPauseRedraw(false);
      },
    });
    physics.current = engine;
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
    let labels: LabelOffset[] | undefined;
    let panEnd: ReturnType<typeof setTimeout> | undefined;
    let panning = false;
    const pressed = new Set<number>();
    // An animated fit ends a zoom on every frame. Measure once the camera stops.
    const rest = (wait: number) => {
      clearTimeout(panEnd);
      if (!panning) return;
      panEnd = setTimeout(() => {
        panning = false;
        relabel.current = true;
        g.autoPauseRedraw(false);
      }, wait);
    };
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
      // records are painted in batches after the links (paint.ts); force-graph only keeps their hit areas
      .nodeCanvasObject(() => {})
      // links are not pointer targets: the hover canvas skips one stroke per link
      .linkPointerAreaPaint(() => {})
      .nodeVisibility((n) => !live.current.hidden?.has(n.id))
      .linkVisibility((l) => {
        const hidden = live.current.hidden;
        return !hidden?.has(idOf(l.source)) && !hidden?.has(idOf(l.target));
      })
      .nodePointerAreaPaint(paintHitArea)
      .linkColor((l) => {
        const p = live.current;
        const style = linkStyle.current;
        const s = idOf(l.source);
        const t = idOf(l.target);
        if (p.group?.links.has(groupKey(s, t))) return style.group;
        if (p.selected && (s === p.selected || t === p.selected)) return style.selected;
        return p.selected ? style.quiet : style.base;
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
        if (now - lastBg < 320) fitCapped(g, live.current.reducedMotion, fit.current, live.current.hidden);
        else live.current.onSelect(null);
        lastBg = now;
      })
      .onZoom(() => {
        // зум от колеса или перетаскивания фона — карта «тронуто»
        if (performance.now() - fit.current.at > 600) touched.current = true;
        panning = true;
        clearTimeout(panEnd);
        // The library does not tell the end of a gesture whose first finger lies on a record. With nothing pressed
        // a camera that has not moved for longer than the library waits after the wheel (150 ms) is at rest too.
        if (!pressed.size) rest(250);
      })
      .onZoomEnd(() => rest(50))
      .onNodeDrag((n) => {
        touched.current = true; // a moved map is not refitted when it settles
        engine.grab(n.id);
      })
      .onNodeDragEnd((n) => {
        n.fx = undefined;
        n.fy = undefined;
        engine.release();
      })
      .onRenderFramePost((ctx, scale) => {
        const p = live.current;
        const view = viewBox(ctx);
        paintNodes(ctx, order.current, scale, p, view, flashes.current, performance.now());
        ctx.font = `600 ${12 / scale}px ${p.colors.font}`;
        ctx.textBaseline = "middle";
        // The selection comes first in labelOrder. Place it as soon as it enters the view, even mid-pan.
        const pick =
          p.selected && labels?.[0]?.id !== p.selected && inView(nodes.current.get(p.selected), view, p);
        const moving = engine.running || flashes.current.size > 0;
        if (!labels || pick || (relabel.current && !moving && !panning)) {
          relabel.current = false;
          labels = layoutLabels(ctx, scale, p, nodes.current, fit.current.zoom, labelCount(g.width()), view);
        }
        drawLabels(ctx, scale, p, nodes.current, labels);
        // Pause only after the requested frame. Camera movement queues its own frames.
        if (!moving && !g.autoPauseRedraw()) g.autoPauseRedraw(true);
      })
      .onEngineStop(() => {
        relabel.current = true;
        // вписываем, когда укладка остыла, — один раз на новые данные
        // вписываем на каждой остановке, пока карту не трогали руками
        if (needFit.current || !touched.current) {
          needFit.current = false;
          fitCapped(g, live.current.reducedMotion, fit.current, live.current.hidden);
        }
      });
    // Placement comes from placeMap. The simulation keeps only link springs
    // at the placed lengths: the map rests as placed, a dragged or new record
    // moves only its own links.
    g.d3Force("charge", null).d3Force("center", null);
    const link = g.d3Force("link") as unknown as { distance?: (f: (l: L) => number) => void } | undefined;
    link?.distance?.((l) => l.rest ?? restLength());
    // force-graph finds the pressed record on its hover canvas, which it repaints at most every 800 ms. A press soon
    // after the camera moved (a large map still easing into its first fit) read the old picture there, found no
    // record and panned instead of dragging. Setting the hit painter again flushes the pending repaint first.
    const press = (event: PointerEvent) => {
      if (event.button === 0) pressed.add(event.pointerId);
      g.nodePointerAreaPaint(paintHitArea);
    };
    // A finger that began on a record belongs to the drag, which hides its end from the zoom. With a second finger on
    // the background the zoom gesture then stays open for good, and force-graph takes every second tap for a pan.
    let closing: ReturnType<typeof setTimeout> | undefined;
    const release = (event: PointerEvent) => {
      if (!pressed.delete(event.pointerId) || pressed.size) return;
      rest(250);
      clearTimeout(closing);
      closing = setTimeout(() => {
        const gesture = el.querySelector<ZoomedCanvas>("canvas")?.__zooming;
        if (gesture && !gesture.wheel && !pressed.size) gesture.end();
      });
    };
    el.addEventListener("pointerdown", press, { capture: true });
    window.addEventListener("pointerup", release, { capture: true });
    window.addEventListener("pointercancel", release, { capture: true });
    let resizeT: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = el;
      if (g.width() === width && g.height() === height) return;
      relabel.current = true;
      // force-graph derives its resize offset from the integral backing store.
      // Keep the user's world centre across resizes on fractional-DPR displays.
      const center = touched.current ? g.centerAt() : null;
      g.width(width).height(height);
      if (center) g.centerAt(center.x, center.y);
      // пока карту не трогали руками, после смены размера вписываем заново
      clearTimeout(resizeT);
      if (!touched.current && !live.current.aboveCard)
        resizeT = setTimeout(() => fitCapped(g, true, fit.current, live.current.hidden), 60);
    });
    ro.observe(el);
    return () => {
      clearTimeout(panEnd);
      clearTimeout(closing);
      clearTimeout(resizeT);
      ro.disconnect();
      el.removeEventListener("pointerdown", press, { capture: true });
      window.removeEventListener("pointerup", release, { capture: true });
      window.removeEventListener("pointercancel", release, { capture: true });
      engine.stop();
      physics.current = null;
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
    // records of a map that already settled in this session come back where they were left
    if (!incremental) recallPositions(`2d|${props.sessionKey}`, next.values());
    if (!incremental && [...next.values()].some((n) => n.x == null))
      fillPositions(next.values(), placeMap(props.model), 2);
    nodes.current = next;
    order.current = [...next.values()].sort((a, b) => a.r - b.r);
    if (!incremental) g.warmupTicks(0).cooldownTicks(0);
    else if (props.reducedMotion) g.warmupTicks(300).cooldownTicks(0);
    else g.warmupTicks(0).cooldownTicks(Number.POSITIVE_INFINITY);
    const links = props.model.links.map((l) => ({
      ...l,
      rest: restLength(next.get(l.source), next.get(l.target)),
    }));
    g.graphData({ nodes: order.current, links });
    physics.current?.setGraph(next, links, props.model.neighbours);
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
          relabel.current = true;
          if (fg.current === g) g.autoPauseRedraw(false);
        }, 700);
      }
      return () => clearTimeout(t);
    }
    if (added.length || (!prev.size && !live.current.initialCamera)) {
      const t = setTimeout(
        () => {
          if (!live.current.aboveCard) fitCapped(g, props.reducedMotion, fit.current, live.current.hidden);
        },
        props.reducedMotion ? 0 : 900,
      );
      return () => clearTimeout(t);
    }
  }, [props.model, props.reducedMotion, props.sessionKey]);

  useEffect(() => {
    if (!props.aboveCard || !props.selected) return;
    const n = nodes.current.get(props.selected);
    if (n?.x == null || n.y == null) return;
    needFit.current = false;
    touched.current = true;
    fg.current?.centerAt(n.x, n.y, props.reducedMotion ? 0 : 300);
  }, [props.aboveCard, props.selected, props.reducedMotion]);

  useEffect(() => {
    linkStyle.current = linkStyles(props.colors);
  }, [props.colors]);

  // выбор, видимость, цвета — только перерисовка (холст читает их из live.current)
  // biome-ignore lint/correctness/useExhaustiveDependencies: зависимости — триггер перерисовки, внутри они не читаются
  useEffect(() => {
    relabel.current = true;
    fg.current?.autoPauseRedraw(false);
  }, [props.selected, props.hidden, props.group, props.colors, props.labelModel, props.labelMax]);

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
      if (fg.current) fitCapped(fg.current, live.current.reducedMotion, fit.current, live.current.hidden);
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
    world(ids) {
      const points = new Map<string, { x: number; y: number; z: number }>();
      for (const id of ids) {
        const n = nodes.current.get(id);
        if (n?.x != null && n.y != null) points.set(id, { x: n.x, y: n.y, z: 0 });
      }
      return points;
    },
    live() {
      return { running: physics.current?.running ?? false, scope: physics.current?.scope ?? 0 };
    },
  }));

  return <div ref={box} className="memory-map__canvas" />;
});

export default MapCanvas;

/** Вписать карту с полями под заголовок и легенду; маленькую базу не раздувать сильнее 1.6×. */
function fitCapped(
  g: ForceGraph<N, L>,
  reduced: boolean,
  fit: { at: number; zoom: number },
  hidden: Set<string> | undefined,
) {
  // only what is shown: the records an author scope hides keep their place but do not widen the frame
  const bounds = g.getGraphBbox((n) => Number.isFinite(n.x) && Number.isFinite(n.y) && !hidden?.has(n.id));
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

/**
 * A record's hit area on force-graph's hover canvas: a square on whole device pixels. force-graph names the record
 * under the pointer by the colour of one pixel there. Anti-aliased circle edges blend the colours of overlapping
 * records into a colour that names no record, so on a dense overview (10 000 records) a press on a record often
 * started a pan instead of a drag. Squares on whole pixels are never blended.
 */
function paintHitArea(n: N, color: string, ctx: CanvasRenderingContext2D, scale: number) {
  if (n.x == null || n.y == null) return;
  const m = ctx.getTransform();
  const half = paintRadius(n.r + 4, scale) * m.a;
  const cx = m.a * n.x + m.e;
  const cy = m.d * n.y + m.f;
  const x0 = Math.round(cx - half);
  const y0 = Math.round(cy - half);
  const x1 = Math.max(x0 + 1, Math.round(cx + half));
  const y1 = Math.max(y0 + 1, Math.round(cy + half));
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = color;
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  ctx.setTransform(m);
}

/** The visible part of the graph in graph units, from the canvas transform. */
function viewBox(ctx: CanvasRenderingContext2D): ViewBox {
  const m = ctx.getTransform().inverse();
  const a = m.transformPoint({ x: 0, y: 0 });
  const b = m.transformPoint({ x: ctx.canvas.width, y: ctx.canvas.height });
  return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
}

/** The link colours, built once per theme instead of once per link and frame. */
function linkStyles(c: MapColors) {
  return {
    group: withAlpha(c.focus, 0.9),
    selected: withAlpha(c.ink, 0.75),
    quiet: withAlpha(c.muted, 0.18),
    base: withAlpha(c.muted, 0.38),
  };
}

/** Where d3-zoom keeps a gesture that has not ended. */
type ZoomedCanvas = HTMLCanvasElement & { __zooming?: { wheel?: unknown; end: () => void } };
type LabelOffset = { id: string; text: string; dx: number; dy: number };

function inView(n: N | undefined, view: ViewBox, p: MapCanvasProps) {
  return (
    n?.x != null &&
    n.y != null &&
    n.x >= view.x0 &&
    n.x <= view.x1 &&
    n.y >= view.y0 &&
    n.y <= view.y1 &&
    !p.hidden?.has(n.id)
  );
}

function layoutLabels(
  ctx: CanvasRenderingContext2D,
  scale: number,
  p: MapCanvasProps,
  nodes: Map<string, N>,
  fitZoom: number,
  keep: number,
  view: ViewBox,
): LabelOffset[] {
  const visible = visibleLabels(p.labelModel, p.selected, scale, fitZoom, keep);
  for (const id of visible) if (!inView(nodes.get(id), view, p)) visible.delete(id);
  if (!visible.size) return [];
  const { x0, x1, y0, y1 } = view;
  const bounds = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const size = 12 / scale;
  const order = labelOrder(p.labelModel, p.selected, visible);
  const pad = 3 / scale;
  const h = size + 2 * pad;
  const items = order.flatMap((s) => {
    const n = nodes.get(s.id);
    if (!n || n.x == null || n.y == null) return [];
    let text = clip(s.label, p.labelMax ?? LABEL_DEFAULT);
    const selected = s.id === p.selected;
    const important =
      selected || s.id === p.labelModel.center || (p.labelModel.hubs.get(s.id) ?? keep) < keep;
    const room = bounds.w - 2 * pad;
    let width = ctx.measureText(text).width;
    while (important && width > room && text.length > 2) {
      const max = Math.min(text.length - 1, Math.floor((text.length * room) / width));
      text = clip(text, Math.max(2, max));
      width = ctx.measureText(text).width;
    }
    return [
      {
        id: s.id,
        keep: important,
        selected,
        text,
        x: n.x,
        y: n.y,
        r: paintRadius(n.r, scale) + 2 / scale,
        w: width + 2 * pad,
        h,
      },
    ];
  });
  const closeZoom = scale >= ATOM_LABEL_ZOOM;
  const obstacles: LabelItem[] = [];
  for (const { id, x, y, r } of nodes.values()) {
    if (x == null || y == null || p.hidden?.has(id)) continue;
    const radius = paintRadius(r, scale);
    if (x + radius < x0 || x - radius > x1 || y + radius < y0 || y - radius > y1) continue;
    obstacles.push({ id, x, y, r: radius, rawRadius: r, w: 0, h: 0 });
  }
  const placed = placeLabels(items, 3 / scale, obstacles, bounds, closeZoom ? 32 / scale : 0);
  const labels: LabelOffset[] = [];
  for (const it of items) {
    const box = placed.get(it.id);
    if (!box) continue;
    const dx = (box.x + pad - it.x) * scale;
    const dy = (box.y + box.h / 2 - it.y) * scale;
    labels.push({ id: it.id, text: it.text, dx, dy });
  }
  return labels;
}

function drawLabels(
  ctx: CanvasRenderingContext2D,
  scale: number,
  p: MapCanvasProps,
  nodes: Map<string, N>,
  labels: LabelOffset[],
) {
  ctx.save();
  ctx.strokeStyle = p.colors.bg;
  ctx.lineWidth = 3 / scale;
  ctx.lineJoin = "round";
  const ink = withAlpha(p.colors.ink, 0.86);
  for (const { id, text, dx, dy } of labels) {
    const n = nodes.get(id);
    if (n?.x == null || n.y == null || p.hidden?.has(id)) continue;
    const x = n.x + dx / scale;
    const y = n.y + dy / scale;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = id === p.selected ? p.colors.ink : ink;
    ctx.fillText(text, x, y);
  }
  ctx.restore();
}
