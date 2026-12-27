import { type QueryClient, useQuery } from "@tanstack/react-query";
import { api, data } from "../../api/client";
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

/** The spelling a typed tag already has in the whole pool (knownSpelling over every tag that starts with it, most
 * frequent first), asked from the service when the field's own list has not answered yet; undefined — a new tag.
 * crystal — only that crystal's pool, as the map and records filters show it. */
export async function knownTag(qc: QueryClient, tag: string, crystal?: string, strict = false) {
  const pool = await qc
    .fetchQuery({
      queryKey: ["tags", tag, "spelling", crystal ?? null],
      queryFn: async () =>
        data(
          await api.GET("/tags", {
            params: { query: { q: tag, limit: 200, ...(crystal ? { crystal } : {}) } },
          }),
        ),
      staleTime: 30_000,
      // Capture must know about a failed lookup before it stores a batch for replay.
      retry: false,
      networkMode: "always",
    })
    .catch((error: unknown) => {
      if (strict) throw error;
      return [];
    });
  return knownSpelling(pool, tag);
}

/** At save: each typed tag in the spelling the pool has (knownTag, all asked at once), once each. The service does the same for a
 * delivered draft (amemo/drafts.py, spelling). */
export async function poolSpelling(qc: QueryClient, tags: readonly string[], strict = false) {
  const spelled = await Promise.all(
    tags.map(async (tag) => (await knownTag(qc, tag, undefined, strict)) ?? tag),
  );
  return [...new Set(spelled)];
}

/** The tags with the one equal to the typed text (case aside) first: Enter after a tag typed in full keeps it and
 * does not replace it with a longer, more frequent one. */
export function typedFirst(tags: readonly string[], typed: string): string[] {
  const same = tags.find((x) => typed && x.toLocaleLowerCase() === typed.toLocaleLowerCase());
  return same === undefined ? [...tags] : [same, ...tags.filter((x) => x !== same)];
}
