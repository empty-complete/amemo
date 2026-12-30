// What happened to the tabs, for a reader of the screen: the eye sees it in the strip. One line, polite (TabStrip.tsx).
import { useSyncExternalStore } from "react";
import { i18n } from "../i18n";

let line = "";
const subs = new Set<() => void>();

export function say(key: string, name: string) {
  const next = i18n.t(key, { name });
  // the same words again are read again only when the line has changed
  line = next === line ? `${next}\u00a0` : next;
  for (const f of subs) f();
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
export const useSaid = () => useSyncExternalStore(subscribe, () => line);
