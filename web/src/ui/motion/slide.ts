// A part of the page goes to a new place: the layout changes once, then the part slides there from where it was seen.
// Nothing is laid out while it moves, and a press finds every thing in its new place at once.
import { motion, play } from "./chips";

/** Whether things travel now: not when motion is off or reduced, not on a page nobody sees. */
export const travels = () =>
  motion() === "move" && !document.hidden && typeof document.body.animate === "function";

/** Whether anything is seen to change at all: reduced motion leaves the opacity. */
const plays = () => motion() !== "still" && !document.hidden && typeof document.body.animate === "function";

/** The left edge of el stood at `before`; from there it slides to its place. */
export function slideFrom(el: HTMLElement, before: number, ms = 420, spring = "--sp-move"): Animation | null {
  if (!travels()) return null;
  const way = before - el.getBoundingClientRect().left;
  if (Math.abs(way) < 1) return null;
  return play(el, [{ translate: `${way}px 0` }, { translate: "0px 0" }], ms, spring);
}

/** It comes where it stands, by its opacity alone. */
export function fadeIn(el: HTMLElement | null | undefined, ms = 120): Animation | null {
  if (!el || !plays()) return null;
  return play(el, [{ opacity: 0 }, { opacity: 1 }], motion() === "fade" ? 120 : ms, "--ease");
}

function come(el: HTMLElement, from: string, ms: number): Animation | null {
  if (!travels()) return fadeIn(el);
  return play(
    el,
    [
      { opacity: 0, translate: from },
      { opacity: 1, translate: "0px 0" },
    ],
    ms,
    "--sp-size",
  );
}

/** It comes from so many pixels beside its place. */
export const comeFrom = (el: HTMLElement, way: number, ms: number) => come(el, `${way}px 0`, ms);

/** It rises to its place: a page, a row, a line where nothing stood. */
export const riseIn = (el: HTMLElement, way = 8, ms = 300) => come(el, `0 ${way}px`, ms);

/** It has gone from the page: a copy of it fades where it stood. Nobody presses the copy, no reader says it. place:
 * what it stood in; when that has gone as well, the whole page has, and no copy is left. */
export function fadeBehind(el: HTMLElement, ms: number, place?: Element | null) {
  if (!plays()) return;
  const at = el.getBoundingClientRect();
  // called before it goes; what stays after all (the strict mode of React only tries it) leaves no copy
  queueMicrotask(() => !el.isConnected && place?.isConnected !== false && fadeCopy(el, at, ms));
}

function fadeCopy(el: HTMLElement, at: DOMRect, ms: number) {
  const copy = el.cloneNode(true) as HTMLElement;
  for (const x of [copy, ...copy.querySelectorAll("[id], [role]")]) {
    x.removeAttribute("id");
    x.removeAttribute("role");
  }
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  Object.assign(copy.style, {
    position: "fixed",
    inset: `${at.top}px auto auto ${at.left}px`,
    zIndex: "650", // as the lines of messages (features/write/write.css)
    width: `${at.width}px`,
    height: `${at.height}px`,
    maxWidth: "none",
    maxHeight: "none",
    margin: "0",
    animation: "none",
    transition: "none",
  });
  document.body.append(copy);
  const run = play(copy, [{ opacity: 1 }, { opacity: 0 }], motion() === "fade" ? 120 : ms, "--mv-out");
  run.onfinish = () => copy.remove();
  run.oncancel = () => copy.remove();
}
