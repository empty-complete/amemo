// One choice from a short list, as a pill (or an icon button) that opens a menu panel: the crystal switcher and the
// author filter («Все / Мои / Агентов / Каталиста») on every screen. React Aria Select: the same height, paddings and
// popover everywhere; the focus ring only for the keyboard. Typing the first letters moves to an entry.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button, ListBox, ListBoxItem, Popover, Select } from "react-aria-components";
import { Tip } from "./IconButton";
import { Icon } from "./icons";
import "./ui.css";

export type PillMenuItem = { id: string; name: string };

/** After a choice made with the pointer the browser still calls the focus given back to the trigger «visible»: the
 * last input decides whether the ring is drawn. */
function usePointerQuiet() {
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
  return {
    quiet,
    onOpenChange: (open: boolean) => setQuiet(!open && pointer.current),
    onBlur: () => setQuiet(false),
  };
}

export function PillMenu<T extends PillMenuItem>({
  label,
  items,
  selectedKey,
  onSelect,
  children,
  renderItem,
  tip,
  tipDisabled,
  className,
  buttonClassName,
  active,
  placement = "bottom start",
}: {
  /** The accessible name of the choice (and, for an icon button, of the button). */
  label: string;
  items: T[];
  selectedKey: string;
  onSelect: (id: string) => void;
  /** What the trigger shows: a pill's icon, value and chevron, or one icon. */
  children: ReactNode;
  /** One entry of the menu; the name and a check mark by default. */
  renderItem?: (item: T, selected: boolean) => ReactNode;
  tip?: string;
  tipDisabled?: boolean;
  className?: string;
  buttonClassName?: string;
  /** Marked as an active filter (something other than «all» is chosen). */
  active?: boolean;
  placement?: "bottom start" | "bottom end" | "top start" | "top end";
}) {
  const focus = usePointerQuiet();
  const button = (
    <Button
      className={buttonClassName ? `crysel__btn ${buttonClassName}` : "crysel__btn"}
      data-pointer={focus.quiet || undefined}
      data-active={active || undefined}
      onBlur={focus.onBlur}
    >
      {children}
    </Button>
  );
  return (
    <Select
      aria-label={label}
      className={className ? `crysel ${className}` : "crysel"}
      selectedKey={selectedKey}
      onOpenChange={focus.onOpenChange}
      onSelectionChange={(key) => {
        if (key != null) onSelect(String(key));
      }}
    >
      {tip ? (
        <Tip text={tip} isDisabled={tipDisabled}>
          {button}
        </Tip>
      ) : (
        button
      )}
      <Popover className="crymenu" placement={placement} offset={4}>
        <ListBox className="crymenu__list" items={items}>
          {(item) => (
            <ListBoxItem id={item.id} textValue={item.name} className="crymenu__item">
              {({ isSelected }) =>
                renderItem ? (
                  renderItem(item, isSelected)
                ) : (
                  <>
                    <span className="crymenu__name">{item.name}</span>
                    {isSelected && <Icon name="check" />}
                  </>
                )
              }
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}
