import { contentRect, type Frame, type Panel, panelClip, panelRect, type Rect, shellShape } from "./geometry";

// Рамка окна 1440×900, как в проверке снимков: верхняя полоса, колонка, строка состояния, правая кромка.
const DESKTOP: Frame = {
  width: 1440,
  height: 900,
  top: 56,
  right: 10,
  bottom: 32,
  left: 64,
  windowRadius: 24,
  joinRadius: 20,
};
// Телефон: колонки и правой кромки нет.
const PHONE: Frame = { ...DESKTOP, width: 390, height: 844, left: 0, right: 0 };

const panel = (p: Partial<Panel> & Pick<Panel, "edge">): Panel => ({
  id: p.id ?? p.edge,
  offset: 200,
  length: 300,
  depth: 320,
  radius: 24,
  progress: 1,
  ...p,
});

// --- разбор пути SVG, независимый от внутренностей расчёта ---

interface Arc {
  r: number;
  sweep: 0 | 1;
  from: [number, number];
  to: [number, number];
}
interface ParsedLoop {
  points: [number, number][];
  arcs: Arc[];
  closed: boolean;
}

/** Контуры окна содержимого из пути (первый подпуть — прямоугольник окна — пропускается). */
/** Шаг дуги для площади: ошибка хорды на четверти радиуса 24 — меньше 0.002. */
const FINE = 256;

function parse(d: string, steps = 16): ParsedLoop[] {
  const subpaths = d.split("Z").filter((s) => s.trim());
  expect(subpaths[0]).toMatch(/^M-1 -1H[\d.]+V[\d.]+H-1$/);
  return subpaths.slice(1).map((sp) => {
    const loop: ParsedLoop = { points: [], arcs: [], closed: true };
    let cur: [number, number] = [0, 0];
    for (const [, cmd, args] of sp.matchAll(/([MLA])([^MLA]*)/g)) {
      const a = (args ?? "")
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      if (cmd === "M" || cmd === "L") {
        cur = [a[0] as number, a[1] as number];
        loop.points.push(cur);
      } else {
        // r r поворот большая-дуга направление x y
        const [r, , , , sweep, x, y] = a as number[];
        const to: [number, number] = [x as number, y as number];
        const arc: Arc = { r: r as number, sweep: sweep === 1 ? 1 : 0, from: cur, to };
        loop.arcs.push(arc);
        loop.points.push(...sampleArc(arc, steps).slice(1));
        cur = to;
      }
    }
    return loop;
  });
}

function sampleArc({ r, sweep, from, to }: Arc, steps: number): [number, number][] {
  const [x0, y0] = from;
  const [x1, y1] = to;
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len === 0) return [from];
  const h = Math.sqrt(Math.max(0, r * r - (len / 2) ** 2));
  // при sweep=1 (по часовой на экране) центр малой дуги — справа от хорды по ходу
  const nx = (-(y1 - y0) / len) * (sweep ? 1 : -1);
  const ny = ((x1 - x0) / len) * (sweep ? 1 : -1);
  const cx = mx + nx * h;
  const cy = my + ny * h;
  const a0 = Math.atan2(y0 - cy, x0 - cx);
  let a1 = Math.atan2(y1 - cy, x1 - cx);
  if (sweep && a1 < a0) a1 += 2 * Math.PI;
  if (!sweep && a1 > a0) a1 -= 2 * Math.PI;
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = a0 + ((a1 - a0) * i) / steps;
    pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return pts;
}

const area = (pts: [number, number][]) => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i] as [number, number];
    const [x1, y1] = pts[(i + 1) % pts.length] as [number, number];
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
};

/** Сегменты пересекаются собственно (крест), а не касаются концами. */
function crosses(a: [number, number], b: [number, number], c: [number, number], d: [number, number]) {
  const o = (p: [number, number], q: [number, number], r: [number, number]) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const eps = 1e-6;
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  return (
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
  );
}

function selfIntersections(loops: ParsedLoop[]): number {
  const segs: [[number, number], [number, number]][] = [];
  for (const l of loops) {
    const pts = l.points.filter((p, i, all) => {
      const q = all[(i + 1) % all.length] as [number, number];
      return Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-9;
    });
    for (let i = 0; i < pts.length; i++)
      segs.push([pts[i] as [number, number], pts[(i + 1) % pts.length] as [number, number]]);
  }
  let found = 0;
  for (let i = 0; i < segs.length; i++)
    for (let j = i + 1; j < segs.length; j++) {
      const [a, b] = segs[i] as [[number, number], [number, number]];
      const [c, d] = segs[j] as [[number, number], [number, number]];
      if (crosses(a, b, c, d)) found++;
    }
  return found;
}

const loss = (r: number) => (1 - Math.PI / 4) * r * r;
const radii = (loops: ParsedLoop[]) =>
  loops
    .flatMap((l) => l.arcs.map((a) => `${a.r}:${a.sweep}`))
    .sort()
    .join(" ");

/** Площадь пересечения прямоугольников. */
function intersect(rs: Rect[]): Rect | null {
  let x0 = -Infinity;
  let y0 = -Infinity;
  let x1 = Infinity;
  let y1 = Infinity;
  for (const r of rs) {
    x0 = Math.max(x0, r.x);
    y0 = Math.max(y0, r.y);
    x1 = Math.min(x1, r.x + r.width);
    y1 = Math.min(y1, r.y + r.height);
  }
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/** Площадь объединения панелей — включения и исключения, независимо от сетки в расчёте. */
function unionArea(rs: Rect[]): number {
  let s = 0;
  for (let mask = 1; mask < 1 << rs.length; mask++) {
    const pick = rs.filter((_, i) => mask & (1 << i));
    const r = intersect(pick);
    if (r) s += (pick.length % 2 ? 1 : -1) * r.width * r.height;
  }
  return s;
}

// --- случаи ---

test("frame alone: one loop with four window corners of radius 24", () => {
  const s = shellShape(DESKTOP, []);
  const loops = parse(s.d);
  expect(loops).toHaveLength(1);
  expect(radii(loops)).toBe("24:1 24:1 24:1 24:1");
  const c = contentRect(DESKTOP);
  expect(area((parse(s.d, FINE)[0] as ParsedLoop).points)).toBeCloseTo(c.width * c.height - 4 * loss(24), 0);
  expect(s.loops[0]?.map((v) => v.kind)).toEqual(["window", "window", "window", "window"]);
});

test.each(["top", "right", "bottom", "left"] as const)(
  "an open panel on the %s edge: two concave joins of radius 20 and two panel corners of radius 24",
  (edge) => {
    const p = panel({ edge });
    const s = shellShape(DESKTOP, [p]);
    const loops = parse(s.d);
    expect(loops).toHaveLength(1);
    // выпуклые углы окна и переходы — по часовой (1), внешние углы панели — против (0)
    expect(radii(loops)).toBe("20:1 20:1 24:0 24:0 24:1 24:1 24:1 24:1");
    const r = panelRect(DESKTOP, p) as Rect;
    const c = contentRect(DESKTOP);
    const expected = c.width * c.height - r.width * r.height - 4 * loss(24) - 2 * loss(20) + 2 * loss(24);
    expect(area((parse(s.d, FINE)[0] as ParsedLoop).points)).toBeCloseTo(expected, 0);
    const corners = s.panels[0]?.corners;
    const free = {
      top: ["bottomLeft", "bottomRight"],
      bottom: ["topLeft", "topRight"],
      left: ["topRight", "bottomRight"],
      right: ["topLeft", "bottomLeft"],
    }[edge];
    for (const [k, v] of Object.entries(corners ?? {})) expect(v).toBe(free.includes(k) ? 24 : 0);
  },
);

test("the panel rectangle hangs from its edge of the content window", () => {
  const c = contentRect(DESKTOP);
  expect(panelRect(DESKTOP, panel({ edge: "right" }))).toEqual({
    x: c.x + c.width - 320,
    y: c.y + 200,
    width: 320,
    height: 300,
  });
  expect(panelRect(DESKTOP, panel({ edge: "top" }))).toEqual({
    x: c.x + 200,
    y: c.y,
    width: 300,
    height: 320,
  });
  expect(panelRect(DESKTOP, panel({ edge: "bottom" }))).toEqual({
    x: c.x + 200,
    y: c.y + c.height - 320,
    width: 300,
    height: 320,
  });
  expect(panelRect(DESKTOP, panel({ edge: "left" }))).toEqual({
    x: c.x,
    y: c.y + 200,
    width: 320,
    height: 300,
  });
});

test("mid-growth: depth and length grow from the edge, the length from the middle by default", () => {
  const r = panelRect(DESKTOP, panel({ edge: "right", progress: 0.5 })) as Rect;
  const c = contentRect(DESKTOP);
  expect(r).toEqual({ x: c.x + c.width - 160, y: c.y + 200 + 75, width: 160, height: 150 });
  const start = panelRect(DESKTOP, panel({ edge: "right", progress: 0.5, align: "start" })) as Rect;
  expect(start.y).toBe(c.y + 200);
  const end = panelRect(DESKTOP, panel({ edge: "right", progress: 0.5, align: "end" })) as Rect;
  expect(end.y + end.height).toBe(c.y + 500);
  const depthOnly = panelRect(DESKTOP, panel({ edge: "right", progress: 0.5, grow: "depth" })) as Rect;
  expect(depthOnly.height).toBe(300);
});

test("overshoot past 1 makes the panel a little deeper, never wider than the window", () => {
  const r = panelRect(DESKTOP, panel({ edge: "right", progress: 1.1 })) as Rect;
  expect(r.width).toBeCloseTo(352);
  expect(r.height).toBe(300);
  const huge = panelRect(DESKTOP, panel({ edge: "right", depth: 5000 })) as Rect;
  expect(huge.width).toBe(contentRect(DESKTOP).width);
});

test("zero size: a closed panel, zero depth or zero length draws the frame alone", () => {
  const frame = shellShape(DESKTOP, []).d;
  expect(shellShape(DESKTOP, [panel({ edge: "right", progress: 0 })]).d).toBe(frame);
  expect(shellShape(DESKTOP, [panel({ edge: "right", depth: 0 })]).d).toBe(frame);
  expect(shellShape(DESKTOP, [panel({ edge: "right", length: 0 })]).d).toBe(frame);
  expect(shellShape(DESKTOP, [panel({ edge: "right", progress: -0.2 })]).d).toBe(frame);
  expect(shellShape(DESKTOP, [panel({ edge: "right", progress: 0 })]).panels[0]?.rect).toBeNull();
});

test("a panel narrower than two radii gets a rounded end: both corners shrink to half its width", () => {
  const s = shellShape(DESKTOP, [panel({ edge: "right", length: 30 })]);
  expect(radii(parse(s.d))).toBe("15:0 15:0 20:1 20:1 24:1 24:1 24:1 24:1");
  expect(s.panels[0]?.corners).toEqual({ topLeft: 15, topRight: 0, bottomRight: 0, bottomLeft: 15 });
});

test("a shallow panel: the join and the panel corner share its side in proportion", () => {
  const s = shellShape(DESKTOP, [panel({ edge: "right", depth: 22, length: 300 })]);
  // переход 20 и угол 24 на стороне длиной 22: множитель 22/44
  expect(radii(parse(s.d))).toBe("10:1 10:1 12:0 12:0 24:1 24:1 24:1 24:1");
});

test("a panel at a corner joins both frame sides with concave arcs and keeps one free corner", () => {
  // уведомления: верхний правый угол
  const s = shellShape(DESKTOP, [panel({ edge: "right", offset: 0, length: 240 })]);
  expect(radii(parse(s.d))).toBe("20:1 20:1 24:0 24:1 24:1 24:1");
  expect(s.panels[0]?.corners).toEqual({ topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 24 });
  // у угла панель растёт от угла: на середине роста её верх уже на верхней стороне
  const half = panelRect(DESKTOP, panel({ edge: "right", offset: 0, length: 240, progress: 0.5 })) as Rect;
  expect(half.y).toBe(contentRect(DESKTOP).y);
  const bottom = panelRect(
    DESKTOP,
    panel({ edge: "right", offset: 812 - 240, length: 240, progress: 0.5 }),
  ) as Rect;
  const c = contentRect(DESKTOP);
  expect(bottom.y + bottom.height).toBe(c.y + c.height);
});

test("a panel the full height of its side (Catalyst) has no free corners and grows only in depth", () => {
  const c = contentRect(DESKTOP);
  const p = panel({ edge: "right", offset: 0, length: c.height, depth: 400 });
  const s = shellShape(DESKTOP, [p]);
  expect(radii(parse(s.d))).toBe("20:1 20:1 24:1 24:1");
  expect(s.panels[0]?.corners).toEqual({ topLeft: 0, topRight: 0, bottomRight: 0, bottomLeft: 0 });
  expect((panelRect(DESKTOP, { ...p, progress: 0.25 }) as Rect).height).toBe(c.height);
});

test("two panels touching on one edge: a concave step between them, no seam", () => {
  const a = panel({ id: "a", edge: "right", offset: 100, length: 200, depth: 200 });
  const b = panel({ id: "b", edge: "right", offset: 300, length: 200, depth: 360 });
  const s = shellShape(DESKTOP, [a, b]);
  const loops = parse(s.d);
  expect(loops).toHaveLength(1);
  // переходы: у рамки над a, у рамки под b и ступень между a и b
  expect(radii(loops)).toBe("20:1 20:1 20:1 24:0 24:0 24:0 24:1 24:1 24:1 24:1");
  expect(s.panels[0]?.corners).toEqual({ topLeft: 24, topRight: 0, bottomRight: 0, bottomLeft: 0 });
  expect(s.panels[1]?.corners).toEqual({ topLeft: 24, topRight: 0, bottomRight: 0, bottomLeft: 24 });
  expect(selfIntersections(loops)).toBe(0);
});

test("two panels of equal depth touching on one edge merge into one shape", () => {
  const a = panel({ id: "a", edge: "right", offset: 100, length: 200, depth: 200 });
  const b = panel({ id: "b", edge: "right", offset: 300, length: 200, depth: 200 });
  const one = panel({ id: "c", edge: "right", offset: 100, length: 400, depth: 200 });
  expect(shellShape(DESKTOP, [a, b]).d).toBe(shellShape(DESKTOP, [one]).d);
});

test("panels that cover the whole content window leave only the frame rectangle", () => {
  const c = contentRect(DESKTOP);
  const s = shellShape(DESKTOP, [panel({ edge: "left", offset: 0, length: c.height, depth: c.width })]);
  expect(s.loops).toHaveLength(0);
  expect(s.d).toBe("M-1 -1H1441V901H-1Z");
});

test("a panel across the whole window cuts the content window into two loops", () => {
  const c = contentRect(DESKTOP);
  const s = shellShape(DESKTOP, [panel({ edge: "left", offset: 300, length: 100, depth: c.width })]);
  const loops = parse(s.d);
  expect(loops).toHaveLength(2);
  expect(selfIntersections(loops)).toBe(0);
});

test("phone: a bottom sheet the full width moves the lower corners of the content window up", () => {
  const c = contentRect(PHONE);
  const s = shellShape(PHONE, [panel({ edge: "bottom", offset: 0, length: c.width, depth: 400 })]);
  const loops = parse(s.d);
  expect(radii(loops)).toBe("20:1 20:1 24:1 24:1");
  expect(s.loops[0]?.map((v) => [v.y, v.kind])).toEqual([
    [56, "window"],
    [56, "window"],
    [c.y + c.height - 400, "join"],
    [c.y + c.height - 400, "join"],
  ]);
});

test("the clip of the panel content follows the panel and its corners", () => {
  const p = panel({ edge: "right" });
  const full = panelRect(DESKTOP, p) as Rect;
  expect(panelClip(full, shellShape(DESKTOP, [p]).panels[0] as never)).toBe(
    "inset(0px 0px 0px 0px round 24px 0px 0px 24px)",
  );
  const half = shellShape(DESKTOP, [{ ...p, progress: 0.5 }]).panels[0];
  expect(panelClip(full, half as never)).toBe("inset(75px 0px 75px 160px round 24px 0px 0px 24px)");
  const closed = shellShape(DESKTOP, [{ ...p, progress: 0 }]).panels[0];
  expect(panelClip(full, closed as never)).toBe("inset(50% 50% 50% 50%)");
});

// --- свойства на случайных панелях ---

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomCase(rand: () => number): [Frame, Panel[]] {
  const f = rand() < 0.25 ? PHONE : DESKTOP;
  const c = contentRect(f);
  const edges = ["top", "right", "bottom", "left"] as const;
  const count = 1 + Math.floor(rand() * 5);
  const panels: Panel[] = [];
  for (let i = 0; i < count; i++) {
    const edge = edges[Math.floor(rand() * 4)] as Panel["edge"];
    const along = edge === "left" || edge === "right" ? c.height : c.width;
    const across = edge === "left" || edge === "right" ? c.width : c.height;
    const snap = (v: number) => (rand() < 0.5 ? Math.round(v) : v);
    const offset = rand() < 0.2 ? 0 : snap(rand() * along * 0.9);
    panels.push({
      id: `p${i}`,
      edge,
      offset,
      length: rand() < 0.15 ? along - offset : snap(1 + rand() * (along - offset)),
      depth: snap(rand() < 0.1 ? across : rand() * across * 0.7),
      radius: [0, 8, 16, 24][Math.floor(rand() * 4)] as number,
      progress: rand() < 0.3 ? 1 : rand() * 1.15,
      align: (["start", "center", "end"] as const)[Math.floor(rand() * 3)],
      grow: rand() < 0.2 ? "depth" : "both",
    });
  }
  return [f, panels];
}

test("random panels: every loop is closed, never crosses itself, and has the expected area", () => {
  const rand = rng(20261214);
  for (let n = 0; n < 400; n++) {
    const [f, panels] = randomCase(rand);
    const s = shellShape(f, panels);
    expect(s.d.endsWith("Z")).toBe(true);
    const loops = parse(s.d);
    expect(loops).toHaveLength(s.loops.length);
    expect(selfIntersections(loops), JSON.stringify(panels)).toBe(0);

    // площадь контура = окно − объединение панелей − срезанные выпуклые углы + добавленные вогнутые
    const c = contentRect(f);
    const rects = panels.map((p) => panelRect(f, p)).filter((r): r is Rect => r != null);
    let expected = c.width * c.height - unionArea(rects);
    for (const loop of s.loops) for (const v of loop) expected += (v.turn === "right" ? -1 : 1) * loss(v.r);
    const got = parse(s.d, FINE).reduce((sum, l) => sum + area(l.points), 0);
    // путь округлён до 0.01: ошибка площади — не больше полусотой на единицу периметра
    let perimeter = 0;
    for (const loop of s.loops)
      loop.forEach((v, k) => {
        const w = loop[(k + 1) % loop.length] as typeof v;
        perimeter += Math.abs(w.x - v.x) + Math.abs(w.y - v.y);
      });
    expect(Math.abs(got - expected), JSON.stringify(panels)).toBeLessThan(0.5 + 0.005 * perimeter);

    // радиусы: не больше заданных, соседние помещаются на общей стороне
    for (const loop of s.loops)
      loop.forEach((v, i) => {
        const w = loop[(i + 1) % loop.length] as typeof v;
        expect(v.r).toBeLessThanOrEqual(v.nominal + 1e-9);
        expect(v.r + w.r).toBeLessThanOrEqual(Math.abs(w.x - v.x) + Math.abs(w.y - v.y) + 1e-6);
      });
  }
});

test("random panels: the shape changes continuously with progress", () => {
  const rand = rng(7);
  for (let n = 0; n < 150; n++) {
    const [f, panels] = randomCase(rand);
    const at = (dp: number) =>
      parse(
        shellShape(
          f,
          panels.map((p) => ({ ...p, progress: Math.min(1, p.progress) + dp })),
        ).d,
        FINE,
      ).reduce((sum, l) => sum + area(l.points), 0);
    // шаг прогресса 0.001 меняет площадь панели не больше чем на 2·глубина·длина·0.001 (растут обе стороны)
    // плюс изменения скруглений; скачок формы дал бы порядки больше
    const bound = panels.reduce((sum, p) => sum + 2 * p.depth * p.length * 0.001 + 4, 0);
    expect(Math.abs(at(0.001) - at(0)), JSON.stringify(panels)).toBeLessThan(bound);
  }
});

test("the shape of the frame and six panels takes well under a millisecond", () => {
  const panels = [
    panel({ id: "catalyst", edge: "right", offset: 0, length: 812, depth: 400, progress: 0.6 }),
    panel({ id: "search", edge: "top", offset: 400, length: 560, depth: 420, progress: 0.4 }),
    panel({ id: "capture", edge: "bottom", offset: 450, length: 480, depth: 260, progress: 0.8 }),
    panel({ id: "news", edge: "left", offset: 120, length: 360, depth: 340, progress: 0.3 }),
    panel({ id: "usage", edge: "bottom", offset: 980, length: 200, depth: 180, progress: 0.9 }),
    panel({ id: "toasts", edge: "top", offset: 1060, length: 300, depth: 200, progress: 0.7 }),
  ];
  for (let i = 0; i < 200; i++) shellShape(DESKTOP, panels);
  const runs = 2000;
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) shellShape(DESKTOP, panels);
  const mean = (performance.now() - t0) / runs;
  expect(mean).toBeLessThan(0.5);
});
