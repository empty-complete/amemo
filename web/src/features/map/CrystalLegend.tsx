// Legend of node shapes on a map of every crystal (Figma K-09): shape, then the crystal's name, in the switcher's order.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { MapNode } from "./model";
import type { Shape, ShapePlan } from "./shapes";

export function ShapeMark({ shape }: { shape: Shape }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
      className="crylegend__mark"
    >
      {shape === "circle" ? (
        <circle cx="6" cy="6" r="5" />
      ) : shape === "diamond" ? (
        <path d="M6 0 12 6 6 12 0 6Z" />
      ) : shape === "square" ? (
        <rect x="1.5" y="1.5" width="9" height="9" rx="1.5" />
      ) : shape === "triangle" ? (
        <path d="M6 1 11.5 10.5H.5Z" />
      ) : shape === "down" ? (
        <path d="M6 11 11.5 1.5H.5Z" />
      ) : shape === "pentagon" ? (
        <path d="M6 .5 11.23 4.3 9.23 10.45H2.77L.77 4.3Z" />
      ) : shape === "spark" ? (
        <path d="M6 .6 7.47 4.38 11.52 4.61 8.38 7.17 9.41 11.09 6 8.9 2.59 11.09 3.62 7.17.48 4.61 4.53 4.38Z" />
      ) : shape === "cross" ? (
        <path d="M4.2 1h3.6v3.2H11v3.6H7.8V11H4.2V7.8H1V4.2h3.2Z" />
      ) : (
        <path d="M11 6 8.5 10.33h-5L1 6l2.5-4.33h5Z" />
      )}
    </svg>
  );
}

export function CrystalLegend({ plan, nodes }: { plan: ShapePlan; nodes: readonly MapNode[] }) {
  const { t } = useTranslation();
  const rows = useMemo(() => {
    const visible = new Set<string>();
    for (const node of nodes) if (node.crystal) visible.add(node.crystal);
    return plan.legend(visible);
  }, [plan, nodes]);
  if (!rows.length) return null;
  return (
    <ul className="crylegend" aria-label={t("crystals.legend")}>
      {rows.map((row) => (
        <li key={`${row.shape} ${row.name}`}>
          <ShapeMark shape={row.shape} />
          <span data-tip="">{row.others ? t("crystals.others", { count: row.others }) : row.name}</span>
        </li>
      ))}
    </ul>
  );
}
