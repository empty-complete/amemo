// The marks of the column counted and walked (FINAL 6.5): a step brings the first one into view, «6 изменений ↓» stands
// while some of them are out of sight, then «2 из 6 ↓». The marks are ins and del as they are drawn, whatever part of
// the record they stand in.
import { useEffect, useRef, useState } from "react";
import { moveMode } from "../../ui/motion/effects";
import { scrollBox } from "../record/turn";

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

/** The bar of the page with a little air, and as much air at the bottom of the window. */
const UNDER = 56;
const OVER = 24;

/** The first change stands at a third of the page, at once, unless one sees it already. False: no mark is drawn yet. */
function bring(el: HTMLElement): boolean {
  const page = el.closest<HTMLElement>(".rec__page");
  const [first] = changesIn(el);
  const mark = first?.[0]?.getBoundingClientRect();
  if (!page || !mark) return false;
  const box = scrollBox(page);
  // where the whole window scrolls, the head of the program stands over the page, and its last line under it
  const head = Number.parseFloat(getComputedStyle(box).scrollPaddingTop) || 0;
  const card = page.querySelector(".vcard__head")?.clientHeight ?? 0;
  const top = Math.max(0, box.getBoundingClientRect().top) + head;
  const bottom = Math.min(window.innerHeight - head, box.getBoundingClientRect().bottom);
  if (mark.top < top + UNDER + card || mark.bottom > bottom - OVER)
    box.scrollTop += mark.top - top - (bottom - top) * 0.3;
  return true;
}

const NONE = { count: 0, at: 0, far: false };

/** The marks in el, the column. step: the chosen version and its base; marks: whether they are drawn; covered: the rows of
 * a phone lie over the text. */
export function useChanges(
  el: HTMLElement | null,
  { step, marks, covered }: { step: string | undefined; marks: boolean; covered: boolean },
) {
  const [state, setState] = useState(NONE);
  const at = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: with other marks in the same column the walk begins anew
  useEffect(() => {
    if (!el) return setState(NONE);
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
    // the page draws the text of the step after this
    soon();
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
  }, [el, step, marks]);
  const brought = useRef<string>(undefined);
  useEffect(() => {
    if (!step) brought.current = undefined;
    if (!el || !step || covered || brought.current === step) return;
    // the first time the marks may come after the text: what draws them is still on its way
    const look = () => {
      if (marks && !bring(el)) return;
      brought.current = step;
      seen.disconnect();
    };
    let frame = requestAnimationFrame(look);
    const seen = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(look);
    });
    seen.observe(el, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
    };
  }, [el, step, marks, covered]);
  const next = () => {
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
