// A part of the page goes to a new place: the layout changes once, then the part slides there from where it was seen.
// Nothing is laid out while it moves, and a press finds every thing in its new place at once.
import { motion, play } from "./chips";

/** Whether things travel now: not when motion is off or reduced, not on a page nobody sees. */
export const travels = () =>
  motion() === "move" && !document.hidden && typeof document.body.animate === "function";

/** The left edge of el stood at `before`; from there it slides to its place. */
export function slideFrom(el: HTMLElement, before: number, ms = 420, spring = "--sp-move"): Animation | null {
  if (!travels()) return null;
  const way = before - el.getBoundingClientRect().left;
  if (Math.abs(way) < 1) return null;
  return play(el, [{ translate: `${way}px 0` }, { translate: "0px 0" }], ms, spring);
}
