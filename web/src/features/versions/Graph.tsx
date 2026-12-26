// One row of the versions picture: vertical pieces of the lines that pass, bends of forks and merges, and the dot.
// The picture repeats what the row's words say (aria-hidden): colour and shape are never the only sign.
import { GEOM, type Lane, type RowGraph, xOf } from "./lanes";

const tone = (lanes: Lane[], col: number) => lanes[col]?.tone ?? 0;
const stroke = (t: number) => (t === 0 ? "var(--lane-mine)" : `var(--lane-${t})`);

export function RowPicture({ g, lanes, width }: { g: RowGraph; lanes: Lane[]; width: number }) {
  const w = xOf(width - 1) + GEOM.pad;
  const y = GEOM.dotY;
  return (
    // the box stretches with the row; the picture fills it (an SVG alone would take its default 150 px height)
    <span className="vgraph-box" style={{ width: w }} aria-hidden="true">
      <svg className="vgraph" width={w} height="100%" aria-hidden="true" focusable="false">
        {g.segs.map((s) => (
          <line
            key={`${s.col}-${s.part}`}
            x1={xOf(s.col)}
            x2={xOf(s.col)}
            y1={s.part === "bottom" ? y : 0}
            y2={s.part === "top" ? y : "100%"}
            stroke={stroke(tone(lanes, s.col))}
            strokeDasharray={s.dotted ? "2 3" : undefined}
          />
        ))}
        {g.bends.map((b) => {
          const from = xOf(b.from);
          const to = xOf(b.to);
          const t = stroke(tone(lanes, b.from));
          return b.at === "top" ? (
            <path
              key={`t${b.from}-${b.to}`}
              d={`M${from} 0 C${from} ${y * 0.7} ${to} ${y * 0.4} ${to} ${y}`}
              stroke={t}
            />
          ) : (
            <g key={`b${b.from}-${b.to}`}>
              <path
                d={`M${to} ${y} C${to} ${y + GEOM.bendTo * 0.6} ${from} ${y + GEOM.bendTo * 0.4} ${from} ${y + GEOM.bendTo}`}
                stroke={t}
              />
              <line x1={from} x2={from} y1={y + GEOM.bendTo} y2="100%" stroke={t} />
            </g>
          );
        })}
        {g.dot &&
          (g.dot.shape === "diamond" ? (
            <rect
              x={xOf(g.dot.col) - 4.5}
              y={y - 4.5}
              width={9}
              height={9}
              transform={`rotate(45 ${xOf(g.dot.col)} ${y})`}
              className="vgraph__dot"
              fill={stroke(tone(lanes, g.dot.col))}
            />
          ) : g.dot.shape === "ring" ? (
            <circle
              cx={xOf(g.dot.col)}
              cy={y}
              r={5.5}
              className="vgraph__ring"
              stroke={stroke(tone(lanes, g.dot.col))}
            />
          ) : (
            <circle cx={xOf(g.dot.col)} cy={y} r={3.5} fill={stroke(tone(lanes, g.dot.col))} />
          ))}
      </svg>
    </span>
  );
}

/** The colour swatch of a line in the legend. */
export function Swatch({ lane }: { lane: Lane }) {
  return (
    <svg width="18" height="10" aria-hidden="true" focusable="false" className="vswatch">
      <line x1="1" x2="17" y1="5" y2="5" stroke={stroke(lane.tone)} />
    </svg>
  );
}
