// The people met here, for the search: asked for once, at the first letter, and kept for five minutes; letters look
// through them on the page. Only the person of their own app has them.
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { nameOf, people } from "../people/api";
import { usePeopleOn } from "../people/store";

/** As many as the service gives in one answer. */
const EVERYBODY = 10_000;
const KEPT_MS = 5 * 60_000;

export interface Met {
  who: string;
  /** The name on the Pass Card, and the own label of the person for them where it is another word. */
  name: string;
  label?: string;
  /** As the rest of the program calls them. */
  shown: string;
  /** What the filter by author takes. */
  writers: readonly string[];
}

const NOBODY: readonly Met[] = [];

export function usePeople(wanted: boolean): { met: readonly Met[]; waiting: boolean } {
  const own = usePeopleOn();
  const { data: list, isLoading: waiting } = useQuery({
    ...people.list("", EVERYBODY),
    enabled: wanted && own,
    staleTime: KEPT_MS,
    networkMode: "always",
    retry: false,
  });
  const met = useMemo(() => {
    if (!list || !own) return NOBODY;
    const order = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
    return list.met
      .map((p): Met => {
        const name = nameOf({ ...p, label: null });
        const label = p.label && p.label !== name ? p.label : undefined;
        return {
          who: p.who,
          name: name || (p.label ?? ""),
          label: name ? label : undefined,
          shown: nameOf(p),
          writers: p.writers ?? [],
        };
      })
      .filter((p) => p.name)
      .sort((a, b) => order.compare(a.shown, b.shown));
  }, [list, own]);
  return { met, waiting };
}
