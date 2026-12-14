// Legend of node shapes on a map of every crystal (Figma K-09): shape, then the crystal's name, in the switcher's order.
import { useTranslation } from "react-i18next";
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
      ) : (
        <path d="M11 6 8.5 10.33h-5L1 6l2.5-4.33h5Z" />
      )}
    </svg>
  );
}

export function CrystalLegend({ plan }: { plan: ShapePlan }) {
  const { t } = useTranslation();
  return (
    <ul className="crylegend" aria-label={t("crystals.legend")}>
      {plan.legend.map((row) => (
        <li key={`${row.shape} ${row.name}`}>
          <ShapeMark shape={row.shape} />
          <span>{row.others ? t("crystals.others", { count: row.others }) : row.name}</span>
        </li>
      ))}
    </ul>
  );
}
