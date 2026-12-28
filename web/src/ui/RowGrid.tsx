// The one grid of the lists: a tick, the kind, the title with its place under it, the state, the time and a
// menu. The columns are fixed, so they line up in every list; the form follows the width of the list, not of
// the window (rows.css): right on a page, in a side panel and on a phone. A column no row needs takes no place.
import { type MouseEvent, type ReactElement, type ReactNode, useRef } from "react";
import { type DragItem, useDrag } from "react-aria";
import { useTranslation } from "react-i18next";
import type { components } from "../api/schema";
import { inApp } from "../app/shell/WindowControls";
import { tabs } from "../app/tabs/store";
import type { Family } from "./families";
import { Icon } from "./icons";
import { RelativeTime } from "./RelativeTime";
import { StatusText } from "./StatusText";
import { useFamily } from "./useFamily";
import "./ui.css";
import "./rows.css";

export type GridRow = {
  id: string;
  title: string;
  /** The code gives the colour of the dot, the word says it. */
  kind?: { code: string; word: string };
  /** The muted second line: elements (the crystal, what it is about, the folder, the version word); a dot
   * goes between them. */
  place?: ReactNode;
  state?: components["schemas"]["Status"];
  /** A second icon beside the state (RowSyncMark): its word is for screen readers and on hover. */
  mark?: ReactNode;
  /** ISO time. */
  at?: string;
  /** Of a record with one: it stands instead of the kind. */
  value?: string;
  /** A title with the matched letters marked. */
  heading?: ReactNode;
};

/** For the part of a row that opens it: give all of it to a Link, or to a button when there is no address. */
export type RowOpen = {
  className: string;
  onClick: (e: MouseEvent<HTMLElement>) => void;
  children: ReactNode;
};

type Common<R> = {
  open: (row: R, props: RowOpen) => ReactElement;
  menu?: (row: R) => ReactNode;
  drag?: (row: R) => DragItem[];
};

/** A new tab behind the present page. */
export function openBehind(href: string, name: string) {
  if (inApp) tabs.open(href, { name, mark: "file" });
  else window.open(href, "_blank", "noopener");
}

export function RowGrid<R extends GridRow>({
  rows,
  links,
  selected,
  onSelect,
  open,
  menu,
  drag,
  wait = 0,
  "aria-label": label,
  "aria-labelledby": labelledBy,
}: Common<R> & {
  rows: readonly R[];
  /** The rows of a line of links: one line of 40 px each, without a box. */
  links?: boolean;
  /** ids of the ticked rows. */
  selected?: ReadonlySet<string>;
  /** There — the rows can be ticked: the box, Ctrl/⌘ with a click; Shift takes the rows between. */
  onSelect?: (selected: Set<string>) => void;
  /** So many grey rows after the others: the next page is on its way. */
  wait?: number;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  const family = useFamily();
  const anchor = useRef<string | null>(null);
  const pick = (id: string, range: boolean) => {
    const next = new Set(selected);
    const at = rows.findIndex((r) => r.id === id);
    // a range starts at the row clicked before; nothing is ticked any more — there is no such row
    const from = range && next.size > 0 ? rows.findIndex((r) => r.id === anchor.current) : -1;
    anchor.current = id;
    if (from >= 0) {
      for (const r of rows.slice(Math.min(from, at), Math.max(from, at) + 1)) next.add(r.id);
    } else if (!next.delete(id)) next.add(id);
    onSelect?.(next);
  };
  return (
    <ul
      className="rowgrid"
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-busy={wait > 0 || undefined}
      data-links={links || undefined}
      data-tick={onSelect ? "" : undefined}
      data-kind={rows.some((r) => r.kind || r.value) ? "" : undefined}
      data-state={rows.some((r) => r.state || r.mark) ? "" : undefined}
      data-time={rows.some((r) => r.at) ? "" : undefined}
      data-menu={menu ? "" : undefined}
    >
      {rows.map((row) => (
        <Row
          key={row.id}
          row={row}
          family={row.kind && family(row.kind.code)}
          selected={!!selected?.has(row.id)}
          onPick={onSelect && ((range) => pick(row.id, range))}
          open={open}
          menu={menu}
          drag={drag}
        />
      ))}
      {greyRows(wait)}
    </ul>
  );
}

/** The list before its first answer, for RegionState: rows of the same height, so nothing jumps. */
export function RowsWait({ count = 8 }: { count?: number }) {
  return (
    <ul className="rowgrid" aria-hidden="true">
      {greyRows(count)}
    </ul>
  );
}

const greyRows = (count: number) =>
  [...Array(count).keys()].map((n) => <li key={`wait ${n}`} className="rowgrid__wait" aria-hidden="true" />);

function Row<R extends GridRow>({
  row,
  family,
  selected,
  onPick,
  open,
  menu,
  drag,
}: Common<R> & {
  row: R;
  family?: Family;
  selected: boolean;
  onPick?: (range: boolean) => void;
}) {
  const { t } = useTranslation();
  const { dragProps, isDragging } = useDrag({
    getItems: () => drag?.(row) ?? [],
    // a click and the keys open the row; the keyboard moves a record by its menu, not by a drag
    hasDragButton: true,
    isDisabled: !drag,
  });
  return (
    <li
      {...(drag ? dragProps : {})}
      className="rowgrid__row"
      data-row={row.id}
      data-dragging={isDragging || undefined}
      data-selected={selected || undefined}
    >
      {onPick && (
        <span className="rowgrid__tick">
          {/* a native box over the whole cell: its click carries Shift, a click on a label may not */}
          <input
            type="checkbox"
            className="rowgrid__chk"
            aria-label={t("select.one", { what: row.title })}
            checked={selected}
            onChange={() => {}}
            // a press on the box is a choice, not the start of a drag of the row
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onPick(e.shiftKey);
            }}
          />
          <span className="uicheck__box" aria-hidden="true">
            <Icon name="tick" size={12} strokeWidth={2} />
          </span>
        </span>
      )}
      {open(row, {
        className: "rowgrid__open",
        onClick: (e) => {
          // Ctrl/⌘ and Shift choose the row instead of opening it
          if (!onPick || !(e.ctrlKey || e.metaKey || e.shiftKey)) return;
          e.preventDefault();
          e.stopPropagation();
          onPick(e.shiftKey);
        },
        children: (
          <>
            {(row.value || row.kind) && (
              <span
                className="rowgrid__kind"
                data-family={row.value ? undefined : family}
                data-value={!!row.value || undefined}
                title={row.value ?? row.kind?.word}
              >
                {row.value || row.kind?.word}
              </span>
            )}
            <span className="rowgrid__title" title={row.title}>
              {row.heading ?? row.title}
            </span>
            <span className="rowgrid__place">{row.place}</span>
            {(row.state || row.mark) && (
              <span className="rowgrid__state">
                {row.mark}
                {row.state && <StatusText status={row.state} compact />}
              </span>
            )}
            {row.at && (
              <span className="rowgrid__time">
                <RelativeTime at={row.at} />
              </span>
            )}
          </>
        ),
      })}
      {menu && <span className="rowgrid__menu">{menu(row)}</span>}
    </li>
  );
}
