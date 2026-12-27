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
  close() {
    if (asked) set(null);
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => {
      subs.delete(f);
    };
  },
};

export const useFindWindow = () => useSyncExternalStore(findWindow.subscribe, () => asked);
