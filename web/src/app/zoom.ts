// The size of the program: its shell enlarges the whole page, and the choice stays on this computer. A browser does it
// itself, with keys and a menu of its own.
import { useSyncExternalStore } from "react";
import { setZoom } from "../ui/desktop";
import { inApp } from "./shell/WindowControls";

const STEPS = [80, 90, 100, 110, 125, 150, 175, 200];
const KEY = "amemo.zoom";

function read() {
  try {
    const kept = Number(window.localStorage.getItem(KEY));
    return STEPS.includes(kept) ? kept : 100;
  } catch {
    return 100;
  }
}
let now = read();
const subs = new Set<() => void>();
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

function set(next: number) {
  now = next;
  try {
    if (next === 100) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, String(next));
  } catch {
    // no storage: the size lasts until the window closes
  }
  for (const f of subs) f();
  void setZoom(next / 100);
}

export const zoom = {
  /** One step larger (1) or smaller (-1); at the end of the row nothing. */
  step(by: 1 | -1) {
    const next = STEPS[STEPS.indexOf(now) + by];
    if (next) set(next);
  },
  reset() {
    if (now !== 100) set(100);
  },
  /** Once, as the page starts: the shell begins at 100 %. */
  start() {
    if (inApp && now !== 100) void setZoom(now / 100);
  },
};

export const useZoom = () => useSyncExternalStore(subscribe, () => now);
