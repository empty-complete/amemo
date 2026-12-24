// Names of kinds: from the crystal of a record, or for a list over several crystals the kinds of all of them
// joined, one row for the same code and name. A crystal's own kinds (Research, Project, own, cloud) are not in
// the main crystal's vocabulary.
import { useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";

export type KindEntry = components["schemas"]["VocabEntry"];

/** Join vocabularies: the first row of each code and name stays; the same code with another name is a row too. */
export function joinKinds(lists: (KindEntry[] | undefined)[]): KindEntry[] {
  const seen = new Set<string>();
  const out: KindEntry[] = [];
  for (const list of lists)
    for (const entry of list ?? []) {
      const key = `${entry.code}\u0000${entry.label?.ru ?? ""}\u0000${entry.label?.en ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
    }
  return out;
}

/** The kinds of one crystal when it is known, else of every crystal joined. Same shape as useQuery's answer. */
export function useKindVocab(crystal?: string | null, enabled = true) {
  const one = useQuery({ ...q.vocab("kind", crystal), enabled: enabled && !!crystal });
  const list = useQuery({ ...q.crystals(), enabled: enabled && !crystal });
  const ids = crystal ? [] : (list.data?.crystals ?? []).map((c) => c.id);
  const all = useQueries({
    queries: [
      // the main crystal first: its names win for a code with the same name everywhere
      { ...q.vocab("kind"), enabled: enabled && !crystal },
      ...ids.map((id) => ({ ...q.vocab("kind", id), enabled })),
    ],
  });
  const answers = all.map((a) => a.data);
  const stamp = all.map((a) => a.dataUpdatedAt).join();
  const pending = !crystal && (list.isPending || all[0]?.isPending);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new answer changes the stamp
  const joined = useMemo(() => joinKinds(answers), [stamp]);
  if (crystal) return one;
  return {
    data: pending ? undefined : joined,
    isPending: !!pending,
    isSuccess: !pending && !!all[0]?.isSuccess,
    isError: !!all[0]?.isError,
  };
}
