import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { useDebounced } from "../write/Suggest";
import "./i18n/load";

export const AUTHORS = ["mine", "agents", "keeper", "others"] as const;
export const PERIODS = ["today", "week", "month", "year"] as const;
export { listStart, periodStart } from "./period";

/** Keep the initial choices for instant local filtering. Ask only the groups the service cut short. */
export function useRecordCounts(query: Parameters<typeof q.recordCounts>[0], text: string) {
  const counts = useQuery({
    ...q.recordCounts(query),
    enabled: !!query.by,
    placeholderData: keepPreviousData,
  });
  const cut = Object.entries(counts.data ?? {})
    .filter(([, page]) => page.more)
    .map(([name]) => name)
    .join(",");
  const typed = text.trim();
  const debounced = useDebounced(typed);
  const [asked, ask] = useState("");
  // The previous counts still describe the open menu while a choice refreshes both requests.
  const search = !!(query.by && cut && typed);
  const active = search && !!asked;
  const matches = useQuery({
    ...q.recordCounts({ ...query, by: active ? cut : "", q: active ? asked : undefined }),
    enabled: active,
    placeholderData: keepPreviousData,
  });
  // A complete answer also covers any longer spelling that contains the same letters.
  const covered =
    active &&
    typed.includes(asked) &&
    !!matches.data &&
    !matches.isPlaceholderData &&
    Object.values(matches.data).every((page) => !page.more);
  useEffect(() => {
    if (!search) ask("");
    else if (!covered && typed === debounced) ask(typed);
  }, [search, typed, debounced, covered]);
  const items = (field: keyof components["schemas"]["RecordCounts"]) => {
    const base = counts.data?.[field]?.items ?? [];
    const found = active && matches.data?.[field];
    if (!found) return base;
    return [...new Map([...base, ...found.items].map((r) => [r.id, r] as const)).values()];
  };
  const requests = active ? [counts, matches] : [counts];
  return { counts, items, requests, waiting: search && !covered && typed !== asked };
}
