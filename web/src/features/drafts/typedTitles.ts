// The title a person has typed over a record and that is not in it yet: the lists, the tree and what is found name the
// record by it, as its page does (record/typed.ts). A text of 0.1.0a19 may lie over an older record: only the page can
// tell, and the lists do not.
import { useQuery } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import { q } from "../../api/queries";
import { authorOf, EDIT, keysOf, loadDraft, onTexts, refOf } from "../write/drafts";

type Named = { ref: string; label?: string | null };

/** By record, as one string: who draws a list draws it anew when a title changes, not with each letter of a text. */
const titles = (by: string) =>
  JSON.stringify(
    Object.fromEntries(
      keysOf(EDIT).flatMap((key) => {
        const { label = "", session: s } = loadDraft(key) ?? {};
        return label.trim() && s?.by === by && s.state !== "shared" ? [[refOf(key), label.trim()]] : [];
      }),
    ),
  );

/** Asked once for a whole list; the answer names one row. */
export function useTypedTitles(): <T extends Named>(row: T) => T {
  const who = useQuery(q.session()).data;
  const by = who ? authorOf(who) : null;
  const now = useSyncExternalStore(
    onTexts,
    () => (by === null ? "{}" : titles(by)),
    () => "{}",
  );
  return useMemo(() => {
    const typed = JSON.parse(now) as Record<string, string>;
    return <T extends Named>(row: T): T => {
      const label = typed[row.ref];
      return label && label !== row.label ? { ...row, label } : row;
    };
  }, [now]);
}
