// Каталист — рисунок владельца (docs/superpowers/specs/assets/catalyst.svg): контур кристалла и два глаза, поле
// 128, круглые концы и стыки, цвет текста. Те же координаты, что в файле. В строке состояния (меньше 24 px)
// внутренние рёбра слились бы в пятно: только внешний контур и глаза, глаза чуть разведены, чтобы не слиться.
import type { Tier } from "./look";

/** Внешний контур: вершина, правый угол пояса, низ, левый угол пояса. */
export const OUTLINE = "M64 11 107 77 64 118 21 77 Z";
/** Внутренние рёбра: передние грани и пояс. */
export const INNER = "M64 11 91 80 64 118 37 80 Z M21 77 37 80 H91 L107 77";

export function CrystalGlyph({ tier, edges, eyes }: { tier: Tier; edges: number; eyes: number }) {
  const flat = tier === "flat";
  // при 16–20 px глаза в 12 единицах друг от друга сливаются — разводим на 22
  const [lx, rx] = flat ? [53, 75] : [58, 70];
  return (
    <svg
      className="cr__svg"
      viewBox="0 0 128 128"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <g className="cr__body">
        <path className="cr__edges" strokeWidth={edges} d={flat ? OUTLINE : `${OUTLINE} ${INNER}`} />
        {/* черта света вдвое толще ребра: бежит по контуру поверх него */}
        {!flat && <path className="cr__spark" strokeWidth={edges * 2.4} d={OUTLINE} pathLength={100} />}
        <g className="cr__eyes" strokeWidth={eyes}>
          <g className="cr__look">
            <path className="cr__eye cr__eye--l" d={`M${lx} 60 V66`} />
            <path className="cr__eye cr__eye--r" d={`M${rx} 60 V66`} />
          </g>
        </g>
      </g>
    </svg>
  );
}
