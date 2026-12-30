// The two rows most pages of «Каталист» are made of, and what stands in the place of a page that did not come.
import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { travels } from "../../ui/motion/slide";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Gray, Row, Switch } from "../settings/Row";
import "./catalyst.css";

type Common = {
  ref?: Ref<HTMLDivElement>;
  label: string;
  info?: ReactNode;
  disabled?: boolean;
  fault?: string;
};

/** on — undefined while it is read: the place of the switch stands already. */
export function Toggle({
  label,
  on,
  disabled,
  set,
  ...row
}: Common & { on: boolean | undefined; set: (on: boolean) => void }) {
  return (
    <Row label={label} {...row}>
      {on === undefined ? (
        <Gray of="switch" />
      ) : (
        <Switch label={label} checked={on} disabled={disabled} onChange={set} />
      )}
    </Row>
  );
}

/** A list of a few short words. value — undefined while it is read; one that is not in the list stands first. beside —
 * a sentence between the name and the list. */
export function OneOf({
  label,
  value,
  options,
  beside,
  disabled,
  set,
  ...row
}: Common & {
  value: string | undefined;
  options: readonly (readonly [string, string])[];
  beside?: string;
  long?: boolean;
  set: (value: string) => void;
}) {
  const known = options.some(([id]) => id === value);
  return (
    <Row label={label} value={beside && <span className="catalyst__whole">{beside}</span>} {...row}>
      {value === undefined ? (
        <Gray />
      ) : (
        <Select label={label} value={value} disabled={disabled} onChange={set}>
          {!known && <option value={value}>{value}</option>}
          {options.map(([id, words]) => (
            <option key={id} value={id}>
              {words}
            </option>
          ))}
        </Select>
      )}
    </Row>
  );
}

/** A row that has just come, out of sight: the page goes to it. */
export const comeIntoView = (row: HTMLElement | null | undefined) =>
  row?.scrollIntoView?.({ block: "center", behavior: travels() ? "smooth" : "auto" });

export function Failed({ error, again }: { error: unknown; again: () => unknown }) {
  const { t } = useTranslation();
  return (
    <RegionState
      state="error"
      message={errorText(error, t("region.offline"))}
      retry={() => {
        again();
      }}
    />
  );
}
