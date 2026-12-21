// Which kind of atom `@` marks in the quick capture: chosen in Settings, «person» by default. Kept on this device
// next to the folder for new notes (the capture settings of this interface).
import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { q } from "../../api/queries";

const KEY = "amemo.capture.mention-kind";
export const DEFAULT_MENTION_KIND = "person";
const changed = "amemo:mention-kind";
let temporary: string | null = null;

function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", listener);
  };
}

export function mentionKind(): string {
  if (temporary) return temporary;
  try {
    return window.localStorage.getItem(KEY) || DEFAULT_MENTION_KIND;
  } catch {
    return DEFAULT_MENTION_KIND;
  }
}

export function setMentionKind(kind: string) {
  try {
    window.localStorage.setItem(KEY, kind);
    temporary = null;
  } catch {
    temporary = kind; // without storage the choice lives until reload
  }
  window.dispatchEvent(new Event(changed));
}

export function useMentionKind(): [string, (kind: string) => void] {
  return [useSyncExternalStore(subscribe, mentionKind), setMentionKind];
}

/** The atoms of the mention kind that match what is typed after @: names that start with it first, then by name,
 * eight at most. The list comes from the records of that kind (q.ofKind), not from a mixed suggestion list. */
export function mentionMatches<T extends { ref: string; label: string }>(
  list: readonly T[],
  typed: string,
): T[] {
  const needle = typed.toLocaleLowerCase();
  return list
    .filter((h) => h.label.toLocaleLowerCase().includes(needle))
    .sort(
      (x, y) =>
        Number(y.label.toLocaleLowerCase().startsWith(needle)) -
          Number(x.label.toLocaleLowerCase().startsWith(needle)) || x.label.localeCompare(y.label),
    )
    .slice(0, 8);
}

/** What @ offers in the record editor: the matching atoms of the mention kind, asked for that kind only. */
export async function fetchMentions(qc: QueryClient, typed: string) {
  return mentionMatches(await qc.fetchQuery(q.ofKind(mentionKind())), typed);
}
