// The rows of the page «Документы» (lit-17a): GET /documents without offset, one page at a time by its cursor, with
// the filter and the search of the page. The service answers a page with one query, so thousands of documents stay
// quick; «Без карточки» comes with the first page.
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";

export type DocumentRowData = components["schemas"]["DocumentRow"];
export type DocumentFilter = "all" | "drafts" | "not_found" | "copy" | "proposals" | "no_place";
export const FILTERS: DocumentFilter[] = ["all", "drafts", "not_found", "copy", "proposals", "no_place"];
type Rows = components["schemas"]["DocumentRows"];

export function useDocuments(owner: string | undefined, filter: DocumentFilter, q: string) {
  const query = useInfiniteQuery({
    queryKey: ["documents", owner, filter, q],
    enabled: !!owner,
    initialPageParam: "",
    queryFn: async ({ pageParam }) =>
      data(
        await api.GET("/documents", {
          params: {
            query: {
              ...(filter !== "all" ? { filter } : {}),
              ...(q ? { q } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ) as Rows,
    getNextPageParam: (last) => last.cursor ?? undefined,
    // a new filter or search keeps the rows on screen until its own rows come, no flicker of a skeleton
    placeholderData: keepPreviousData,
  });
  const pages = query.data?.pages ?? [];
  return {
    ...query,
    rows: pages.flatMap((p) => p.items),
    noCard: pages[0]?.no_card ?? 0,
  };
}
