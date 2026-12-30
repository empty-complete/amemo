// One Tab stop per list. The real link stays a link, including on a modified press.
import {
  type HTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type DragItem, useDrag } from "react-aria";
import { useTranslation } from "react-i18next";
import type { components } from "../api/schema";
import { recordMark } from "../app/tabs/names";
import { besideTitle, dayText, valueBesideTitle } from "./format";
import { Icon, type IconName } from "./icons";
import { RowsMove } from "./motion/RowsMove";
import { drawTitle } from "./textMarks";
import { useFamily } from "./useFamily";
import "./i18n/load";
import "./ui.css";
import "./rows.css";

export type GridRow = {
  id: string;
  title: string;
  kind?: { code: string; word: string };
  about?: string;
  value?: string;
  /** Stands before the title in a column of its own, in every row of the list (the state of a draft). */
  lead?: ReactNode;
  /** The whole row is grey: its lead says why. */
  grey?: boolean;
  need?: ReactNode;
  merged?: boolean;
  canDrag?: boolean;
  state?: components["schemas"]["Status"];
  /** Older callers supply the place and a mark. */
  place?: ReactNode;
  mark?: ReactNode;
  at?: string;
  snippet?: ReactNode;
  /** A title with the matched letters marked. */
  heading?: ReactNode;
};

/** Spread on the link or button that opens the row. */
export type RowOpen = Pick<
  HTMLAttributes<HTMLElement>,
  | "tabIndex"
  | "onFocus"
  | "onKeyDown"
  | "onContextMenu"
  | "onPointerDown"
  | "onPointerMove"
  | "onPointerUp"
  | "onPointerCancel"
> & {
  className: string;
  /** What the tab of a record opened beside wears until its page tells (app/tabs/openBeside.ts). */
  "data-mark"?: IconName;
  onClick: (e: MouseEvent<HTMLElement>) => void;
  children: ReactNode;
};

type Common<R> = {
  open: (row: R, props: RowOpen) => ReactElement;
  menu?: (row: R) => ReactNode;
  drag?: (row: R) => DragItem[];
  after?: (row: R) => ReactNode;
};

export function RowGrid<R extends GridRow>({
  id,
  rows,
  selected,
  onSelect,
  choosing = !!selected?.size,
  links,
  open,
  menu,
  drag,
  after,
  wait = 0,
  typed,
  "aria-label": label,
  "aria-labelledby": labelledBy,
}: Common<R> & {
  id?: string;
  rows: readonly R[];
  selected?: ReadonlySet<string>;
  onSelect?: (selected: Set<string>) => void;
  choosing?: boolean;
  links?: boolean;
  wait?: number;
  /** The rows follow a word being typed: they change without a motion. */
  typed?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  const family = useFamily();
  const [active, setActive] = useState("");
  const here = rows.some((r) => r.id === active) ? active : rows[0]?.id;
  const anchor = useRef<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  if (!choosing) anchor.current = null;
  const pick = (id: string, range: boolean) => {
    const next = new Set(selected);
    const at = rows.findIndex((r) => r.id === id);
    const from = range && next.size > 0 ? rows.findIndex((r) => r.id === anchor.current) : -1;
    anchor.current = id;
    if (from >= 0) {
      for (const r of rows.slice(Math.min(from, at), Math.max(from, at) + 1)) next.add(r.id);
    } else if (!next.delete(id)) next.add(id);
    onSelect?.(next);
  };
  return (
    <ul
      ref={list}
      id={id}
      className="rowgrid"
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-busy={wait > 0 || undefined}
      data-tick={onSelect ? "" : undefined}
      data-choosing={choosing || undefined}
      data-links={links || undefined}
      data-about={rows.some((r) => r.about || r.place) || undefined}
      data-kind={rows.some((r) => r.kind || r.value) || undefined}
      data-time={rows.some((r) => r.at) || undefined}
      data-menu={menu ? "" : undefined}
      data-lead={rows.some((r) => r.lead) || undefined}
    >
      {!typed && <RowsMove list={list} order={rows.map((r) => r.id).join(" ")} />}
      {rows.map((row, i) => (
        <Row
          key={row.id}
          row={row}
          index={i}
          active={row.id === here}
          activate={() => setActive(row.id)}
          mark={row.kind && recordMark(row.kind.code, family(row.kind.code))}
          selected={!!selected?.has(row.id)}
          choosing={choosing}
          onPick={onSelect && ((range) => pick(row.id, range))}
          open={open}
          menu={choosing ? undefined : menu}
          drag={row.canDrag === false ? undefined : drag}
          after={after}
        />
      ))}
      {greyRows(wait)}
    </ul>
  );
}

export function RowsWait({ count = 7 }: { count?: number }) {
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
  index,
  active,
  activate,
  mark,
  selected,
  choosing,
  onPick,
  open,
  menu,
  drag,
  after,
}: Common<R> & {
  row: R;
  index: number;
  active: boolean;
  activate: () => void;
  mark?: IconName;
  selected: boolean;
  choosing: boolean;
  onPick?: (range: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const { dragProps, isDragging } = useDrag({
    getItems: () => drag?.(row) ?? [],
    hasDragButton: true,
    isDisabled: !drag,
  });
  const item = useRef<HTMLLIElement>(null);
  const trigger = () =>
    item.current?.querySelector<HTMLButtonElement>(
      ":scope > .rowgrid__menu button:is([aria-haspopup=menu], [aria-haspopup=true])",
    );
  useLayoutEffect(() => {
    const button = trigger();
    if (button) button.tabIndex = -1;
  });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef(false);
  const origin = useRef({ x: 0, y: 0 });
  const cancel = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const about = besideTitle(row.title, row.about) || row.place;
  const value = valueBesideTitle(row.title, row.value);
  const detail = value || besideTitle(row.title, row.kind?.word);
  const merged = row.merged;
  const away = merged || ["rejected", "deprecated", "superseded"].includes(row.state ?? "");
  return (
    <li
      {...(drag ? dragProps : {})}
      ref={item}
      className="rowgrid__row"
      data-row={row.id}
      data-away={away || row.grey || undefined}
      data-dragging={isDragging || undefined}
      data-selected={selected || undefined}
    >
      {onPick && (
        <span className="rowgrid__tick">
          <input
            type="checkbox"
            tabIndex={-1}
            className="rowgrid__chk"
            aria-label={t("select.one", { what: row.title })}
            checked={selected}
            onChange={() => {}}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onPick(e.shiftKey);
              item.current?.querySelector<HTMLElement>(".rowgrid__open")?.focus({ preventScroll: true });
            }}
          />
          <span className="uicheck__box" aria-hidden="true">
            <Icon name="tick" size={12} strokeWidth={2} />
          </span>
        </span>
      )}
      {open(row, {
        className: "rowgrid__open",
        "data-mark": mark,
        tabIndex: active ? 0 : -1,
        onFocus: activate,
        onClick: (e) => {
          if (held.current) {
            held.current = false;
            e.preventDefault();
          } else if (onPick && (choosing || e.shiftKey) && !e.ctrlKey && !e.metaKey) {
            // with Ctrl/⌘ a link opens beside this page (app/tabs/openBeside.ts, or the browser)
            e.preventDefault();
            onPick(e.shiftKey);
          }
        },
        onKeyDown: (e) => {
          const key = e.key;
          if (onPick && key === " ") {
            e.preventDefault();
            onPick(e.shiftKey);
          } else if (menu && (key === "ContextMenu" || (key === "F10" && e.shiftKey))) {
            e.preventDefault();
            trigger()?.click();
          } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) {
            const all = item.current?.parentElement?.querySelectorAll<HTMLElement>(
              ":scope > li > .rowgrid__open",
            );
            if (!all) return;
            e.preventDefault();
            const step = index + (key === "ArrowUp" ? -1 : 1);
            const next = key === "Home" ? 0 : key === "End" ? all.length - 1 : step;
            all[next]?.focus();
          }
        },
        onPointerDown: (e) => {
          held.current = false;
          if (e.pointerType !== "touch" || !(onPick || menu)) return;
          cancel();
          origin.current = { x: e.clientX, y: e.clientY };
          timer.current = setTimeout(() => {
            held.current = true;
            if (onPick) onPick(false);
            else trigger()?.click();
          }, 500);
        },
        onPointerMove: (e) => {
          if (Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > 8) cancel();
        },
        onPointerUp: cancel,
        onPointerCancel: cancel,
        onContextMenu: (e) => {
          if (!menu && !onPick) return;
          e.preventDefault();
          if (!held.current && !timer.current) trigger()?.click();
        },
        children: (
          <>
            {row.lead && <span className="rowgrid__lead">{row.lead}</span>}
            <span className="rowgrid__head">
              <span className="rowgrid__title" data-tip="">
                {row.heading ?? drawTitle(row.title)}
              </span>
              {away ? (
                <span className="rowgrid__away">{t(merged ? "grid.merged" : "grid.away")}</span>
              ) : (
                row.need && <span className="rowgrid__need">{row.need}</span>
              )}
              {row.mark}
            </span>
            {about && (
              <span className="rowgrid__about" data-tip="">
                {about}
              </span>
            )}
            {detail && (
              <span className="rowgrid__kind" data-value={!!value || undefined} data-tip="">
                {detail}
              </span>
            )}
            {row.at && (
              <time
                className="rowgrid__time"
                dateTime={row.at}
                data-tip={new Date(row.at).toLocaleString(i18n.language)}
              >
                {dayText(row.at, i18n.language, { month: "short" })}
              </time>
            )}
            {row.snippet && <span className="rowgrid__snippet">{row.snippet}</span>}
          </>
        ),
      })}
      {menu && <span className="rowgrid__menu">{menu(row)}</span>}
      {after?.(row)}
    </li>
  );
}
