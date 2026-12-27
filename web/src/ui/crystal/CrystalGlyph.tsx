// Каталист — рисунок владельца (docs/superpowers/specs/assets/catalyst.svg): контур кристалла и два глаза, поле
// 128, круглые концы и стыки, цвет текста. Те же координаты, что в файле. В строке состояния (меньше 24 px)
// внутренние рёбра слились бы в пятно: только внешний контур и глаза, глаза чуть разведены, чтобы не слиться;
// передние рёбра там видны вполсилы, пока кристалл поворачивается (turn.ts).
import { useId, useRef } from "react";
import type { Tier } from "./look";
import { turned, useTurn } from "./turn";

/** Внешний контур: вершина, правый угол пояса, низ, левый угол пояса. */
export const OUTLINE = "M64 11 107 77 64 118 21 77 Z";
/** Внутренние рёбра: передние грани и пояс. */
export const INNER = "M64 11 91 80 64 118 37 80 Z M21 77 37 80 H91 L107 77";

/** Глаз: вертикальная черта или довольная дуга (^) того же размера. */
const eye = (x: number, happy: boolean) => (happy ? `M${x - 4} 65 Q${x} 57 ${x + 4} 65` : `M${x} 60 V66`);

export function CrystalGlyph({
  tier,
  edges,
  eyes,
  happy = false,
  angle = 0,
  turn = 0,
}: {
  tier: Tier;
  edges: number;
  eyes: number;
  /** Довольные глаза-дуги («готово»). */
  happy?: boolean;
  /** Неподвижный поворот, градусы: поза «думает» без движения и кадр для снимка. */
  angle?: number;
  /** Секунды на половину оборота; 0 — кристалл стоит. */
  turn?: number;
}) {
  const flat = tier === "flat";
  // при 16–20 px глаза в 12 единицах друг от друга сливаются в одну черту — разводим на 28
  const [lx, rx] = flat ? [50, 78] : [58, 70];
  const outline = useRef<SVGPathElement>(null);
  const inner = useRef<SVGPathElement>(null);
  const gap = useId();
  useTurn(outline, inner, turn, !flat);
  const lines = angle || flat ? turned(angle, !flat) : { outline: OUTLINE, inner: INNER };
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
        {/* рёбра проходят за глазами: просвет вокруг глаз той же позы */}
        <mask id={gap} maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128">
          <path d="M0 0H128V128H0Z" fill="#fff" stroke="none" />
          <path d={`M${lx} 60V66M${rx} 60V66`} stroke="#000" strokeWidth={eyes + 6} />
        </mask>
        <path ref={outline} className="cr__edges" strokeWidth={edges} d={lines.outline} />
        <path ref={inner} className="cr__inner" strokeWidth={edges} d={lines.inner} mask={`url(#${gap})`} />
        <g className="cr__eyes" strokeWidth={eyes}>
          <g className="cr__look">
            <path className="cr__eye cr__eye--l" d={eye(lx, happy)} />
            <path className="cr__eye cr__eye--r" d={eye(rx, happy)} />
          </g>
        </g>
      </g>
    </svg>
  );
}
