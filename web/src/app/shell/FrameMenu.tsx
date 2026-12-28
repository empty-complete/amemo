// Every menu of the frame: «…», a folder, records, the library, whose records, the tabs. A list of rows that grows out
// of its button, or stands under the row it speaks of, where the pointer was. The rows are our own inside the popover
// of React Aria, because its menu knows no grey row that can be focused, no row that leaves the menu open or turns it
// into the next one, and no × on a row.
import { type KeyboardEvent, type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Popover, type PopoverProps } from "react-aria-components";
import { flushSync } from "react-dom";
import { Icon, type IconName } from "../../ui/icons";
import { useHeld } from "../../ui/motion/useHeld";
import "./menu.css";

export interface MenuRow {
  id: string;
  label: string;
  /** Said at the right: a version, «не пуста». */
  meta?: string;
  /** The keys of the same deed: as they are drawn, and as a reader is told of them. */
  keys?: string;
  shortcut?: string;
  mark?: IconName;
  /** A row that is on or off. */
  checked?: boolean;
  /** One of several: the present one, or not. */
  current?: boolean;
  /** Grey: it can be focused and does nothing. */
  off?: boolean;
  /** The menu stays open after the press. */
  stays?: boolean;
  /** The press turns the menu into the next one: the caller gives other rows and another view. */
  into?: boolean;
  /** × at the end of the row and Delete on it. Given as undefined: a row of the same list that cannot be closed now. */
  close?: () => void;
  run: () => void;
}
export type MenuRows = (MenuRow | "-" | { head: string })[];

/** Where a menu stands and who gets the focus back. */
export interface MenuPlace {
  el: HTMLElement;
  /** Under a row: where the pointer was, from its left edge. */
  x?: number;
  /** Opened by a key: its first row is lit at once. */
  byKey: boolean;
}

/** The place of a menu for a press on its button. A press made by a key has no count of clicks. */
export const atButton = (e: MouseEvent<HTMLElement>): MenuPlace => ({
  el: e.currentTarget,
  byKey: e.detail === 0,
});

/** The place of a menu under a row, for the right button, a long press and the key of the menu. A row is its link: the
 * arrow and the tick beside it belong to the same thing. */
export function underRow(e: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>): MenuPlace {
  const el = e.currentTarget.querySelector<HTMLElement>("a") ?? e.currentTarget;
  if ("key" in e) return { el, x: 16, byKey: true };
  const { left, width } = el.getBoundingClientRect();
  // the key of the menu gives the middle of the row, or nothing, as the place of its event
  const byKey = e.button !== 2 && (e.nativeEvent as globalThis.PointerEvent).pointerType !== "touch";
  return { el, x: byKey ? 16 : Math.max(0, Math.min(width, e.clientX - left)), byKey };
}

/** Shift+F10 and the key of the menu on a row. */
export const asksMenu = (e: KeyboardEvent) => e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");

export function FrameMenu({
  place,
  label,
  rows,
  view = "",
  onClose,
  placement = "bottom start",
  className,
}: {
  /** null — closed. */
  place: MenuPlace | null;
  label: string;
  rows: MenuRows;
  /** The name of the list shown now: another name is the next menu in the same place. */
  view?: string;
  onClose: () => void;
  placement?: PopoverProps["placement"];
  className?: string;
}) {
  const shown = useHeld({ place, label, rows, view }, !!place);
  const el = shown.place?.el ?? null;
  const trigger = useMemo(() => ({ current: el }), [el]);
  // how the list came: by a key it lights its first row
  const byKey = useRef(false);
  const opened = useRef<MenuPlace | null>(null);
  if (place && opened.current !== place) byKey.current = place.byKey;
  opened.current = place;
  // the row a menu speaks of stays lit while it is open
  const spoken = place?.x === undefined ? null : place.el;
  useEffect(() => {
    spoken?.setAttribute("data-lit", "");
    return () => spoken?.removeAttribute("data-lit");
  }, [spoken]);
  // gone first, and the focus back at its thing: what is opened next returns the focus there too
  const leave = () => {
    flushSync(onClose);
    el?.focus({ preventScroll: true });
  };
  const press = (row: MenuRow, key: boolean) => {
    byKey.current = key;
    if (row.off) return;
    if (!row.stays && !row.into) leave();
    row.run();
  };
  return (
    <Popover
      triggerRef={trigger}
      isOpen={!!place}
      onOpenChange={(open) => !open && onClose()}
      placement={placement}
      crossOffset={shown.place?.x ?? 0}
      offset={6}
      containerPadding={8}
      aria-label={shown.label}
      className={className ? `crymenu fmenu ${className}` : "crymenu fmenu"}
    >
      <Rows
        key={shown.view}
        label={shown.label}
        rows={shown.rows}
        byKey={byKey.current}
        onPress={press}
        onLeave={leave}
      />
    </Popover>
  );
}

function roleOf({ current, checked }: MenuRow) {
  if (current !== undefined) return { role: "menuitemradio", "aria-checked": current };
  if (checked !== undefined) return { role: "menuitemcheckbox", "aria-checked": checked };
  return { role: "menuitem" };
}

/** With Ctrl these open a window (keys.ts): the menu gives its place to it, and the key goes on. */
const WINDOWS = ["KeyK", "KeyP", "KeyT", "Comma"];

function Rows({
  label,
  rows,
  byKey,
  onPress,
  onLeave,
}: {
  label: string;
  rows: MenuRows;
  byKey: boolean;
  onPress: (row: MenuRow, byKey: boolean) => void;
  onLeave: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const all = () => [...(box.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the list appears
  useLayoutEffect(() => {
    const items = all();
    const first = items.find((el) => el.dataset.current !== undefined) ?? items[0];
    ((byKey && first) || box.current)?.focus({ preventScroll: true });
  }, []);
  /** The row goes; the next one of its kind takes the focus before that: Delete closes one after another. */
  const closeRow = (row: MenuRow) => {
    const items = all().filter((el) => el.parentElement?.className === "fmenu__with");
    const at = items.findIndex((el) => el.dataset.row === row.id);
    (items[at + 1] ?? items[at - 1] ?? box.current)?.focus({ preventScroll: true });
    row.close?.();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const items = all();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = (n: number) => items[(n + items.length) % items.length]?.focus();
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    if (e.key === "ArrowDown") to(at + 1);
    else if (e.key === "ArrowUp") to(at < 0 ? -1 : at - 1);
    else if (e.key === "Home") to(0);
    else if (e.key === "End") to(-1);
    else if (e.key === "Delete") {
      const id = items[at]?.dataset.row;
      const row = rows.find((r): r is MenuRow => typeof r === "object" && "id" in r && r.id === id);
      if (!row?.close) return;
      closeRow(row);
    } else if (plain && e.key.length === 1 && e.key !== " ") {
      // a letter jumps to the next row that begins with it
      const letter = e.key.toLocaleLowerCase();
      const after = [...items.slice(at + 1), ...items.slice(0, at + 1)];
      after.find((el) => el.textContent?.toLocaleLowerCase().startsWith(letter))?.focus();
    } else if (!plain && WINDOWS.includes(e.code)) return onLeave();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div
      ref={box}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      className="fmenu__list"
      onKeyDown={onKeyDown}
      onPointerLeave={(e) => {
        if (e.pointerType !== "touch") box.current?.focus({ preventScroll: true });
      }}
    >
      {rows.map((row, i) => {
        // biome-ignore lint/suspicious/noArrayIndexKey: a line has no name of its own, and the lines keep their order
        if (row === "-") return <hr key={`line${i}`} className="fmenu__line" />;
        if ("head" in row)
          return (
            <p key="head" className="fmenu__head" aria-hidden="true">
              {row.head}
            </p>
          );
        const button = (
          <button
            key={row.id}
            type="button"
            {...roleOf(row)}
            tabIndex={-1}
            aria-disabled={row.off || undefined}
            aria-haspopup={row.into ? "menu" : undefined}
            aria-keyshortcuts={row.shortcut}
            data-row={row.id}
            data-current={row.current || undefined}
            className="fmenu__row"
            onPointerMove={(e) => {
              if (e.pointerType !== "touch" && document.activeElement !== e.currentTarget)
                e.currentTarget.focus({ preventScroll: true });
            }}
            onClick={(e) => onPress(row, e.detail === 0)}
          >
            {row.mark && <Icon name={row.mark} className="fmenu__mark" data-mark={row.mark} />}
            <span className="fmenu__name">{row.label}</span> {row.meta && <small>{row.meta}</small>}
            {row.keys && <small aria-hidden="true">{row.meta ? ` · ${row.keys}` : row.keys}</small>}
            {(row.current ?? row.checked) && <Icon name="tick" className="fmenu__tick" />}
            {row.into && <Icon name="chev" className="fmenu__into" />}
          </button>
        );
        if (!("close" in row)) return button;
        return (
          <div key={row.id} className="fmenu__with" role="none">
            {button}
            {/* a reader and the keyboard close with Delete */}
            {row.close && (
              <span className="fmenu__x" aria-hidden="true">
                <button type="button" tabIndex={-1} onClick={() => closeRow(row)}>
                  <Icon name="close" />
                </button>
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
