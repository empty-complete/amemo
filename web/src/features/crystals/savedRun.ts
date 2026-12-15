// The migration run started on this device (localStorage), apart from MigrationFlow: the status bar reads it without
// loading the migration screen into the main chunk.
import { useSyncExternalStore } from "react";

const KEY = "amemo.migration";
export type SavedRun<P> = { id: string; picked: P };

/** The run on this device, so the section finds it again after the window was closed. */
export function readRun<P extends { source: unknown }>(): SavedRun<P> | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return v && typeof v.id === "string" && v.picked?.source ? v : null;
  } catch {
    return null;
  }
}

const subs = new Set<() => void>();
let memory: string | null = null;
export function writeRun<P>(run: SavedRun<P> | null) {
  memory = run?.id ?? null;
  try {
    if (run) localStorage.setItem(KEY, JSON.stringify(run));
    else localStorage.removeItem(KEY);
  } catch {
    // without storage the run is found again only while this window is open
  }
  for (const f of subs) f();
}

/** The migration run started on this device; null — none. */
export const useSavedRunId = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => readRun()?.id ?? memory,
    () => null,
  );
