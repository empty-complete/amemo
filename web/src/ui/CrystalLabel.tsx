// The crystal of a record (Figma CrystalLabel): inline — in the second line of a list row or a search hit; pill — the
// value of the property «Кристалл» on the record page. A long name is cut with an ellipsis; a hint shows it in full.
import { useTranslation } from "react-i18next";
import "./ui.css";

const Gem = ({ size }: { size: 12 | 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    style={{ flexShrink: 0 }}
  >
    <path d="M8 2 13 6.2 8 14 3 6.2Z M3 6.2h10" />
  </svg>
);

export function CrystalLabel({
  name,
  variant = "inline",
  title,
}: {
  name: string;
  variant?: "inline" | "pill";
  /** Hover text; the name by default. */
  title?: string;
}) {
  const { t } = useTranslation();
  return (
    <span className={`crylabel crylabel--${variant}`} data-tip={title ?? ""}>
      <Gem size={variant === "pill" ? 16 : 12} />
      <span className="sr-only">{t("crystals.label")} </span>
      <span className="crylabel__name" data-name>
        {name}
      </span>
    </span>
  );
}
