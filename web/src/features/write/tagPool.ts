import { useQuery } from "@tanstack/react-query";
import { q } from "../../api/queries";
import { useCrystal } from "../crystals/choice";

/** The tag pool of the chosen crystal (all of them with «Все кристаллы»): by the beginning of a tag (any tag, however
 * many there are) or, with nothing typed, the newest tags and then the most frequent, so a tag written a moment ago
 * is offered at once. */
export function useTagPool(query: string, enabled: boolean) {
  const crystal = useCrystal().id ?? undefined;
  const typed = useQuery({ ...q.tags(query, undefined, crystal), enabled: enabled && query.length > 0 });
  const recent = useQuery({ ...q.tags("", "recent", crystal), enabled: enabled && !query });
  const frequent = useQuery({ ...q.tags("", undefined, crystal), enabled: enabled && !query });
  if (query) return typed.data ?? [];
  const seen = new Set<string>();
  return [...(recent.data ?? []), ...(frequent.data ?? [])].filter(
    (x) => !seen.has(x.tag) && !!seen.add(x.tag),
  );
}

/** The spelling a typed tag already has in the pool: the same tag if it is there, else the first (most frequent) one
 * that differs only in case, so typing a tag never splits it in two. A tag picked from the list is taken as it is. */
export const knownSpelling = (pool: readonly { tag: string }[], tag: string) =>
  pool.find((x) => x.tag === tag)?.tag ??
  pool.find((x) => x.tag.toLocaleLowerCase() === tag.toLocaleLowerCase())?.tag;
