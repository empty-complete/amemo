// A question that ran into the limit of its account waits here: he answers it by himself when the limit is back, or
// when another account or model is taken (Watch.tsx).
import { useSyncExternalStore } from "react";
import type { Chip } from "../chat/files";
import { LIMIT_WARNING, type ProviderUsage } from "../statusbar/limits";

export type Limit = {
  /** When it is back. */
  until: string;
  /** Only one model has used its share up: another model of the same account answers. */
  model: boolean;
};

/** The limit that stopped a question of this client. null: nobody knows when it ends, so nothing waits for it. */
export function limitOf(
  rows: readonly ProviderUsage[] | undefined,
  client: string,
  now = Date.now(),
): Limit | null {
  const windows = rows?.find((row) => row.client === client)?.windows ?? [];
  const ends = (at: string | null) => (at ? Date.parse(at) : 0);
  const near = windows
    .filter((w) => w.percent >= LIMIT_WARNING && ends(w.resets_at) > now)
    .sort((a, b) => b.percent - a.percent);
  const full = near.filter((w) => w.percent >= 100);
  // read a moment before the end: the fullest one is it
  const spent = full.length ? full : near.slice(0, 1);
  const last = spent.reduce((at, w) => Math.max(at, ends(w.resets_at)), 0);
  return last ? { until: new Date(last).toISOString(), model: spent.every((w) => w.kind === "model") } : null;
}

export type Wait = Limit & {
  owner: string;
  id: string;
  thread: string;
  text: string;
  files: readonly Chip[];
  /** The account the question went to: «Claude». */
  name: string;
  /** Client, model and account at that time: another one answers at once. */
  who: string;
};

const TAKEN = "amemo.talk.taken-back";
const taken = new Set<string>();
try {
  for (const id of JSON.parse(sessionStorage.getItem(TAKEN) ?? "[]")) taken.add(String(id));
} catch {
  // without storage it is remembered until a reload
}
export const isTaken = (id: string) => taken.has(id);

let wait: Wait | undefined;
const subs = new Set<() => void>();
export function setWait(next: Wait | undefined) {
  if (wait === next) return;
  wait = next;
  for (const fn of subs) fn();
}

/** The quiet square: the question is not asked again by itself. */
export function takeWaitBack(id: string) {
  taken.add(id);
  try {
    sessionStorage.setItem(TAKEN, JSON.stringify([...taken].slice(-20)));
  } catch {
    // see above
  }
  setWait(undefined);
}

export const useWait = (owner: string) =>
  useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
    () => (wait?.owner === owner ? wait : undefined),
  );
