// The round «!» on the tab of a page whose text waits for its person: refused, over a record that has changed, or in a
// crystal that is closed to them. Sessions.tsx, which knows the texts, says which pages these are (ownDraft.textAt).
import { useSyncExternalStore } from "react";
import { textAt } from "./ownDraft";
import { pageOf, type Tab } from "./store";

let now = "[]";
const subs = new Set<() => void>();
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

export function tellTroubled(texts: string[]) {
  const next = JSON.stringify(texts);
  if (next === now) return;
  now = next;
  for (const f of subs) f();
}

export function useTroubled(): (tab: Tab) => boolean {
  const texts = JSON.parse(useSyncExternalStore(subscribe, () => now)) as string[];
  return (tab) => texts.includes(textAt(pageOf(tab)) ?? "");
}
