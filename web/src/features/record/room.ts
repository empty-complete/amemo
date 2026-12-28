// The room the page of a record has: it says how the panel stands beside the text (FINAL 14). It is the width of the
// main area, not of the window: the left column and the chat take their own part of it.
import { useSyncExternalStore } from "react";

/** wide: the panel stands beside the whole text; narrow: the text gets narrower for it; phone: over the whole page. */
export type Room = "wide" | "narrow" | "phone";

const PHONE = 704;
const BESIDE = 944;
/** The window in which the page scrolls as a whole (app/shell/shell.css). */
const WHOLE = "(max-width: 60rem)";

const main = () => document.getElementById("main");

function room(): Room {
  const width = main()?.clientWidth ?? 0;
  // not drawn yet
  if (!width) return "wide";
  if (width < PHONE) return "phone";
  return width < BESIDE || window.matchMedia(WHOLE).matches ? "narrow" : "wide";
}

function subscribe(changed: () => void) {
  const seen = new ResizeObserver(changed);
  const el = main();
  if (el) seen.observe(el);
  window.addEventListener("resize", changed);
  return () => {
    seen.disconnect();
    window.removeEventListener("resize", changed);
  };
}

export const useRoom = () => useSyncExternalStore(subscribe, room);
