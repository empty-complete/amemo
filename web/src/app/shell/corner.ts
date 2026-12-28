// The place at the right of the sheet belongs to two panels, Catalyst's and that of the open record: one of them stands
// there at a time. Folded, one button in the corner brings back the one that stood last.
import type { ParsedLocation } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import { tabs } from "../tabs/store";

type Which = "talk" | "page";
/** The panel the open page has to show. name: what it opens at, for the reader. */
export type Offer = { name: string; open: () => void };
type Corner = { stands: Which | null; last: Which; offer: Offer | null };

let now: Corner = { stands: null, last: "page", offer: null };
const subs = new Set<() => void>();
const change = (next: Partial<Corner>) => {
  now = { ...now, ...next };
  for (const f of subs) f();
};

export const corner = {
  get: () => now,
  /** It has come: the other one folds. */
  stand(which: Which) {
    if (now.stands !== which) change({ stands: which, last: which });
  },
  /** It is folded, if it was not the other one that took its place. */
  leave(which: Which) {
    if (now.stands === which) change({ stands: null });
  },
  offer(offer: Offer | null) {
    if (now.offer !== offer) change({ offer });
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => {
      subs.delete(f);
    };
  },
};

export const useCorner = () => useSyncExternalStore(corner.subscribe, corner.get, corner.get);

type Place = Pick<ParsedLocation, "pathname" | "state">;
/** The page has only rewritten its own address, as the history does when no version is chosen any more. That is no
 * step to another page. */
export const rewritten = (from: Place | undefined, to: Place) =>
  from?.pathname === to.pathname && tabs.stays(from.state, to.state);
