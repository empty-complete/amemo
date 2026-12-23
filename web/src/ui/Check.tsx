// The app's checkbox: React Aria Checkbox with a drawn box (the native one differs between systems and themes). The
// input inside stays a real checkbox, so its name, its state and the keyboard (Space) are those of a native one.
import type { ReactNode } from "react";
import { Checkbox } from "react-aria-components";
import { Icon } from "./icons";
import "./ui.css";

export function Check({
  checked,
  onChange,
  children,
  label,
  disabled,
  className,
  indeterminate,
  look = "box",
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The visible text beside the box; without it give label. */
  children?: ReactNode;
  /** The accessible name when there is no visible text. */
  label?: string;
  disabled?: boolean;
  className?: string;
  indeterminate?: boolean;
  /** «chip»: a pill that is filled when on (a choice of several, such as languages). */
  look?: "box" | "chip";
}) {
  return (
    <Checkbox
      isSelected={checked}
      onChange={onChange}
      isDisabled={disabled}
      isIndeterminate={indeterminate}
      aria-label={label}
      className={`uicheck${look === "chip" ? " uicheck--chip" : ""}${className ? ` ${className}` : ""}`}
    >
      {({ isSelected, isIndeterminate }) => (
        <>
          {look === "chip" ? (
            isSelected && <Icon name="tick" size={12} />
          ) : (
            <span className="uicheck__box" aria-hidden="true">
              {isIndeterminate ? (
                <Icon name="minus" size={12} strokeWidth={2} />
              ) : isSelected ? (
                <Icon name="tick" size={12} strokeWidth={2} />
              ) : null}
            </span>
          )}
          {children != null && children !== false && <span className="uicheck__text">{children}</span>}
        </>
      )}
    </Checkbox>
  );
}
