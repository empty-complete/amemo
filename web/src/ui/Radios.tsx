// «One of several» (web/DESIGN.md): rows of 56 px with a circle, each with a name and, where it helps to choose, a
// second line under it. The inputs inside stay real radios (React Aria), so their names, their state and the arrow
// keys are those of native ones.
import type { ReactNode } from "react";
import { Radio, RadioGroup } from "react-aria-components";
import "./ui.css";

export interface RadioOption<T extends string> {
  value: T;
  label: ReactNode;
  /** The second line: what tells this one from the others. */
  detail?: ReactNode;
  /** What a reader hears in place of both lines. */
  said?: string;
  disabled?: boolean;
  /** The depth in a tree (folders): the row stands further right. */
  depth?: number;
}

export function Radios<T extends string>({
  value,
  onChange,
  options,
  children,
  labelledBy,
  label,
  row,
  rows,
  atOnce = false,
}: {
  /** null: nothing is chosen yet. */
  value: T | null;
  onChange: (value: T) => void;
  options?: readonly RadioOption<T>[];
  /** A single group whose choices stand under different headings or in different cells. */
  children?: (radio: (option: RadioOption<T>) => ReactNode) => ReactNode;
  /** The id of the visible legend that names the group; without one give label. */
  labelledBy?: string;
  label?: string;
  /** In one line (short choices of a form), not one under another. */
  row?: boolean;
  /** Existing list rows: each label draws its whole row, including its selected mark. */
  rows?: { list: string; item: string };
  /** A press is the deed itself, not a choice before a button: the chosen row can be pressed too, and the arrows only
   * walk over the rows. */
  atOnce?: boolean;
}) {
  const radio = (o: RadioOption<T>) => (
    <Radio
      key={o.value}
      value={o.value}
      isDisabled={o.disabled}
      aria-label={o.said}
      // Space comes twice: as a key and as the click the browser makes of it
      onPress={atOnce ? (e) => e.pointerType !== "keyboard" && onChange(o.value) : undefined}
      className={rows?.item ?? (row ? "uicheck" : "uicheck uiradio")}
      style={o.depth ? { paddingInlineStart: `calc(${o.depth} * 1rem + var(--s-sm))` } : undefined}
    >
      {rows ? (
        o.label
      ) : (
        <>
          <span className="uicheck__box uicheck__box--round" aria-hidden="true" />
          <span className={row ? "uicheck__text" : "uiradio__name"}>{o.label}</span>
          {/* the space is for a reader: without it the two lines are one word */}
          {o.detail != null && " "}
          {o.detail != null && <span className="uiradio__detail">{o.detail}</span>}
        </>
      )}
    </Radio>
  );
  return (
    <RadioGroup
      value={value}
      onChange={atOnce ? undefined : (v) => onChange(v as T)}
      aria-labelledby={labelledBy}
      aria-label={label}
      className={children ? undefined : (rows?.list ?? (row ? "uiradios--row" : "uiradios"))}
    >
      {children ? children(radio) : options?.map(radio)}
    </RadioGroup>
  );
}
