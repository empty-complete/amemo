import { useSyncExternalStore } from "react";

/** The search window: every «Найти» of the program opens it here. beside — what is found opens in a new tab. */
type Asked = { beside: boolean };
let asked: Asked | null = null;
const subs = new Set<() => void>();
const set = (next: Asked | null) => {
  asked = next;
  for (const f of subs) f();
};

export const findWindow = {
  open: () => set({ beside: false }),
  openBeside: () => set({ beside: true }),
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
