// Whose records: one choice for the whole program. It stands in the column over the tree; what the column has no word
// for (a person, a program) lives here till the window of amemo closes, and the column shows «Все».
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { authorOf, useLibraryAuthor, writersOf } from "../../app/shell/folderTree";
import { inColumn } from "./chips";

let more: readonly string[] = [];
const subs = new Set<() => void>();
const put = (next: readonly string[]) => {
  more = next;
  for (const f of subs) f();
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

/** Values the filter by author takes: mine, agents, keeper, others, person:…; none — everybody. */
export function useAuthors(): [readonly string[], (next: readonly string[]) => void] {
  const [column, setColumn] = useLibraryAuthor();
  const kept = useSyncExternalStore(subscribe, () => more);
  useEffect(() => {
    // the column has the choice: what stood here does not come back after it
    if (column !== "all" && kept.length) put([]);
  }, [column, kept]);
  const now = useMemo(() => (column === "all" ? kept : writersOf(column)), [column, kept]);
  const set = (next: readonly string[]) => {
    put(next);
    // the list above holds what the column does not take
    setColumn(inColumn(next) ? authorOf(writersOf(next.join())) : "all");
  };
  return [now, set];
}
