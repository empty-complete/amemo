// The first launch (the Pass Card, then the apps) is on the screen, or is being asked about: what opens by itself waits.
import { useSyncExternalStore } from "react";

let shown = false;
const subs = new Set<() => void>();

export function setFirstShown(value: boolean) {
  if (shown === value) return;
  shown = value;
  for (const f of subs) f();
}

export const useFirstShown = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => shown,
    () => shown,
  );
