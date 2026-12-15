// Кристалл в SVG: плоский значок (16–20 px) и упрощённый объёмный (28 px и больше, и большой без WebGL2).
// Все точки — из geometry.ts; движение и цвет — crystal.css по data-state и переменным облика (look.ts).
import { useId } from "react";
import { girdleFront, pointsAttr, screen, silhouette, vertices, visibleFaces } from "./geometry";

const SIL = silhouette();
const FACES = visibleFaces();
const V = vertices();
const TOP = screen(V.top);
const BOTTOM = screen(V.bottom);
const BELT = girdleFront();
// передние вершины пояса (не края силуэта) — из них идут внутренние рёбра
const FRONT = BELT.slice(1, -1);
const CROWN = pointsAttr([TOP, ...[...BELT].reverse()]);
const PAVILION = pointsAttr([...BELT, BOTTOM]);
const GIRDLE_SCREEN_Y = BELT.reduce((s, p) => s + p[1], 0) / BELT.length;
// ядро света — чуть выше пояса, где корона шире всего
const CORE: [number, number] = [0, GIRDLE_SCREEN_Y - 0.06];
const lerp = (a: [number, number], b: [number, number], t: number): [number, number] => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];
// блик — узкий клин у левого верхнего ребра короны
type P = [number, number];
const LEFT = BELT[0] as P;
const HIGHLIGHT = pointsAttr([
  lerp(TOP, LEFT, 0.08),
  lerp(TOP, LEFT, 0.72),
  lerp(lerp(TOP, FRONT[0] as P, 0.55), LEFT, 0.42),
]);

/** Тон грани → доля света в её цвете, %. Корона светлее павильона. */
const facePercent = (kind: "crown" | "pavilion", tone: number) =>
  Math.round(kind === "crown" ? 10 + tone * 48 : 4 + tone * 26);

export function CrystalGlyph({ flat }: { flat: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const clip = `cr-clip-${id}`;
  const core = `cr-core-${id}`;
  const sweep = `cr-sweep-${id}`;
  const hl = `cr-hl-${id}`;
  return (
    <svg className="cr__svg" viewBox="-0.5 -0.5 1 1" aria-hidden="true" focusable="false">
      <defs>
        <clipPath id={clip}>
          <polygon points={pointsAttr(SIL)} />
        </clipPath>
        <radialGradient id={core} cx={CORE[0]} cy={CORE[1]} r={0.3} gradientUnits="userSpaceOnUse">
          <stop offset="0" className="cr__core-hot" />
          <stop offset="0.42" className="cr__core-mid" />
          <stop offset="1" className="cr__core-edge" />
        </radialGradient>
        <linearGradient id={hl} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.95" />
          <stop offset="1" stopColor="#fff" stopOpacity="0.05" />
        </linearGradient>
        <linearGradient id={sweep} x1="0" x2="1" y1="0" y2="0.18">
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="0.5" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon className="cr__glass" points={pointsAttr(SIL)} />
      <g clipPath={`url(#${clip})`}>
        {flat ? (
          <>
            <polygon className="cr__half cr__half--crown" points={CROWN} />
            <polygon className="cr__half cr__half--pavilion" points={PAVILION} />
          </>
        ) : null}
        <g className="cr__core">
          {/* невидимый круг задаёт центр вращения и вспышки — ядро */}
          <circle cx={CORE[0]} cy={CORE[1]} r={0.4} fill="none" />
          <ellipse cx={CORE[0]} cy={CORE[1]} rx={0.34} ry={0.4} fill={`url(#${core})`} />
          <g className="cr__swirl">
            <circle cx={CORE[0]} cy={CORE[1]} r={0.32} fill="none" />
            <ellipse
              cx={CORE[0] + 0.09}
              cy={CORE[1] - 0.05}
              rx={0.07}
              ry={0.2}
              fill={`url(#${core})`}
              transform={`rotate(28 ${CORE[0] + 0.09} ${CORE[1] - 0.05})`}
            />
          </g>
        </g>
        {!flat &&
          FACES.map((f) => (
            <polygon
              key={`${f.kind}${f.k}`}
              className={`cr__face cr__face--${f.kind}`}
              points={pointsAttr(f.pts)}
              style={{
                fill: `color-mix(in oklab, var(--cr-face-hi) ${facePercent(f.kind, f.tone)}%, var(--cr-glass))`,
              }}
            />
          ))}
        {!flat && (
          <g className="cr__sweep">
            <rect x={-0.42} y={-0.5} width={0.34} height={1} fill={`url(#${sweep})`} />
          </g>
        )}
      </g>
      {/* рёбра: пояс спереди и внутренние рёбра передних граней; затем кромка силуэта */}
      <g className="cr__edges">
        <polyline points={pointsAttr(BELT)} />
        {!flat && FRONT.map((p) => <polyline key={`t${p[0]}`} points={pointsAttr([TOP, p, BOTTOM])} />)}
      </g>
      <polygon className="cr__rim" points={pointsAttr(SIL)} />
      {!flat && <polygon className="cr__highlight" points={HIGHLIGHT} fill={`url(#${hl})`} />}
    </svg>
  );
}
