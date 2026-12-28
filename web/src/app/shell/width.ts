// How wide the program is, in rem: the window ÷ its zoom. The shell of the program zooms the page, a browser does the
// same, and the size of letters set in the system changes the rem: one number holds all three. The styles of the frame
// read data-w and data-low on <html>, the parts ask useWidth.
import { useSyncExternalStore } from "react";

/** wide — the column stands beside the page; mid — it lies over it; slim — a phone, or the program zoomed far in. */
export type Width = "wide" | "mid" | "slim";
type Size = { rem: number; w: Width; low: boolean };

function measure(): Size {
  const unit = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const rem = window.innerWidth / unit;
  return { rem, w: rem > 60 ? "wide" : rem > 44 ? "mid" : "slim", low: window.innerHeight / unit < 40 };
}

let size = measure();
const subs = new Set<() => void>();
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
const mark = () => {
  document.documentElement.dataset.w = size.w;
  document.documentElement.toggleAttribute("data-low", size.low);
};
mark();
window.addEventListener("resize", () => {
  size = measure();
  mark();
  for (const f of subs) f();
});

export const widthNow = () => size.w;
export const useWidth = (): Width => useSyncExternalStore(subscribe, widthNow);
/** The width itself, for what counts its room (the strip of tabs). */
export const useRem = () => useSyncExternalStore(subscribe, () => size.rem);
