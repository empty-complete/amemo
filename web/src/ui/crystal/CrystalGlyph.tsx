// Каталист — рисунок владельца (docs/superpowers/specs/assets/catalyst.svg): контур кристалла и два глаза,
// поле 128, круглые концы и стыки, цвет текста. Те же координаты, что в файле. Меньше 24 px внутренние рёбра
// слились бы в пятно: они видны, только пока кристалл поворачивается (turn.ts), а глаза чуть разведены, чтобы
// не слиться.
import { type RefObject, useId } from "react";
import { strokes, type Tier } from "./look";
import { facets } from "./turn";

/** Внешний контур: вершина, правый угол пояса, низ, левый угол пояса. Он не меняется никогда. */
export const OUTLINE = "M64 11 107 77 64 118 21 77Z";

/** Глаз: вертикальная черта или довольная дуга (^) того же размера. */
const eye = (x: number, happy: boolean) => (happy ? `M${x - 3} 65Q${x} 57.5 ${x + 3} 65` : `M${x} 60V66`);

export function CrystalGlyph({
  size,
  tier,
  happy,
  angle,
  line,
}: {
  size: number;
  tier: Tier;
  /** Довольные глаза-дуги («готово»). */
  happy: boolean;
  /** Поворот неподвижного кадра, градусы. */
  angle: number;
  /** Рёбра внутри: у живой фигуры их пишет turn.ts. */
  line: RefObject<SVGPathElement | null>;
}) {
  const flat = tier === "flat";
  const stroke = strokes(size);
  // при 16–20 px глаза в 12 единицах друг от друга сливаются в одну черту — разводим на 28
  const [left, right] = flat ? [50, 78] : [58, 70];
  const gap = useId();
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
      {/* рёбра проходят за глазами: просвет вокруг глаз */}
      <mask id={gap} maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128">
        <path d="M0 0H128V128H0Z" fill="#fff" stroke="none" />
        <path
          d={`M${left} 60V66M${right} 60V66`}
          stroke="#000"
          strokeWidth={stroke.eyes + (flat ? 2 * stroke.inner : 6)}
        />
      </mask>
      <path className="cr__edges" strokeWidth={stroke.edges} d={OUTLINE} />
      <path
        ref={line}
        className="cr__inner"
        strokeWidth={stroke.inner}
        d={facets(angle)}
        mask={`url(#${gap})`}
      />
      <g strokeWidth={stroke.eyes}>
        <path className="cr__eye cr__eye--l" d={eye(left, happy)} />
        <path className="cr__eye cr__eye--r" d={eye(right, happy)} />
      </g>
    </svg>
  );
}
