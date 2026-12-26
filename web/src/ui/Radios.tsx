// The app's radio buttons: React Aria RadioGroup drawn like the shared checkbox (ui/Check.tsx), with a round box.
// The inputs inside stay real radios, so their names, their state and the arrow keys are those of native ones.
import type { ReactNode } from "react";
import { Radio, RadioGroup } from "react-aria-components";
import "./ui.css";

export function Radios<T extends string>({
  value,
  onChange,
  options,
  labelledBy,
  label,
  row,
}: {
  value: T | null;
  onChange: (value: T) => void;
  options: readonly { value: T; label: ReactNode }[];
  /** The id of the visible legend that names the group; without one give label. */
  labelledBy?: string;
  label?: string;
  /** In one line (short choices), not one under another. */
  row?: boolean;
}) {
  return (
    <RadioGroup
      value={value}
      onChange={(v) => onChange(v as T)}
      aria-labelledby={labelledBy}
      aria-label={label}
      className={row ? "uiradios uiradios--row" : "uiradios"}
    >
      {options.map((o) => (
        <Radio key={o.value} value={o.value} className="uicheck">
          <span className="uicheck__box uicheck__box--round" aria-hidden="true" />
          <span className="uicheck__text">{o.label}</span>
        </Radio>
      ))}
    </RadioGroup>
  );
}
