// The people met here, for the search: asked for once, when the window opens, and kept for five minutes; letters look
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

export const NOBODY: readonly Met[] = [];

/** No answer yet (or a failed request) leaves recent names in place. */
export function usePeople(wanted: boolean): readonly Met[] | undefined {
  const own = usePeopleOn();
  const { data: list } = useQuery({
    ...people.list("", EVERYBODY),
    enabled: wanted && own,
    staleTime: (query) => (query.state.data?.met.length ? KEPT_MS : 0),
    networkMode: "always",
    retry: false,
  });
  return useMemo(() => {
    if (!wanted || !own) return NOBODY;
    if (!list) return undefined;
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
  }, [list, own, wanted]);
}
