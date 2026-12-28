import { useSyncExternalStore } from "react";
import { covered } from "../covered";

/** The search window: every «Найти» of the program opens it here. beside — what is found opens in a new tab. */
type Asked = { beside: boolean };
let asked: Asked | null = null;
const subs = new Set<() => void>();
const set = (next: Asked | null) => {
  asked = next;
  for (const f of subs) f();
};

/** Over another window it does not open: that one is answered first. */
const ask = (beside: boolean) => {
  if (!covered()) set({ beside });
};

export const findWindow = {
  open: () => ask(false),
  openBeside: () => ask(true),
  /** Ctrl+K: opens and closes; with the settings open it goes to their own field. */
  key() {
    const top = [...document.querySelectorAll(".modal-overlay:not([inert])")].at(-1);
    const field = top?.querySelector<HTMLInputElement>(".setview__nav input");
    if (field) {
      field.focus();
      field.select();
    } else if (asked) findWindow.close();
    else findWindow.open();
  },
  /** run: what comes after it, when the window has given the focus back; it runs also when no window is open. */
  close(run?: () => void) {
    if (!asked) return run?.();
    set(null);
    if (run) requestAnimationFrame(run);
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => {
      subs.delete(f);
    };
  },
};

export const useFindWindow = () => useSyncExternalStore(findWindow.subscribe, () => asked);
