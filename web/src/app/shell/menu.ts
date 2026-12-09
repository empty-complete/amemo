import { useSyncExternalStore } from "react";

/** Navigation disclosure in narrow windows: the left column above the content. */
let open = false;
const subs = new Set<() => void>();

export const menuStore = {
  set(v: boolean) {
    if (open === v) return;
    if (!v && document.getElementById("sidebar")?.contains(document.activeElement)) {
      document.querySelector<HTMLButtonElement>(".bar__menu")?.focus();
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
