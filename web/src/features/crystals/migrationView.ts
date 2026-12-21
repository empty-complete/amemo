import { useSyncExternalStore } from "react";
import { readRun } from "./savedRun";

// whether the section shows the migration instead of the list (the import and export block steps aside)
const subs = new Set<() => void>();
let open = readRun() !== null;
export const migrationView = {
  set(next: boolean) {
    open = next;
    for (const f of subs) f();
  },
};
export const useMigrationOpen = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => open,
    () => false,
  );
