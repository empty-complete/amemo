// Строка настройки по образцу настроек Orca: подпись слева, значение справа. hint — только короткая заметка о
// состоянии (например, «Задано в окружении службы»), не пояснение.
import type { ReactNode } from "react";

export function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="settings__row">
      <span>
        {label}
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
