// «Choose one value»: a group of rows, each with a name, an optional line under it and a tick when chosen (React Aria
// RadioGroup). Used where a person picks one of a few texts: the places of a merge of versions.
import type { ReactNode } from "react";
import { Radio, RadioGroup } from "react-aria-components";
import { Icon } from "./icons";
import "./ui.css";

export interface ChoiceOption {
  value: string;
  name: ReactNode;
  /** The text under the name: what this choice gives. */
  detail?: ReactNode;
  disabled?: boolean;
}

export function Choice({
  label,
  value,
  onChange,
  options,
  heading,
  className,
}: {
  /** The accessible name of the group. */
  label: string;
  value: string | null;
  onChange: (value: string) => void;
  options: ChoiceOption[];
  /** A visible heading over the rows (its text is usually the label). */
  heading?: ReactNode;
  className?: string;
}) {
  return (
    <RadioGroup
      aria-label={label}
      className={className ? `choice ${className}` : "choice"}
      value={value}
      onChange={onChange}
    >
      {heading && <span className="choice__head">{heading}</span>}
      {options.map((o) => (
        <Radio key={o.value} value={o.value} className="choice__opt" isDisabled={o.disabled}>
          {({ isSelected }) => (
            <>
              <span className="choice__mark" aria-hidden="true">
                {isSelected && <Icon name="check" size={14} />}
              </span>
              <span className="choice__name">{o.name}</span>
              {o.detail != null && <span className="choice__detail">{o.detail}</span>}
            </>
          )}
        </Radio>
      ))}
    </RadioGroup>
  );
}
