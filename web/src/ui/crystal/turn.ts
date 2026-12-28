// Поворот Каталиста вокруг своей оси. Рисунок владельца — один кадр кристалла с шестью углами на поясе: они
// лежат на плоском эллипсе вокруг x = 64, внутри контура видны передние. Контур и глаза стоят, ходят только
// рёбра внутри: ребро рождается и гаснет на контуре, поэтому ничто не прыгает. Половина оборота даёт тот же
// рисунок, и останавливается он всегда в нём.
import { type RefObject, useEffect, useRef } from "react";

const CORNERS = [0, 51.104, 128.896, 180, 231.104, 308.896];
const RAD = Math.PI / 180;
/** Градусы между двумя кадрами, которые выглядят одинаково. */
export const HALF = 180;

/** Линии внутри контура, когда кристалл повёрнут на deg; 0 — рисунок владельца. */
export function facets(deg: number): string {
  const front = CORNERS.map((corner) => {
    const a = (corner + deg) * RAD;
    return { x: 64 + 43 * Math.cos(a), y: 77 + 3.8546 * Math.sin(a), z: Math.sin(a) };
  })
    .filter((c) => c.z > 0.02)
    .sort((a, b) => a.x - b.x)
    .map((c) => `${c.x.toFixed(2)} ${c.y.toFixed(2)}`);
  return `${front.map((c) => `M64 11 ${c} 64 118`).join("")}M21 77 ${front.join(" ")} 107 77`;
}

/** Как поворачивается одна фигура. */
export type Spin = {
  /** stands — рисунок владельца; runs — ровно, пока думает или отвечает; half — пол-оборота в покое; stops —
   * до ближайшего кадра покоя */
  mode: "stands" | "runs" | "half" | "stops";
  angle: number;
  /** градусы в секунду: сейчас и к какой скорости он идёт */
  speed: number;
  goal: number;
  /** секунды от начала пол-оборота или остановки */
  time: number;
  /** остановка: с какого угла и с какой скорости, сколько градусов и за сколько секунд */
  stop: { from: number; speed: number; way: number; lasts: number };
};
export const standing = (): Spin => ({
  mode: "stands",
  angle: 0,
  speed: 0,
  goal: 0,
  time: 0,
  stop: { from: 0, speed: 0, way: 0, lasts: 1 },
});

const HALF_S = 6;
/** Пол-оборота из покоя в покой, s от 0 до 1: разгон и остановка не видны. */
export const halfTurn = (s: number) => HALF * (s - Math.sin(2 * Math.PI * s) / (2 * Math.PI));

/** Остановка в ближайшем кадре покоя впереди; слишком близкий пропускается, иначе он встал бы рывком. */
export function brake(spin: Spin, quick: boolean) {
  const from = spin.angle % HALF;
  const near = HALF - from;
  const way = near < 15 ? near + HALF : near;
  const lasts = quick ? 0.5 : Math.min(1.2, Math.max(0.5, (2 * way) / Math.max(spin.speed, 1)));
  spin.stop = { from, speed: spin.speed, way, lasts };
  spin.mode = "stops";
  spin.time = 0;
}

/** Двигает фигуру на dt секунд. */
export function advance(spin: Spin, dt: number) {
  if (spin.mode === "stands") return;
  if (spin.mode === "runs") {
    spin.speed += (spin.goal - spin.speed) * (1 - Math.exp(-dt / 0.25));
    spin.angle = (spin.angle + spin.speed * dt) % HALF;
    return;
  }
  spin.time += dt;
  const { from, speed, way, lasts } = spin.stop;
  const s = Math.min(1, spin.time / (spin.mode === "half" ? HALF_S : lasts));
  if (s === 1) Object.assign(spin, standing());
  else if (spin.mode === "half") {
    spin.angle = halfTurn(s);
    spin.speed = (HALF / HALF_S) * (1 - Math.cos(2 * Math.PI * s));
  } else {
    spin.angle = from + way * (3 * s ** 2 - 2 * s ** 3) + speed * lasts * (s - 2 * s ** 2 + s ** 3);
    spin.speed = (way / lasts) * (6 * s - 6 * s ** 2) + speed * (1 - 4 * s + 3 * s ** 2);
  }
}

type Figure = {
  spin: Spin;
  /** на экране: ушедшая за край не рисуется */
  seen: boolean;
  draw: () => void;
  /** он встал */
  stood?: () => void;
};

// Все фигуры рисует один requestAnimationFrame, тридцать кадров в секунду; когда все стоят, не идёт ничего.
const turning = new Set<Figure>();
const FRAME_MS = 30;
let frame = 0;
let last = 0;

function tick(now: number) {
  frame = 0;
  if (!last || now - last >= FRAME_MS) {
    // после скрытого окна он продолжает с того же места, а не догоняет время
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    for (const figure of turning) {
      if (!figure.seen) continue;
      advance(figure.spin, dt);
      figure.draw();
      if (figure.spin.mode !== "stands") continue;
      turning.delete(figure);
      figure.stood?.();
    }
  }
  if (!document.hidden && [...turning].some((figure) => figure.seen)) frame = requestAnimationFrame(tick);
}
function wake() {
  if (frame || document.hidden || !turning.size || typeof requestAnimationFrame !== "function") return;
  last = 0;
  frame = requestAnimationFrame(tick);
}
if (typeof document !== "undefined") document.addEventListener("visibilitychange", wake);

const start = (figure: Figure) => {
  turning.add(figure);
  wake();
};

/** Стоит 6–10 секунд, прежде чем повернуться на пол-оборота. */
const restMs = () => 6000 + Math.random() * 4000;

/**
 * Поворачивает рёбра (line), пока состояние этого просит, и всегда возвращает их в рисунок владельца. Пишет
 * прямо в path: кадр не проходит через React. На root, пока он не стоит, есть data-turn: маленькому знаку
 * рёбра видны только тогда.
 */
export function useTurn(
  root: RefObject<HTMLElement | null>,
  line: RefObject<SVGPathElement | null>,
  {
    moves,
    speed,
    rests,
    quick,
  }: {
    /** false — стоит: спокойные и выключенные эффекты, значок, кадр для снимка */
    moves: boolean;
    /** градусы в секунду, пока длится состояние; 0 — стоит */
    speed: number;
    /** покой: иногда пол-оборота */
    rests: boolean;
    /** остановиться сразу («ошибка») */
    quick: boolean;
  },
) {
  const own = useRef<Figure | null>(null);
  useEffect(() => {
    if (!moves) return;
    const draw = () => {
      line.current?.setAttribute("d", facets(figure.spin.angle));
      root.current?.toggleAttribute("data-turn", figure.spin.mode !== "stands");
    };
    const figure: Figure = { spin: standing(), seen: true, draw };
    own.current = figure;
    const eye =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            figure.seen = entries.at(-1)?.isIntersecting ?? true;
            if (figure.seen) wake();
          })
        : null;
    if (root.current) eye?.observe(root.current);
    return () => {
      eye?.disconnect();
      turning.delete(figure);
      own.current = null;
      figure.spin = standing();
      draw();
    };
  }, [root, line, moves]);
  useEffect(() => {
    const figure = own.current;
    if (!moves || !figure) return;
    const { spin } = figure;
    if (speed) {
      spin.mode = "runs";
      spin.goal = speed;
      start(figure);
      return;
    }
    if (spin.mode === "runs" || spin.mode === "half") {
      brake(spin, quick);
      start(figure);
    }
    if (!rests) return;
    let timer = 0;
    const rest = () => {
      timer = window.setTimeout(() => {
        spin.mode = "half";
        spin.time = 0;
        start(figure);
      }, restMs());
    };
    figure.stood = rest;
    if (spin.mode === "stands") rest();
    return () => {
      window.clearTimeout(timer);
      figure.stood = undefined;
    };
  }, [moves, speed, rests, quick]);
}
