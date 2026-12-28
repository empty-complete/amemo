// The marks of the column counted and walked (FINAL 6.5): «6 изменений ↓» while some of them are out of sight, then
// «2 из 6 ↓». The marks are ins and del as they are drawn, whatever part of the record they stand in.
import { type RefObject, useEffect, useRef, useState } from "react";
import { moveMode } from "../../ui/motion/effects";

/** A removed word and the one that came in its place are one change. */
export function changesIn(column: Element): Element[][] {
  const out: Element[][] = [];
  for (const mark of column.querySelectorAll("ins, del")) {
    // a mark inside another one is a part of it
    if (mark.parentElement?.closest("ins, del")) continue;
    const last = out.at(-1);
    const before = last?.at(-1);
    if (last && before?.tagName === "DEL" && mark.tagName === "INS" && follows(before, mark)) last.push(mark);
    else out.push([mark]);
  }
  return out;
}

/** Nothing but a space stands between the two. */
function follows(a: Element, b: Element) {
  let next = a.nextSibling;
  while (next?.nodeType === Node.TEXT_NODE && !next.textContent?.trim()) next = next.nextSibling;
  return next === b;
}

/** It does not stand whole between the bar of the page and the edge of the window. */
function outOfSight(marks: readonly Element[], page: Element | null): boolean {
  const all = page?.getBoundingClientRect();
  const bar = page?.querySelector(".rec__bar[data-stuck]")?.getBoundingClientRect();
  const top = Math.max(0, bar?.bottom ?? all?.top ?? 0);
  const bottom = Math.min(window.innerHeight, all?.bottom || window.innerHeight);
  return marks.some((x) => {
    const at = x.getBoundingClientRect();
    return at.top < top || at.bottom > bottom;
  });
}

const NONE = { count: 0, at: 0, far: false };

/** what: the version, its base and whether the marks are drawn; with another one the walk begins anew. */
export function useChanges(column: RefObject<HTMLElement | null>, what: string) {
  const [state, setState] = useState(NONE);
  const at = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what says that other marks stand in the same column
  useEffect(() => {
    const el = column.current;
    if (!el) return;
    at.current = 0;
    const page = el.closest(".rec__page");
    const look = () => {
      const all = changesIn(el);
      if (at.current > all.length) at.current = 0;
      const next = { count: all.length, at: at.current, far: all.some((x) => outOfSight(x, page)) };
      setState((was) =>
        was.count === next.count && was.at === next.at && was.far === next.far ? was : next,
      );
    };
    let frame = 0;
    const soon = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(look);
    };
    for (const x of el.querySelectorAll("[data-at]")) x.removeAttribute("data-at");
    look();
    const seen = new MutationObserver(soon);
    seen.observe(el, { childList: true, subtree: true, characterData: true });
    window.addEventListener("scroll", soon, { capture: true, passive: true });
    window.addEventListener("resize", soon);
    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      window.removeEventListener("scroll", soon, true);
      window.removeEventListener("resize", soon);
    };
  }, [column, what]);
  const next = () => {
    const el = column.current;
    if (!el) return;
    const all = changesIn(el);
    if (!all.length) return;
    // the first press goes to what one does not see yet
    const far = all.findIndex((x) => outOfSight(x, el.closest(".rec__page")));
    at.current = at.current ? (at.current % all.length) + 1 : Math.max(0, far) + 1;
    for (const x of el.querySelectorAll("[data-at]")) x.removeAttribute("data-at");
    const now = all[at.current - 1] ?? [];
    for (const x of now) x.setAttribute("data-at", "");
    const still = ["fade", "still"].includes(moveMode());
    now[0]?.scrollIntoView?.({ block: "center", behavior: still ? "auto" : "smooth" });
    setState((was) => ({ ...was, count: all.length, at: at.current }));
  };
  return { ...state, next };
}
