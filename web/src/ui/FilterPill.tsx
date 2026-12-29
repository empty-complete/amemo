// The app's one «Фильтры» button (review queue, search, records, map): a pill with the funnel and the
// number of choices set; the choices open in a panel under it, and the panel ends with «Сбросить фильтры»
// while any is set.
import { Button as WindowButton } from "@heroui/react";
import { type ReactNode, useState } from "react";
import { Button, Dialog, DialogTrigger, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { onPhone } from "../features/settings/turn";
import { Icon } from "./icons";
import "./ui.css";
import { Window, WindowFoot } from "./Window";

export function FilterPill({
  count,
  onReset,
  children,
  className,
  placement = "bottom start",
  open,
  onOpenChange,
  sheet = false,
}: {
  /** How many choices are set (0 — none). */
  count: number;
  onReset?: () => void;
  children: ReactNode;
  className?: string;
  placement?: "bottom start" | "bottom end";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** On a phone the choices open in a sheet from below: a panel would hide what they filter. */
  sheet?: boolean;
}) {
  const { t } = useTranslation();
  const [own, setOwn] = useState(false);
  const show = (next: boolean) => {
    setOwn(next);
    onOpenChange?.(next);
  };
  const shown = open ?? own;
  const look = className ? `crysel__btn uifilter__btn ${className}` : "crysel__btn uifilter__btn";
  const name = (
    <>
      <Icon name="funnel" size={14} />
      {t("filters.title")}
      {count > 0 && <span className="uifilter__count">{count}</span>}
    </>
  );
  if (sheet && onPhone())
    return (
      <>
        <Button
          className={look}
          data-active={count > 0 || undefined}
          aria-haspopup="dialog"
          aria-expanded={shown}
          onPress={() => show(true)}
        >
          {name}
        </Button>
        <Window title={t("filters.title")} isOpen={shown} onOpenChange={show}>
          {children}
          <WindowFoot>
            {count > 0 && onReset && (
              <WindowButton size="sm" variant="ghost" onPress={onReset}>
                {t("filters.clear")}
              </WindowButton>
            )}
            {/* the focus is here, not in the first field: the keyboard of the phone stays away */}
            <WindowButton size="sm" autoFocus onPress={() => show(false)}>
              {t("filters.show")}
            </WindowButton>
          </WindowFoot>
        </Window>
      </>
    );
  return (
    <DialogTrigger isOpen={shown} onOpenChange={show}>
      <Button className={look} data-active={count > 0 || undefined}>
        {name}
      </Button>
      <Popover className="crymenu uifilter__panel" placement={placement} offset={4}>
        <Dialog className="uifilter__dialog" aria-label={t("filters.title")}>
          {children}
          {count > 0 && onReset && (
            <button type="button" className="navlink uifilter__reset" onClick={onReset}>
              {t("filters.clear")}
            </button>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

/** One choice in the panel: its name on the left, the control on the right. */
export function FilterRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="uifilter__row">
      <span>{label}</span>
      {children}
    </div>
  );
}

/** Keep the sign-in id in the searchable name, in lighter ink beside the site. */
export function filterLabel(text: string, writer?: string) {
  if (!writer?.startsWith("model:cloud-") || !text.endsWith(` · ${writer.slice(-4)}`)) return text;
  return (
    <>
      {text.slice(0, -4)}
      <span className="muted">{writer.slice(-4)}</span>
    </>
  );
}

/** A chosen filter beside the pill: its name and a cross that removes it. */
export function FilterChip({
  children,
  writer,
  onRemove,
}: {
  children: string;
  writer?: string;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <span className="uifilter__chip">
      <span data-tip="">{filterLabel(children, writer)}</span>
      <button type="button" aria-label={t("filters.remove", { name: children })} onClick={onRemove}>
        <Icon name="cross" size={12} />
      </button>
    </span>
  );
}
