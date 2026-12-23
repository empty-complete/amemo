// Строка настройки по образцу настроек Orca: подпись слева, значение справа. hint — только короткая заметка о
// состоянии (например, «Задано в окружении службы»); пояснение — info, за «i» рядом с подписью.
import type { ReactNode } from "react";
import { InfoTip } from "../../ui/InfoTip";
import "./switch.css";

/** info — an explanation behind «i» next to the label (not a line under it). */
export function Row({
  label,
  hint,
  info,
  wide,
  children,
}: {
  label: string;
  hint?: string;
  info?: ReactNode;
  /** a long value (a folder path): the control column takes most of the row */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={wide ? "settings__row settings__row--wide" : "settings__row"}>
      <span>
        {info ? (
          <span className="settings__label">
            {label}
            <InfoTip>{info}</InfoTip>
          </span>
        ) : (
          label
        )}
        {hint && <small className="muted">{hint}</small>}
      </span>
      <span className="settings__ctl">{children}</span>
    </div>
  );
}

/** Переключатель в строке настройки. */
export function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="settings__switch">
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="sr-only">{label}</span>
    </label>
  );
}
