// The crystal switcher (Figma CrystalSelect and CrystalMenu): «Все кристаллы», then the main crystal, then the others
// by name. It stands next to the author filter and looks like it; a long name is cut at 176 px with the full name in
// a tooltip. More than seven entries scroll; typing the first letters moves to an entry (React Aria).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, ListBox, ListBoxItem, Popover, Select, SelectValue } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { LOOK, linkState, type Remote } from "../team/state";
import { stateText } from "../team/words";
import { sortCrystals, useCrystal } from "./choice";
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
      title={tip ? text : undefined}
      className="crysel__state"
      data-tone={tone}
      data-state={state}
    >
      <Icon name={icon} size={13} />
    </span>
  );
}

export function CrystalSelect({ className }: { className?: string }) {
  const { t, i18n } = useTranslation();
  const { id, crystal, crystals, set } = useCrystal();
  const name = crystal?.name ?? t("crystals.all");
  const state = crystal?.remote ? stateText(t, linkState(crystal.remote)) : "";
  const text = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  // the tooltip only when the name does not fit
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again for every name
  useLayoutEffect(() => {
    const el = text.current;
    setCut(!!el && el.scrollWidth > el.clientWidth + 1);
  }, [name]);
  // focus comes back to the trigger when the list closes; after a choice made with the pointer the browser still
  // reports it as :focus-visible, so the last input decides whether the ring is drawn
  const pointer = useRef(false);
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    const down = () => {
      pointer.current = true;
    };
    const key = () => {
      pointer.current = false;
      setQuiet(false);
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
    };
  }, []);
  const items = [
    { id: ALL, name: t("crystals.all") },
    ...sortCrystals(crystals, i18n.language).map((c) => ({ id: c.id, name: c.name, remote: c.remote })),
  ];
  return (
    <Select
      aria-label={t("crystals.switcher")}
      className={className ? `crysel ${className}` : "crysel"}
      selectedKey={id ?? ALL}
      onOpenChange={(open) => setQuiet(!open && pointer.current)}
      onSelectionChange={(key) => {
        if (key == null) return;
        set(key === ALL ? null : String(key));
      }}
    >
      <Tip text={state ? `${name} · ${state}` : name} isDisabled={!cut && !state}>
        <Button className="crysel__btn" data-pointer={quiet || undefined} onBlur={() => setQuiet(false)}>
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
        </Button>
      </Tip>
      <Popover className="crymenu" placement="bottom start" offset={4}>
        <ListBox className="crymenu__list" items={items}>
          {(item) => (
            <ListBoxItem id={item.id} textValue={item.name} className="crymenu__item">
              {({ isSelected }) => (
                <>
                  <span className="crymenu__name">{item.name}</span>
                  {"remote" in item && item.remote && <LinkMark remote={item.remote} />}
                  {isSelected && <Icon name="check" />}
                </>
              )}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}
