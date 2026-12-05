import { useSyncExternalStore } from "react";

/** Navigation disclosure on the map and in narrow windows. */
let open = false;
const subs = new Set<() => void>();

export const menuStore = {
  set(v: boolean) {
    if (open === v) return;
    if (!v && document.getElementById("folders")?.contains(document.activeElement)) {
      document.querySelector<HTMLButtonElement>('button[aria-controls="folders"]')?.focus();
    }
    open = v;
    for (const s of subs) s();
  },
  get: () => open,
  subscribe(fn: () => void) {
    subs.add(fn);
    return () => subs.delete(fn);
  },
};

export const useMenuOpen = () => useSyncExternalStore(menuStore.subscribe, menuStore.get, menuStore.get);
