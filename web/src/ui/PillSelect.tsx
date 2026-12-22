// Компактный список-плашка для строк фильтров: подпись — выбранное значение, выбранное (не «любое») подсвечено.
import type { CSSProperties, ReactNode } from "react";
import { Icon } from "./icons";
import "./ui.css";

export function PillSelect({
  label,
  value,
  onChange,
  children,
  className,
  style,
  disabled,
}: {
  label: string;
  disabled?: boolean;
  value: string;
  onChange: (v: string) => void;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <span
      className={className ? `pillsel ${className}` : "pillsel"}
      data-on={value ? "" : undefined}
      style={style}
    >
      <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
      <Icon name="chev" size={10} className="pillsel__chev" />
    </span>
  );
}
