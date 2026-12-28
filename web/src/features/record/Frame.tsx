// The page of a record: a column with its tools in a bar that stays, and the panel at its right (FINAL 2.3, 2.4). The
// same frame holds the record, its versions and what did not open.
import { type ReactNode, type Ref, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { sidebarStore } from "../../app/shell/sidebarRail";
import { useTabs } from "../../app/tabs/store";
import { useGiveRoom } from "./giveRoom";
import { useKeyboard } from "./keyboard";
import { useRoom } from "./room";
import "./record.css";
import "./page.css";

/** Windows in which the left column gives its room to the panel one has opened. */
const FOLDS = { from: 1008, to: 1429 };

/** stuck: the text goes under the bar; past: the title is not seen any more. */
function useBar() {
  const bar = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ stuck: false, past: false });
  useEffect(() => {
    const look = () => {
      const top = bar.current?.getBoundingClientRect();
      const text = column.current?.getBoundingClientRect();
      if (!top || !text) return;
      const title = column.current?.querySelector("h1, .title--edit")?.getBoundingClientRect();
      const stuck = top.top - text.top > 10;
      const past = stuck && !!title && title.bottom <= top.bottom;
      setAt((was) => (was.stuck === stuck && was.past === past ? was : { stuck, past }));
    };
    look();
    // the page scrolls by itself, in a narrow window the whole body does
    window.addEventListener("scroll", look, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", look, true);
  }, []);
  return { bar, column, ...at };
}

export function Frame({
  page,
  of,
  name,
  label,
  called,
  tools,
  state,
  deeds,
  beside,
  gives = true,
  top,
  into,
  gone,
  children,
}: {
  /** The page itself: the turn from reading to writing holds it in place (turn.ts). */
  page?: Ref<HTMLElement>;
  /** The record: its text, its versions and their joining are faces of one page. */
  of?: string;
  /** The name of the record: in the bar, when the title has gone and no tab says it. */
  name?: string;
  /** The id of the title. */
  label?: string;
  /** What the page is, while it has no title of its own. */
  called?: string;
  tools?: ReactNode;
  /** What the line under the title says of the text (StateLine): in the bar, for the name, when the title has gone. */
  state?: ReactNode;
  /** The named deeds of the line under the title: they stand in the bar when the title has gone. */
  deeds?: ReactNode;
  beside?: ReactNode;
  /** The left column folds for the panel: it was opened by a press, and did not come by memory. */
  gives?: boolean;
  /** Over the title and its tools: the history on a phone. */
  top?: ReactNode;
  /** The column of the text, for what draws or reads in it from elsewhere (versions/Desk.tsx). */
  into?: (column: HTMLDivElement | null) => void;
  /** Put away, joined into another or replaced: its text is grey. */
  gone?: boolean;
  children: ReactNode;
}) {
  const room = useRoom();
  useKeyboard();
  const { bar, column, stuck, past } = useBar();
  const open = !!beside;
  const rec = useGiveRoom(of, open);
  const folds = open && gives;
  useLayoutEffect(() => {
    if (!folds || window.innerWidth < FOLDS.from || window.innerWidth > FOLDS.to) return;
    sidebarStore.fold(true);
    return () => sidebarStore.fold(false);
  }, [folds]);
  const hold = useCallback(
    (el: HTMLDivElement | null) => {
      column.current = el;
      into?.(el);
    },
    [column, into],
  );
  const named = useTabs().tabs.length > 1 && room !== "phone";
  return (
    <div
      ref={rec}
      className="rec"
      data-of={of}
      data-room={room}
      data-beside={open || undefined}
      data-stuck={stuck || undefined}
    >
      <article
        ref={page}
        className="rec__page"
        aria-labelledby={label}
        aria-label={called}
        data-gone={gone || undefined}
      >
        {top && <div className="rec__top">{top}</div>}
        <div ref={bar} className="rec__bar" data-stuck={stuck || undefined}>
          <div className="rec__row">
            {past && state ? (
              <span className="rec__state">{state}</span>
            ) : (
              <span className="rec__name" aria-hidden="true">
                {past && !named && name}
              </span>
            )}
            <span className="rec__tools">
              {past && deeds}
              {tools}
            </span>
          </div>
        </div>
        <div ref={hold} className="rec__col">
          {children}
        </div>
      </article>
      {beside}
    </div>
  );
}
