// The crystal switcher (Figma CrystalSelect and CrystalMenu): «Все кристаллы», then the main crystal, then the others
// by name. It stands next to the author filter and looks like it; a long name is cut at 176 px with the full name in
// a tooltip. More than seven entries scroll; typing the first letters moves to an entry (React Aria).
import { Link } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";
import { SelectValue } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { PillMenu } from "../../ui/PillMenu";
import { LOOK, linkState, type Remote } from "../team/state";
import { stateText } from "../team/words";
import { type Crystal, sortCrystals, useCrystal } from "./choice";
import "./crystals.css";

const ALL = "*";

/** The exchange state of a connected team crystal: its icon, the sentence as the accessible name and, in the list,
 * the tooltip (on the trigger its Tip already says the state). */
function LinkMark({ remote, tip = true }: { remote: Remote; tip?: boolean }) {
  const { t } = useTranslation();
  const state = linkState(remote);
  const [icon, tone] = LOOK[state];
  const text = stateText(t, state);
  return (
    <span
      role="img"
      aria-label={text}
      data-tip={tip ? text : undefined}
      className="crysel__state"
      data-tone={tone}
      data-state={state}
    >
      <Icon name={icon} size={13} />
    </span>
  );
}

/** The pill with the name of a crystal and the list behind it: the switcher, and the place of a new thought
 * (CrystalTarget.tsx). */
export function CrystalPill({
  label,
  all,
  crystals,
  crystal,
  onSelect,
  className,
}: {
  /** The accessible name of the choice. */
  label: string;
  /** The entry for every crystal, null in onSelect; without it one crystal is always chosen. */
  all?: string;
  crystals: readonly Crystal[];
  crystal: Crystal | null;
  onSelect: (id: string | null) => void;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const name = crystal?.name ?? all ?? "";
  const state = crystal?.remote ? stateText(t, linkState(crystal.remote)) : "";
  const text = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  // the tooltip only when the name does not fit
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again for every name
  useLayoutEffect(() => {
    const el = text.current;
    setCut(!!el && el.scrollWidth > el.clientWidth + 1);
  }, [name]);
  const items = [
    ...(all ? [{ id: ALL, name: all }] : []),
    ...sortCrystals(crystals, i18n.language).map((c) => ({ id: c.id, name: c.name, remote: c.remote })),
  ];
  return (
    <PillMenu
      label={label}
      className={className}
      items={items}
      selectedKey={crystal?.id ?? ALL}
      onSelect={(key) => onSelect(key === ALL ? null : key)}
      tip={state ? `${name} · ${state}` : name}
      tipDisabled={!cut && !state}
      renderItem={(item, selected) => (
        <>
          <span className="crymenu__name" data-tip="">
            {item.name}
          </span>
          {"remote" in item && item.remote && <LinkMark remote={item.remote} />}
          {selected && <Icon name="check" />}
        </>
      )}
    >
      <Icon name="crystal" />
      <SelectValue className="crysel__value" ref={text}>
        {({ selectedText }) => (
          <>
            {selectedText || name}
            {/* the trigger is named by its value: the exchange state is read with the crystal's name */}
            {state && <span className="sr-only">{`, ${state}`}</span>}
          </>
        )}
      </SelectValue>
      {crystal?.remote && <LinkMark remote={crystal.remote} tip={false} />}
      <Icon name="down" className="crysel__chev" />
    </PillMenu>
  );
}

export function CrystalSelect({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { crystal, crystals, set } = useCrystal();
  return (
    <>
      <CrystalPill
        label={t("crystals.switcher")}
        all={t("crystals.all")}
        className={className}
        crystals={crystals}
        crystal={crystal}
        onSelect={set}
      />
      {/* «О кристалле» (net-8): one click from the switcher of a cloud crystal */}
      {crystal?.remote && (
        <Link
          to="/crystal/$id"
          params={{ id: crystal.id }}
          className="crysel__about"
          aria-label={t("crystals.about_page")}
          data-tip={t("crystals.about_page")}
        >
          <Icon name="info" />
        </Link>
      )}
    </>
  );
}
