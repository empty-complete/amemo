// Поворот Каталиста: рисунок владельца — поза покоя кристалла с шестью углами на поясе. Углы лежат на плоском
// эллипсе вокруг x = 64, четыре нарисованных — передние. Поворот двигает углы; вершина, низ и глаза стоят.
// Половина оборота возвращает тот же рисунок, поэтому кристалл всегда останавливается в позе владельца.
import { type RefObject, useEffect, useRef } from "react";

const RX = 43;
/** Угол пояса, нарисованный на x = 91, и высота, на которую он ниже крайних (77 и 80 в файле). */
const CORNER = Math.acos(27 / RX);
const RY = 3 / Math.sin(CORNER);
const BELT = [0, CORNER, Math.PI - CORNER, Math.PI, Math.PI + CORNER, 2 * Math.PI - CORNER];
/** Градусы между двумя одинаковыми позами. */
export const HALF = 180;

type Corner = { x: number; y: number; z: number };
const at = (c: Corner) => `${+c.x.toFixed(2)} ${+c.y.toFixed(2)}`;

/** Линии кристалла, повёрнутого на deg: внешний контур и передние рёбра с поясом (в малом знаке — без пояса). */
export function turned(deg: number, belt = true): { outline: string; inner: string } {
  const corners = BELT.map((a): Corner => {
    const t = a + (deg * Math.PI) / 180;
    return { x: 64 + RX * Math.cos(t), y: 77 + RY * Math.sin(t), z: Math.sin(t) };
  });
  const left = corners.reduce((a, b) => (b.x < a.x ? b : a));
  const right = corners.reduce((a, b) => (b.x > a.x ? b : a));
  const front = corners.filter((c) => c !== left && c !== right && c.z > 0).sort((a, b) => a.x - b.x);
  const edges = front.map((c) => `M64 11 ${at(c)} 64 118`);
  if (belt) edges.push(`M${[left, ...front, right].map(at).join(" ")}`);
  return { outline: `M64 11 ${at(right)} 64 118 ${at(left)} Z`, inner: edges.join(" ") };
}

/** Замедление к концу: остановка в позе покоя не видна рывком. */
const settle = (k: number) => 1 - (1 - k) ** 3;
const STOP_MS = 700;

/**
 * Поворачивает линии, пока period > 0 (секунды на половину оборота), и доводит их до позы покоя, когда поворот
 * больше не нужен. Глаза не трогает. Пишет прямо в path: кадр не проходит через React.
 */
export function useTurn(
  outline: RefObject<SVGPathElement | null>,
  inner: RefObject<SVGPathElement | null>,
  period: number,
  belt: boolean,
) {
  // номер поворота: остановка прежнего уступает новому
  const run = useRef(0);
  useEffect(() => {
    if (!period || typeof requestAnimationFrame !== "function") return;
    const draw = (deg: number) => {
      const lines = turned(deg, belt);
      outline.current?.setAttribute("d", lines.outline);
      inner.current?.setAttribute("d", lines.inner);
    };
    const mine = ++run.current;
    let deg = 0;
    let last = 0;
    let frame = requestAnimationFrame(function go(now) {
      // после скрытого окна кристалл продолжает с того же места, а не догоняет время
      const step = last ? Math.min(now - last, 50) : 0;
      deg = (deg + (step * HALF) / (period * 1000)) % HALF;
      last = now;
      draw(deg);
      frame = requestAnimationFrame(go);
    });
    return () => {
      cancelAnimationFrame(frame);
      const from = deg;
      let start = 0;
      requestAnimationFrame(function stop(now) {
        if (run.current !== mine || !outline.current) return;
        start ||= now;
        const k = Math.min(1, (now - start) / STOP_MS);
        draw(k < 1 ? from + (HALF - from) * settle(k) : 0);
        if (k < 1) requestAnimationFrame(stop);
      });
    };
  }, [outline, inner, period, belt]);
}
