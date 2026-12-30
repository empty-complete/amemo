// Where a [[title]] of the text goes: a record named by its links, one it is about, one of that name in the base (as in
// Obsidian), else the search.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { namedLinks, wikiRef, wikiTitles } from "../../ui/textMarks";
import { recordPath } from "../records/RecordLinks";
import type { WikiTarget } from "./Body";
import { wikiTarget } from "./ref";

type S = components["schemas"];

const EMPTY: Record<string, string> = {};

/** Titles of the [[links]] in lower case → ref. One query for a text (the service suggests by each title), without
 * useQueries: it is heavy for the main chunk. */
function useWikiRefs(body: string): Record<string, string> {
  const qc = useQueryClient();
  const labels = useMemo(() => [...new Set(namedLinks(body))], [body]);
  const found = useQuery({
    queryKey: ["wiki-refs", labels],
    enabled: labels.length > 0,
    staleTime: 15_000,
    queryFn: async () => {
      const out: Record<string, string> = {};
      for (const l of labels)
        for (const name of wikiTitles(l)) {
          const key = name.toLowerCase();
          const items = (await qc.fetchQuery(q.pick("atom", name)).catch(() => ({ items: [] }))).items ?? [];
          const hit = items.find((h) => (h.label ?? "").trim().toLowerCase() === key);
          if (!hit) continue;
          out[key] = hit.ref;
          break;
        }
      return out;
    },
  });
  return found.data ?? EMPTY;
}

export function useWikiTarget(
  body: string,
  links: readonly S["LinkView"][] | undefined,
  about: S["RecordView"]["about"],
) {
  const wiki = useWikiRefs(body);
  return useCallback(
    (to: string): WikiTarget => {
      for (const title of wikiRef(to) ? [] : wikiTitles(to)) {
        const key = title.toLowerCase();
        const hit =
          links?.find((x) => x.other.label.trim().toLowerCase() === key)?.other.ref ??
          about?.find((a) => a.label.trim().toLowerCase() === key)?.ref ??
          wiki[key];
        if (hit) return recordPath(hit);
      }
      return wikiTarget(to);
    },
    [links, about, wiki],
  );
}
