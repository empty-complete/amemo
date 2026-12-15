// Геометрия аморфной оболочки (спецификация 2026-12-14-amemo-amorphous-shell-design.md, «Как рисуется оболочка»).
// Рамка и все открытые панели — одна фигура: прямоугольник окна минус «окно содержимого», из которого вычтены
// прямоугольники панелей. Граница окна содержимого — прямоугольный многоугольник; каждый его угол скругляется:
// выпуклый угол окна (две стороны рамки) — радиусом окна, выпуклый угол у панели — радиусом вогнутого перехода
// (для заливки он вогнутый), вогнутый угол окна (внешний угол панели) — радиусом панели. Радиусы соседних углов
// уменьшаются пропорционально, если не помещаются на общей стороне (как border-radius в CSS), поэтому фигура
// меняется непрерывно при любом прогрессе и вырождается в прямую линию при нулевом размере.
// Функция чистая и без DOM: её проверяют модульные тесты, а слой оболочки зовёт её на каждом кадре.

export type Edge = "top" | "right" | "bottom" | "left";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Окно и части рамки, в точках CSS. */
export interface Frame {
  width: number;
  height: number;
  /** Толщина рамки у каждого края: верхняя полоса, правая кромка, строка состояния, колонка. */
  top: number;
  right: number;
  bottom: number;
  left: number;
  /** Скругление углов окна содержимого. */
  windowRadius: number;
  /** Радиус вогнутого перехода от рамки к панели. */
  joinRadius: number;
}

export interface Panel {
  id: string;
  edge: Edge;
  /** Начало панели вдоль края от начала стороны окна содержимого (сверху для боковых, слева для верх/низ). */
  offset: number;
  /** Длина вдоль края при полном открытии. */
  length: number;
  /** Глубина от края внутрь при полном открытии. */
  depth: number;
  /** Скругление свободных (внешних) углов панели. */
  radius: number;
  /** 0 — закрыта, 1 — открыта; кривая формы ненадолго выводит за 1. */
  progress: number;
  /** Что растёт с прогрессом: обе стороны (по умолчанию) или только глубина (панель на всю сторону). */
  grow?: "both" | "depth";
  /** Откуда растёт длина: от начала, от середины (по умолчанию) или от конца. */
  align?: "start" | "center" | "end";
}

export interface Corners {
  topLeft: number;
  topRight: number;
  bottomRight: number;
  bottomLeft: number;
}

export interface PanelShape {
  id: string;
  /** Прямоугольник панели при текущем прогрессе, обрезанный окном содержимого; null — панели не видно. */
  rect: Rect | null;
  /** Скругления углов панели, как они вышли в контуре (0 — угол сливается с рамкой или соседом). */
  corners: Corners;
}

export interface ShellShape {
  /** Путь SVG для fill-rule="evenodd": прямоугольник окна с запасом в 1 точку и контуры окна содержимого. */
  d: string;
  /** Контуры окна содержимого (обычно один; ноль — панели закрыли всё; несколько — панели разрезали окно). */
  loops: Loop[];
  panels: PanelShape[];
}

export interface Vertex {
  x: number;
  y: number;
  /** Радиус скругления после уменьшения. */
  r: number;
  /** Радиус, который угол просил. */
  nominal: number;
  kind: "window" | "join" | "panel";
  /** Поворот по ходу обхода: right — выпуклый угол окна содержимого, left — вогнутый. */
  turn: "right" | "left";
}

export type Loop = Vertex[];

/** Окно содержимого: всё, что не рамка. */
export function contentRect(f: Frame): Rect {
  return {
    x: f.left,
    y: f.top,
    width: Math.max(0, f.width - f.left - f.right),
    height: Math.max(0, f.height - f.top - f.bottom),
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Прямоугольник панели при её прогрессе; null — нулевой размер. */
export function panelRect(f: Frame, p: Panel): Rect | null {
  const c = contentRect(f);
  const along = p.edge === "left" || p.edge === "right" ? c.height : c.width;
  const across = p.edge === "left" || p.edge === "right" ? c.width : c.height;
  const t = Math.max(0, p.progress);
  const depth = clamp(p.depth * t, 0, across);
  const fullLength = Math.max(0, p.length);
  // Панель, которая упирается в угол окна, растёт от этого угла: иначе на последнем кадре её угол перескочил бы
  // из выпуклого в вогнутый. Панель на всю сторону растёт только в глубину.
  const atStart = p.offset <= 0;
  const atEnd = p.offset + fullLength >= along;
  const length = p.grow === "depth" || (atStart && atEnd) ? fullLength : fullLength * Math.min(t, 1);
  const align = atStart ? "start" : atEnd ? "end" : (p.align ?? "center");
  const shift = align === "start" ? 0 : align === "end" ? fullLength - length : (fullLength - length) / 2;
  const a0 = clamp(p.offset + shift, 0, along);
  const a1 = clamp(p.offset + shift + length, 0, along);
  if (depth <= 0 || a1 - a0 <= 0) return null;
  switch (p.edge) {
    case "top":
      return { x: c.x + a0, y: c.y, width: a1 - a0, height: depth };
    case "bottom":
      return { x: c.x + a0, y: c.y + c.height - depth, width: a1 - a0, height: depth };
    case "left":
      return { x: c.x, y: c.y + a0, width: depth, height: a1 - a0 };
    case "right":
      return { x: c.x + c.width - depth, y: c.y + a0, width: depth, height: a1 - a0 };
  }
}

// Снаружи окна содержимого (рамка) — FRAME, внутри панели — её номер, иначе — окно содержимого (HOLE).
const FRAME = -1;
const HOLE = -2;

interface Seg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Что лежит снаружи (слева по ходу обхода): рамка или номер панели. */
  outside: number;
}

const key = (x: number, y: number) => `${x},${y}`;
const sign = (v: number) => (v > 0 ? 1 : v < 0 ? -1 : 0);

/** Расчёт фигуры оболочки. */
export function shellShape(f: Frame, panels: readonly Panel[]): ShellShape {
  const c = contentRect(f);
  const rects = panels.map((p) => panelRect(f, p));
  const xs = new Set<number>([c.x, c.x + c.width]);
  const ys = new Set<number>([c.y, c.y + c.height]);
  for (const r of rects) {
    if (!r) continue;
    xs.add(r.x);
    xs.add(r.x + r.width);
    ys.add(r.y);
    ys.add(r.y + r.height);
  }
  const X = [...xs].sort((a, b) => a - b);
  const Y = [...ys].sort((a, b) => a - b);
  const nx = X.length - 1;
  const ny = Y.length - 1;

  // Клетки сетки: рамка, окно содержимого или панель (первая по списку, если панели перекрылись).
  const cell = (i: number, j: number): number => {
    if (i < 0 || j < 0 || i >= nx || j >= ny) return FRAME;
    const cx = ((X[i] as number) + (X[i + 1] as number)) / 2;
    const cy = ((Y[j] as number) + (Y[j + 1] as number)) / 2;
    if (cx < c.x || cx > c.x + c.width || cy < c.y || cy > c.y + c.height) return FRAME;
    for (let k = 0; k < rects.length; k++) {
      const r = rects[k];
      if (r && cx > r.x && cx < r.x + r.width && cy > r.y && cy < r.y + r.height) return k;
    }
    return HOLE;
  };
  const grid: number[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) grid.push(cell(i, j));
  const at = (i: number, j: number) =>
    i < 0 || j < 0 || i >= nx || j >= ny ? FRAME : (grid[j * nx + i] as number);

  // Рёбра границы окна содержимого; обход по часовой стрелке на экране — окно справа по ходу.
  const out = new Map<string, Seg[]>();
  const add = (s: Seg) => {
    const k = key(s.x0, s.y0);
    const list = out.get(k);
    if (list) list.push(s);
    else out.set(k, [s]);
  };
  let total = 0;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      if (at(i, j) !== HOLE) continue;
      const x0 = X[i] as number;
      const x1 = X[i + 1] as number;
      const y0 = Y[j] as number;
      const y1 = Y[j + 1] as number;
      if (at(i, j - 1) !== HOLE) add({ x0, y0, x1, y1: y0, outside: at(i, j - 1) });
      if (at(i + 1, j) !== HOLE) add({ x0: x1, y0, x1, y1, outside: at(i + 1, j) });
      if (at(i, j + 1) !== HOLE) add({ x0: x1, y0: y1, x1: x0, y1, outside: at(i, j + 1) });
      if (at(i - 1, j) !== HOLE) add({ x0, y0: y1, x1: x0, y1: y0, outside: at(i - 1, j) });
      total += 4;
    }

  const used = new Set<Seg>();
  const loops: Loop[] = [];
  for (const start of [...out.values()].flat()) {
    if (used.has(start)) continue;
    // цепочка рёбер одного контура
    const chain: Seg[] = [];
    let s: Seg | undefined = start;
    let guard = 0;
    while (s && !used.has(s) && guard++ <= total) {
      used.add(s);
      chain.push(s);
      const dx = sign(s.x1 - s.x0);
      const dy = sign(s.y1 - s.y0);
      const next: Seg[] = (out.get(key(s.x1, s.y1)) ?? []).filter((n) => !used.has(n) || n === start);
      // в точке касания двух частей окна выбираем самый правый поворот: контур обходит свою часть
      const rank = (n: Seg) => {
        const cross = dx * sign(n.y1 - n.y0) - dy * sign(n.x1 - n.x0);
        return cross > 0 ? 0 : cross === 0 ? 1 : 2;
      };
      next.sort((a, b) => rank(a) - rank(b));
      s = next[0];
      if (s === start) break;
    }
    const loop = toLoop(chain, f, panels);
    if (loop.length >= 4) loops.push(loop);
  }

  const shapes: PanelShape[] = panels.map((p, k) => ({
    id: p.id,
    rect: rects[k] ?? null,
    corners: { topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 },
  }));
  for (const loop of loops)
    for (const v of loop) {
      if (v.kind !== "panel") continue;
      for (const sh of shapes) {
        const r = sh.rect;
        if (!r) continue;
        const left = v.x === r.x;
        const right = v.x === r.x + r.width;
        const top = v.y === r.y;
        const bottom = v.y === r.y + r.height;
        if (top && left) sh.corners.topLeft = v.r;
        if (top && right) sh.corners.topRight = v.r;
        if (bottom && right) sh.corners.bottomRight = v.r;
        if (bottom && left) sh.corners.bottomLeft = v.r;
      }
    }

  const W = f.width;
  const H = f.height;
  let d = `M-1 -1H${n(W + 1)}V${n(H + 1)}H-1Z`;
  for (const loop of loops) d += loopPath(loop);
  return { d, loops, panels: shapes };
}

/** Рёбра одного контура → углы с радиусами. */
function toLoop(chain: Seg[], f: Frame, panels: readonly Panel[]): Loop {
  // слить рёбра одного направления; «снаружи» запоминается у концов
  const runs: { x0: number; y0: number; x1: number; y1: number; first: number; last: number }[] = [];
  for (const s of chain) {
    const prev = runs[runs.length - 1];
    if (
      prev &&
      prev.x1 === s.x0 &&
      prev.y1 === s.y0 &&
      sign(prev.x1 - prev.x0) === sign(s.x1 - s.x0) &&
      sign(prev.y1 - prev.y0) === sign(s.y1 - s.y0)
    ) {
      prev.x1 = s.x1;
      prev.y1 = s.y1;
      prev.last = s.outside;
    } else runs.push({ x0: s.x0, y0: s.y0, x1: s.x1, y1: s.y1, first: s.outside, last: s.outside });
  }
  // замкнутый контур мог начаться посреди прямой стороны
  const a = runs[0];
  const z = runs[runs.length - 1];
  if (
    a &&
    z &&
    runs.length > 1 &&
    sign(a.x1 - a.x0) === sign(z.x1 - z.x0) &&
    sign(a.y1 - a.y0) === sign(z.y1 - z.y0)
  ) {
    a.x0 = z.x0;
    a.y0 = z.y0;
    a.first = z.first;
    runs.pop();
  }
  const count = runs.length;
  const loop: Loop = [];
  for (let i = 0; i < count; i++) {
    const inc = runs[(i - 1 + count) % count];
    const outg = runs[i];
    if (!inc || !outg) continue;
    const cross =
      sign(inc.x1 - inc.x0) * sign(outg.y1 - outg.y0) - sign(inc.y1 - inc.y0) * sign(outg.x1 - outg.x0);
    const turn = cross > 0 ? "right" : "left";
    let kind: Vertex["kind"];
    let nominal: number;
    if (turn === "right") {
      kind = inc.last === FRAME && outg.first === FRAME ? "window" : "join";
      nominal = kind === "window" ? f.windowRadius : f.joinRadius;
    } else {
      const owner = inc.last >= 0 ? inc.last : outg.first;
      kind = "panel";
      nominal = owner >= 0 ? Math.max(0, panels[owner]?.radius ?? 0) : f.joinRadius;
    }
    loop.push({ x: outg.x0, y: outg.y0, r: Math.max(0, nominal), nominal: Math.max(0, nominal), kind, turn });
  }
  // радиусы соседних углов не больше их общей стороны: пропорциональное уменьшение пары
  const k = loop.length;
  const factor: number[] = [];
  for (let i = 0; i < k; i++) {
    const p = loop[i] as Vertex;
    const q = loop[(i + 1) % k] as Vertex;
    const len = Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
    const sum = p.nominal + q.nominal;
    factor.push(sum > len ? len / sum : 1);
  }
  for (let i = 0; i < k; i++) {
    const v = loop[i] as Vertex;
    v.r = v.nominal * Math.min(factor[i] as number, factor[(i - 1 + k) % k] as number);
  }
  return loop;
}

const n = (v: number) => {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
};

/** Путь одного контура: прямые и четверти окружностей. */
function loopPath(loop: Loop): string {
  const k = loop.length;
  const pts = loop.map((v, i) => {
    const prev = loop[(i - 1 + k) % k] as Vertex;
    const next = loop[(i + 1) % k] as Vertex;
    const inX = sign(v.x - prev.x);
    const inY = sign(v.y - prev.y);
    const outX = sign(next.x - v.x);
    const outY = sign(next.y - v.y);
    return {
      v,
      ax: v.x - inX * v.r,
      ay: v.y - inY * v.r,
      bx: v.x + outX * v.r,
      by: v.y + outY * v.r,
    };
  });
  const first = pts[0];
  if (!first) return "";
  let d = `M${n(first.bx)} ${n(first.by)}`;
  for (let i = 1; i <= k; i++) {
    const p = pts[i % k];
    if (!p) continue;
    d += `L${n(p.ax)} ${n(p.ay)}`;
    if (p.v.r > 0) d += `A${n(p.v.r)} ${n(p.v.r)} 0 0 ${p.v.turn === "right" ? 1 : 0} ${n(p.bx)} ${n(p.by)}`;
  }
  return `${d}Z`;
}

/** clip-path для содержимого панели: полный прямоугольник панели обрезается до текущего, углы — как в контуре. */
export function panelClip(full: Rect, shape: PanelShape): string {
  const r = shape.rect;
  if (!r) return "inset(50% 50% 50% 50%)";
  const top = Math.max(0, r.y - full.y);
  const left = Math.max(0, r.x - full.x);
  const right = Math.max(0, full.x + full.width - (r.x + r.width));
  const bottom = Math.max(0, full.y + full.height - (r.y + r.height));
  const c = shape.corners;
  return `inset(${n(top)}px ${n(right)}px ${n(bottom)}px ${n(left)}px round ${n(c.topLeft)}px ${n(c.topRight)}px ${n(c.bottomRight)}px ${n(c.bottomLeft)}px)`;
}
