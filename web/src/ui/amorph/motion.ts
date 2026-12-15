// Движение оболочки: кривые и длительности из спецификации и часы панелей.
// Форма (размер панели) идёт по кривой формы, содержимое проявляется по кривой эффектов с задержкой 100 мс.
// Те же числа — в src/styles/amorph.css (переменные для CSS-переходов); тест сверяет их.

export type Curve = readonly [number, number, number, number];

export const CURVES = {
  shape: [0.38, 1.21, 0.22, 1],
  shapeFast: [0.42, 1.67, 0.21, 0.9],
  shapeSlow: [0.39, 1.29, 0.35, 0.98],
  effects: [0.34, 0.8, 0.34, 1],
  standard: [0.2, 0, 0, 1],
} as const satisfies Record<string, Curve>;

export const DURATIONS = {
  effectsFast: 150,
  effects: 200,
  effectsSlow: 300,
  shapeFast: 350,
  shape: 500,
  shapeSlow: 650,
} as const;

/** Задержка проявления содержимого после начала роста. */
export const CONTENT_DELAY = 100;

/** cubic-bezier(x1, y1, x2, y2) как функция времени 0…1 → значение (может выйти за 1 при перелёте). */
export function cubicBezier([x1, y1, x2, y2]: Curve): (t: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sx = (u: number) => ((ax * u + bx) * u + cx) * u;
  const sy = (u: number) => ((ay * u + by) * u + cy) * u;
  const dx = (u: number) => (3 * ax * u + 2 * bx) * u + cx;
  // x(u) монотонна (0 ≤ x1, x2 ≤ 1): Ньютон, при плохой производной — деление пополам
  const solve = (x: number) => {
    let u = x;
    for (let i = 0; i < 8; i++) {
      const e = sx(u) - x;
      if (Math.abs(e) < 1e-7) return u;
      const d = dx(u);
      if (Math.abs(d) < 1e-6) break;
      u -= e / d;
    }
    let lo = 0;
    let hi = 1;
    u = x;
    for (let i = 0; i < 40; i++) {
      const e = sx(u) - x;
      if (Math.abs(e) < 1e-7) break;
      if (e > 0) hi = u;
      else lo = u;
      u = (lo + hi) / 2;
    }
    return u;
  };
  return (t) => (t <= 0 ? 0 : t >= 1 ? 1 : sy(solve(t)));
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const shapeEase = cubicBezier(CURVES.shape);
const effectsEase = cubicBezier(CURVES.effects);

/** Прозрачность содержимого при застывшем прогрессе (страница-образец, снимки): проявляется во второй половине. */
export function opacityAt(progress: number): number {
  return effectsEase(clamp01((progress - 0.2) / 0.6));
}

interface Run {
  start: number;
  from: number;
  to: 0 | 1;
  opacityFrom: number;
  reduced: boolean;
}

export interface ClockState {
  progress: number;
  opacity: number;
  /** Идёт ли ещё движение. */
  moving: boolean;
}

/** Часы одной панели: куда она движется и где она в момент now. Без DOM и без своего таймера. */
export class PanelClock {
  private run: Run | null = null;
  private fixed: number | null = null;
  private last: ClockState = { progress: 0, opacity: 0, moving: false };

  /** Застывший прогресс (снимки); null — обычное движение. */
  freeze(progress: number | null) {
    this.fixed = progress;
    if (progress != null) {
      this.run = null;
      this.last = { progress, opacity: opacityAt(progress), moving: false };
    }
  }

  /** Открыть (1) или закрыть (0), начиная с текущего положения: прерывание не даёт скачка. */
  target(to: 0 | 1, now: number, reduced: boolean) {
    if (this.fixed != null) return;
    const cur = this.state(now);
    const settledAt = this.run ? this.run.to : cur.progress >= 1 ? 1 : cur.progress <= 0 ? 0 : null;
    if (settledAt === to) return;
    this.run = { start: now, from: cur.progress, to, opacityFrom: cur.opacity, reduced };
    this.last = { ...cur, moving: true };
  }

  state(now: number): ClockState {
    const r = this.run;
    if (this.fixed != null || !r) return this.last;
    const elapsed = Math.max(0, now - r.start);
    let progress: number;
    let opacity: number;
    let done: boolean;
    if (r.reduced) {
      // без роста: форма сразу полная при открытии, содержимое проявляется и гаснет за 150 мс
      const k = clamp01(elapsed / DURATIONS.effectsFast);
      if (r.to === 1) {
        progress = 1;
        opacity = r.opacityFrom + (1 - r.opacityFrom) * k;
      } else {
        opacity = r.opacityFrom * (1 - k);
        progress = k >= 1 ? 0 : r.from;
      }
      done = k >= 1;
    } else {
      const t = clamp01(elapsed / DURATIONS.shape);
      progress = r.from + (r.to - r.from) * shapeEase(t);
      if (r.to === 1) {
        const k = clamp01((elapsed - CONTENT_DELAY) / DURATIONS.effects);
        opacity = r.opacityFrom + (1 - r.opacityFrom) * effectsEase(k);
      } else {
        opacity = r.opacityFrom * (1 - clamp01(elapsed / DURATIONS.effectsFast));
      }
      done = t >= 1 && (r.to === 0 || elapsed >= CONTENT_DELAY + DURATIONS.effects);
    }
    if (done) {
      this.run = null;
      this.last = { progress: r.to, opacity: r.to, moving: false };
      return this.last;
    }
    this.last = { progress, opacity, moving: true };
    return this.last;
  }
}
