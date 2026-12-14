// Двигатель оболочки: рамка, зарегистрированные панели и их часы → один путь SVG и обрезка каждой панели.
// Пока что-то движется, считает на каждом кадре (requestAnimationFrame) и пишет прямо в DOM через обратные вызовы,
// без перерисовки React. Остановилось — кадры не запрашиваются. Часы и кадры подставляются в тестах.

import { contentRect, type Frame, type Panel, panelClip, panelRect, type Rect, shellShape } from "./geometry";
import { PanelClock } from "./motion";

export type PanelSpec = Omit<Panel, "id" | "progress">;

export interface PanelFrame {
  /** Прямоугольник полностью открытой панели: здесь стоит её содержимое. */
  full: Rect | null;
  /** clip-path содержимого по текущей форме. */
  clip: string;
  /** Сдвиг содержимого к текущему углу панели: текст въезжает вместе с краем, а не открывается серединой. */
  shift: { x: number; y: number };
  opacity: number;
  progress: number;
  moving: boolean;
}

interface Entry {
  spec: PanelSpec;
  clock: PanelClock;
  onFrame: (f: PanelFrame) => void;
  onClosed: () => void;
  wasOpen: boolean;
}

export interface EngineStats {
  frames: number;
  /** Время расчёта контура, мс: последнее, наибольшее и среднее. */
  lastMs: number;
  maxMs: number;
  meanMs: number;
}

export interface EngineOptions {
  now?: () => number;
  raf?: (cb: () => void) => number;
  cancelRaf?: (id: number) => void;
}

/** Ширина, ниже которой оболочка узкая: колонки и правой кромки нет, панели — листы снизу. */
export const NARROW_BELOW = 960;

export class ShellEngine {
  private frame: Frame | null = null;
  private narrow = false;
  private panels = new Map<string, Entry>();
  private order: string[] = [];
  private scheduled: number | null = null;
  private lastPath = "";
  private readonly now: () => number;
  private readonly raf: (cb: () => void) => number;
  private readonly cancelRaf: (id: number) => void;
  onPath: (d: string) => void = () => {};
  readonly stats: EngineStats = { frames: 0, lastMs: 0, maxMs: 0, meanMs: 0 };

  constructor(o: EngineOptions = {}) {
    this.now = o.now ?? (() => performance.now());
    this.raf = o.raf ?? ((cb) => requestAnimationFrame(cb));
    this.cancelRaf = o.cancelRaf ?? ((id) => cancelAnimationFrame(id));
  }

  setFrame(frame: Frame, narrow: boolean) {
    this.frame = frame;
    this.narrow = narrow;
    this.compute();
  }

  isNarrow() {
    return this.narrow;
  }

  register(id: string, spec: PanelSpec, onFrame: (f: PanelFrame) => void, onClosed: () => void) {
    if (!this.panels.has(id)) this.order.push(id);
    this.panels.set(id, { spec, clock: new PanelClock(), onFrame, onClosed, wasOpen: false });
    return () => {
      this.panels.delete(id);
      this.order = this.order.filter((x) => x !== id);
      this.compute();
    };
  }

  update(id: string, spec: PanelSpec) {
    const e = this.panels.get(id);
    if (!e) return;
    e.spec = spec;
    this.compute();
  }

  /** Открыть или закрыть; fixed — застывший прогресс для снимков. */
  set(id: string, open: boolean, o: { reduced: boolean; fixed?: number | null }) {
    const e = this.panels.get(id);
    if (!e) return;
    e.clock.freeze(o.fixed ?? null);
    if (o.fixed == null) e.clock.target(open ? 1 : 0, this.now(), o.reduced);
    this.compute();
  }

  /** Панель в узком окне — лист снизу на всю ширину. */
  private effective(spec: PanelSpec): PanelSpec {
    if (!this.narrow || !this.frame) return spec;
    const c = contentRect(this.frame);
    return {
      ...spec,
      edge: "bottom",
      offset: 0,
      length: c.width,
      depth: Math.min(spec.edge === "left" || spec.edge === "right" ? c.height : spec.depth, c.height * 0.85),
      grow: "depth",
    };
  }

  private compute = () => {
    // прямой вызов посреди движения: ждущий кадр больше не нужен, следующий запросится ниже
    if (this.scheduled != null) this.cancelRaf(this.scheduled);
    this.scheduled = null;
    const f = this.frame;
    if (!f) return;
    const now = this.now();
    let moving = false;
    const states = this.order.map((id) => {
      const e = this.panels.get(id) as Entry;
      const st = e.clock.state(now);
      moving ||= st.moving;
      return { id, e, st, spec: this.effective(e.spec) };
    });
    const t0 = performance.now();
    const shape = shellShape(
      f,
      states.map(({ id, st, spec }) => ({ ...spec, id, progress: st.progress })),
    );
    const ms = performance.now() - t0;
    const s = this.stats;
    s.frames++;
    s.lastMs = ms;
    s.maxMs = Math.max(s.maxMs, ms);
    s.meanMs += (ms - s.meanMs) / s.frames;
    if (shape.d !== this.lastPath) {
      this.lastPath = shape.d;
      this.onPath(shape.d);
    }
    states.forEach(({ e, st, spec }, i) => {
      const full = panelRect(f, { ...spec, id: "", progress: 1 });
      const sh = shape.panels[i];
      const cur = sh?.rect;
      e.onFrame({
        full,
        clip: full && sh ? panelClip(full, sh) : "inset(50% 50% 50% 50%)",
        shift:
          full && cur ? { x: Math.max(0, cur.x - full.x), y: Math.max(0, cur.y - full.y) } : { x: 0, y: 0 },
        opacity: st.opacity,
        progress: st.progress,
        moving: st.moving,
      });
      const open = st.progress > 0 || st.moving;
      if (e.wasOpen && !open) e.onClosed();
      e.wasOpen = open;
    });
    if (moving) this.scheduled = this.raf(this.compute);
  };

  /** Пересчитать сейчас (после смены размера или для теста). */
  tick() {
    this.compute();
  }

  dispose() {
    if (this.scheduled != null) this.cancelRaf(this.scheduled);
    this.scheduled = null;
    this.panels.clear();
    this.order = [];
  }
}
