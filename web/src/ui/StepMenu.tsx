// «⋯» with steps: a row of it either does something at once or opens the next step of the same menu, which has its name
// and the way back at the top. Closed, it computes nothing: the rows are asked for when it opens.
import { type ReactNode, useId, useRef, useState } from "react";
import { Button, Dialog, Menu, MenuItem, Popover, type PopoverProps, Separator } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Tip } from "./IconButton";
import { Icon, type IconName } from "./icons";
import "./i18n/load";
import "./ui.css";

export type MenuRow = {
  id: string;
  label: string;
  /** At the end of the row: its key. */
  keys?: string;
  /** The present choice among rows of one kind. */
  checked?: boolean;
  disabled?: boolean;
  /** The first row of a group: a line stands above it. */
  apart?: boolean;
  run?: () => void;
  /** The next step: rows, or something to read or to choose from, which closes the menu itself. */
  step?: readonly MenuRow[] | ((close: () => void) => ReactNode);
};

export function StepMenu({
  label,
  rows,
  step,
  icon = "more",
  className,
  placement = "bottom end",
  wide,
  disabled,
  aside,
  children,
}: {
  /** The name of the button, and its hint when it is an icon. */
  label: string;
  rows?: () => readonly MenuRow[];
  /** One deed and no rows: it opens at what there is to choose from. */
  step?: (close: () => void) => ReactNode;
  icon?: IconName;
  className?: string;
  placement?: PopoverProps["placement"];
  /** Its rows are whole titles, not a word or two. */
  wide?: boolean;
  disabled?: boolean;
  /** Tab goes past it: its row opens it by the right button and the menu key. */
  aside?: boolean;
  /** What the button says instead of an icon. */
  children?: ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tip text={label} isDisabled={!!children || open}>
        <Button
          ref={button}
          id={id}
          className={children ? className : `iconbtn ${className ?? ""}`}
          aria-label={children ? undefined : label}
          aria-haspopup={step ? "dialog" : "menu"}
          aria-expanded={open}
          isDisabled={disabled}
          excludeFromTabOrder={aside}
          onPress={() => setOpen(!open)}
        >
          {children ?? <Icon name={icon} />}
        </Button>
      </Tip>
      <Popover
        aria-label={label}
        triggerRef={button}
        isOpen={open}
        onOpenChange={setOpen}
        placement={placement}
        offset={4}
        className={wide ? "palette stepmenu stepmenu--wide" : "palette stepmenu"}
      >
        {step ? (
          <Dialog className="stepmenu__step" aria-label={label}>
            <div className="stepmenu__in">{step(() => setOpen(false))}</div>
          </Dialog>
        ) : (
          rows && <Steps by={id} rows={rows} close={() => setOpen(false)} />
        )}
      </Popover>
    </>
  );
}

function Steps({ by, rows, close }: { by: string; rows: () => readonly MenuRow[]; close: () => void }) {
  const { t } = useTranslation();
  // the rows of the moment it opened: a menu does not change under the pointer
  const [first] = useState(rows);
  const [path, setPath] = useState<readonly string[]>([]);
  const at = path.reduce<MenuRow | undefined>(
    (row, id) => (row ? (row.step as readonly MenuRow[]) : first).find((x) => x.id === id),
    undefined,
  );
  const list = (items: readonly MenuRow[], own?: string) => (
    <Menu
      key={own ?? ""}
      aria-label={own}
      aria-labelledby={own ? undefined : by}
      autoFocus="first"
      className="palette__list"
      disabledKeys={items.filter((x) => x.disabled).map((x) => x.id)}
      onAction={(key) => {
        const row = items.find((x) => x.id === key);
        if (row?.step) return setPath([...path, row.id]);
        close();
        row?.run?.();
      }}
    >
      {items.flatMap((row) => [
        ...(row.apart ? [<Separator key={`${row.id} line`} className="stepmenu__line" />] : []),
        <MenuItem key={row.id} id={row.id} textValue={row.label} className="palette__opt stepmenu__row">
          <span className="palette__label">{row.label}</span>
          {row.checked && <Icon name="tick" size={14} />}
          {row.keys && <kbd className="palette__meta">{row.keys}</kbd>}
          {row.step && <Icon name="chev" size={14} />}
        </MenuItem>,
      ])}
    </Menu>
  );
  if (!at) return list(first);
  return (
    <Dialog className="stepmenu__step" aria-label={at.label}>
      <Button className="palette__opt stepmenu__back" onPress={() => setPath(path.slice(0, -1))}>
        <Icon name="back" size={14} />
        <span className="sr-only">{t("menu.back")}</span>
        <span className="palette__label">{at.label}</span>
      </Button>
      {typeof at.step === "function" ? (
        <div className="stepmenu__in">{at.step(close)}</div>
      ) : (
        list(at.step ?? [], at.label)
      )}
    </Dialog>
  );
}
