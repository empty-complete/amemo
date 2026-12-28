// Whose records: one choice for the whole program. It stands in the column over the tree; what the column has no word
// for (a person, and until it takes several at once also these) lives here till the window of amemo closes, and the
// column shows «Все».
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { type LibraryAuthor, useLibraryAuthor } from "../../app/shell/folderTree";

const COLUMN: readonly string[] = ["mine", "agents", "keeper", "others"];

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
  // several authors in the column stand there with commas
  const now = useMemo(() => (column === "all" ? kept : column.split(",")), [column, kept]);
  const set = (next: readonly string[]) => {
    put(next);
    // several stand there with commas; what the column does not take it turns into «Все», and the list above holds
    setColumn((next.length && next.every((x) => COLUMN.includes(x)) ? next.join(",") : "all") as LibraryAuthor);
  };
  return [now, set];
}
