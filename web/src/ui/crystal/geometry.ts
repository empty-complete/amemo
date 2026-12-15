// Геометрия кристалла Каталиста — одна таблица чисел для всех видов: плоский значок, упрощённый объёмный (SVG) и
// полный стеклянный (12 плоскостей в шейдере). План: docs/superpowers/plans/2026-12-14-amemo-catalyst-crystal.md, §1.
// От значка кристалла amemo (ui/icons.tsx, `crystal`) взяты отношение ширины к высоте 10 : 12 и пояс как единственная
// горизонталь силуэта; корона выше павильона 3 : 2 — по спецификации (остриё вверх).

/** Единица — полная высота кристалла; центр рамки в начале координат, Y вверх, Z к зрителю. */
export const CRYSTAL = { crown: 0.6, pavilion: 0.4, radius: 5 / 12, facets: 6 } as const;
/** Высота пояса. */
export const GIRDLE_Y = 0.5 - CRYSTAL.crown;
/** Наклон камеры сверху: пояс виден ломаной, у кристалла появляется объём. */
export const PITCH = (8 * Math.PI) / 180;
/** Доля высоты рамки, которую занимает кристалл; остальное — парение, наклон и свечение. */
export const FILL = 0.78;
/** Направление света в пространстве камеры (сверху-слева, спереди). */
export const LIGHT: V3 = norm([-0.45, 0.75, 0.5]);

export type V3 = [number, number, number];

export function dot(a: V3, b: V3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function sub(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
export function norm(a: V3): V3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** Вершины при повороте `yaw` вокруг Y; при 0 передняя грань смотрит на зрителя. */
export function vertices(yaw = 0): { top: V3; bottom: V3; girdle: V3[] } {
  const girdle = Array.from({ length: CRYSTAL.facets }, (_, k): V3 => {
    const a = yaw + (k * 2 * Math.PI) / CRYSTAL.facets;
    return [CRYSTAL.radius * Math.cos(a), GIRDLE_Y, CRYSTAL.radius * Math.sin(a)];
  });
  return { top: [0, 0.5, 0], bottom: [0, -0.5, 0], girdle };
}

export type Face = { kind: "crown" | "pavilion"; k: number; points: V3[]; n: V3; h: number };

/** 12 граней: сначала 6 короны, потом 6 павильона; плоскость грани n·p = h, n — наружу. */
export function faces(yaw = 0): Face[] {
  const { top, bottom, girdle } = vertices(yaw);
  const out: Face[] = [];
  for (const kind of ["crown", "pavilion"] as const) {
    for (let k = 0; k < CRYSTAL.facets; k++) {
      const a = girdle[k] as V3;
      const b = girdle[(k + 1) % CRYSTAL.facets] as V3;
      const apex = kind === "crown" ? top : bottom;
      let n = norm(cross(sub(b, apex), sub(a, apex)));
      // наружу: центр кристалла по другую сторону плоскости
      if (dot(n, apex) < 0) n = [-n[0], -n[1], -n[2]];
      out.push({ kind, k, points: kind === "crown" ? [apex, a, b] : [a, b, apex], n, h: dot(n, apex) });
    }
  }
  return out;
}

/** Плоскости для шейдера: 12 × (nx, ny, nz, h) подряд. */
export function planeArray(): Float32Array {
  return new Float32Array(faces().flatMap((f) => [...f.n, f.h]));
}

/** Пространство мира → камеры: поворот камеры сверху на `pitch` (ближние точки опускаются). */
export function toView(p: V3, pitch = PITCH): V3 {
  const c = Math.cos(pitch);
  const s = Math.sin(pitch);
  return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c];
}

/** Точка на экране рамки (−0,5…0,5; Y вниз) при заполнении FILL. */
export function screen(p: V3, pitch = PITCH): [number, number] {
  const v = toView(p, pitch);
  return [round(v[0] * FILL), round(-v[1] * FILL)];
}
const round = (x: number) => Math.round(x * 10000) / 10000;

export type ProjectedFace = {
  kind: Face["kind"];
  k: number;
  /** Точки многоугольника на экране. */
  pts: [number, number][];
  /** Освещённость грани 0…1 от LIGHT. */
  tone: number;
};

/** Видимые грани в проекции значка (поворот 0, наклон PITCH), от дальних к ближним. */
export function visibleFaces(yaw = 0, pitch = PITCH): ProjectedFace[] {
  return faces(yaw)
    .map((f) => ({ f, n: toView(f.n, pitch) }))
    .filter(({ n }) => n[2] > 1e-6)
    .sort((a, b) => a.n[2] - b.n[2])
    .map(({ f, n }) => ({
      kind: f.kind,
      k: f.k,
      pts: f.points.map((p) => screen(p, pitch)),
      tone: Math.max(0, Math.min(1, 0.5 + 0.5 * dot(n, LIGHT))),
    }));
}

/** Силуэт значка: выпуклая оболочка проекции всех вершин, по часовой стрелке от острия. */
export function silhouette(yaw = 0, pitch = PITCH): [number, number][] {
  const { top, bottom, girdle } = vertices(yaw);
  const pts = [top, ...girdle, bottom].map((p) => screen(p, pitch));
  return hull(pts);
}

/** Пояс спереди: видимая ломаная по передним вершинам (слева направо). */
export function girdleFront(yaw = 0, pitch = PITCH): [number, number][] {
  // передние — по глубине в мире (z ≥ 0), а не в камере: наклон камеры не прячет крайние вершины пояса
  return vertices(yaw)
    .girdle.filter((p) => p[2] >= -1e-6)
    .map((p) => screen(p, pitch))
    .sort((a, b) => a[0] - b[0]);
}

function hull(points: [number, number][]): [number, number][] {
  type P = [number, number];
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const q of p) {
    while (lower.length >= 2 && turn(lower.at(-2) as P, lower.at(-1) as P, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: [number, number][] = [];
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && turn(upper.at(-2) as P, upper.at(-1) as P, q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Строка точек для <polygon>/<polyline>. */
export const pointsAttr = (pts: [number, number][]) => pts.map((p) => p.join(",")).join(" ");
