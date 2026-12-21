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

/** The records of a kind come one page of 200 (the newest); a fuller page may leave older ones out. */
const KIND_PAGE = 200;

/** What @ offers in the record editor: the matching atoms of the mention kind, asked for that kind only. When the
 * kind has more records than one page, the text typed is also searched on the server (/suggest, the widest page),
 * so an older person is still found. */
export async function fetchMentions(qc: QueryClient, typed: string) {
  const kind = mentionKind();
  const list = await qc.fetchQuery(q.ofKind(kind));
  if (!typed.trim() || list.length < KIND_PAGE) return mentionMatches(list, typed);
  const found = (await qc.fetchQuery(q.pick("atom", typed, 50)).catch(() => ({ items: [] }))).items ?? [];
  const seen = new Set(list.map((h) => h.ref));
  const more = found
    .filter((h) => h.kind === kind && !seen.has(h.ref))
    .map((h) => ({ ref: h.ref, label: h.label ?? h.ref }));
  // a server hit may match by an alias, not by its name: it still comes after the name matches
  const named = mentionMatches([...list, ...more], typed);
  const shown = new Set(named.map((h) => h.ref));
  return [...named, ...more.filter((h) => !shown.has(h.ref))].slice(0, 8);
}
