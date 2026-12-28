// The left column collapsed to an icon rail (desktop only): one flag for every screen, kept on this device.
import { useSyncExternalStore } from "react";

const KEY = "amemo.sidebar.rail";

const read = () => {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};

let rail = read();
/** A page needs the room now («Версии» beside a text): not saved, the column comes back with the end of it. */
let folded = false;
const subs = new Set<() => void>();
const emit = () => {
  for (const s of subs) s();
};

export const sidebarStore = {
  get: () => rail || folded,
  set(v: boolean) {
    if (rail === v && !folded) return;
    const was = sidebarStore.get();
    // a press on the button of the column wins over the page
    folded = false;
    rail = v;
    try {
      if (v) window.localStorage.setItem(KEY, "1");
      else window.localStorage.removeItem(KEY);
    } catch {
      // no storage: the state lasts until the window closes
    }
    if (was !== v) emit();
  },
  fold(v: boolean) {
    if (folded === v) return;
    folded = v;
    if (!rail) emit();
  },
  toggle: () => sidebarStore.set(!sidebarStore.get()),
  /** Read the saved flag again (another window changed it, or a test reset storage). */
  reload() {
    const next = read();
    if (next === rail) return;
    rail = next;
    emit();
  },
  subscribe(fn: () => void) {
    subs.add(fn);
    return () => {
      subs.delete(fn);
    };
  },
};

if (typeof window !== "undefined")
  window.addEventListener("storage", (e) => {
    if (e.key === KEY || e.key === null) sidebarStore.reload();
  });

export const useSidebarRail = () =>
  useSyncExternalStore(sidebarStore.subscribe, sidebarStore.get, sidebarStore.get);

/** The rail is drawn only in a wide window (sidebar.css, min-width 60.001rem); a phone ignores the saved flag. */
const NARROW = "(max-width: 60rem)";
function subscribeNarrow(f: () => void) {
  const mq = typeof window.matchMedia === "function" ? window.matchMedia(NARROW) : null;
  mq?.addEventListener?.("change", f);
  return () => mq?.removeEventListener?.("change", f);
}
const narrow = () => typeof window.matchMedia === "function" && window.matchMedia(NARROW).matches;

/** The column is drawn as the icon rail now: the saved flag in a wide window. */
export function useRailDrawn(): boolean {
  const rail = useSidebarRail();
  const isNarrow = useSyncExternalStore(subscribeNarrow, narrow, () => false);
  return rail && !isNarrow;
}
