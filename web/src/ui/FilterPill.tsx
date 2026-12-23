// The app's one «Фильтры» button (review queue, search, records): a pill with the funnel and the number of choices set;
// the choices open in a panel under it, and the panel ends with «Сбросить фильтры» while any is set.
import type { ReactNode } from "react";
import { Button, Dialog, DialogTrigger, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import "./ui.css";

export function FilterPill({
  count,
  onReset,
  children,
  className,
  placement = "bottom start",
  open,
  onOpenChange,
}: {
  /** How many choices are set (0 — none). */
  count: number;
  onReset?: () => void;
  children: ReactNode;
  className?: string;
  placement?: "bottom start" | "bottom end";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <DialogTrigger isOpen={open} onOpenChange={onOpenChange}>
      <Button
        className={className ? `crysel__btn uifilter__btn ${className}` : "crysel__btn uifilter__btn"}
        data-active={count > 0 || undefined}
      >
        <Icon name="funnel" size={14} />
        {t("filters.title")}
        {count > 0 && <span className="uifilter__count">{count}</span>}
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

/** A chosen filter beside the pill: its name and a cross that removes it. */
export function FilterChip({ children, onRemove }: { children: string; onRemove: () => void }) {
  const { t } = useTranslation();
  return (
    <span className="uifilter__chip">
      {children}
      <button type="button" aria-label={t("filters.remove", { name: children })} onClick={onRemove}>
        <Icon name="cross" size={12} />
      </button>
    </span>
  );
}
