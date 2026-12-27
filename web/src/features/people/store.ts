// The page of one person (net-4): opened by a press on a name anywhere (PersonName) and from «Люди». The root holds
// the lazy dialog; «on» is set there only for the person of their own app: elsewhere a name is plain text.
import { useSyncExternalStore } from "react";

const subs = new Set<() => void>();
const emit = () => {
  for (const f of subs) f();
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

let shown: string | null = null;
let on = false;

export const personPage = {
  open(who: string) {
    if (!on) return;
    shown = who;
    emit();
  },
  close() {
    shown = null;
    emit();
  },
  /** The root says whether «Люди» exist here: only the person of their own app. */
  enable(value: boolean) {
    if (on === value) return;
    on = value;
    if (!on) shown = null;
    emit();
  },
  /** For the command «Люди»: outside of a component. */
  enabled: () => on,
};

export const usePersonPage = () => useSyncExternalStore(subscribe, () => shown);
export const usePeopleOn = () => useSyncExternalStore(subscribe, () => on);
