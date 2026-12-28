// A field of a form: its name over it and, after the press of the button, one red line under it with what is wrong.
// The button is not dead without a reason: it presses, the reason stands here and the cursor is in the field.
import { type ReactNode, useEffect, useId } from "react";
import { InfoTip } from "./InfoTip";
import "./ui.css";

/** What is wrong with a field. A new object for every press: the cursor goes to the field each time. */
export type Wrong = {
  text: string;
  /** Said before any press: the cursor stays where it is. */
  quiet?: boolean;
};

export function Field({
  label,
  info,
  wrong,
  children,
}: {
  label: string;
  /** What the small mark after the name says. */
  info?: string;
  wrong?: Wrong | null;
  /** The input, with the attributes given to it. */
  children: (input: {
    id: string;
    "aria-invalid": true | undefined;
    "aria-describedby": string | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  useEffect(() => {
    if (wrong && !wrong.quiet) document.getElementById(id)?.focus();
  }, [wrong, id]);
  return (
    <div className="uifield">
      <span className="uifield__name">
        <label htmlFor={id}>{label}</label>
        {info && <InfoTip>{info}</InfoTip>}
      </span>
      {children({
        id,
        "aria-invalid": wrong ? true : undefined,
        "aria-describedby": wrong ? `${id}-wrong` : undefined,
      })}
      {wrong && (
        <p id={`${id}-wrong`} className="fielderr" role="alert">
          {wrong.text}
        </p>
      )}
    </div>
  );
}
