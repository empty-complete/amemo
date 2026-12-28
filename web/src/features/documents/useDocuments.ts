// The rows of the page «Документы» (lit-17a): GET /documents without offset, one page at a time by its cursor, with
// the filter and the search of the page. The service answers a page with one query, so thousands of documents stay
// quick; «Без карточки» comes with the first page.
import { keepPreviousData, type QueryClient, useInfiniteQuery } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";

export type DocumentRowData = components["schemas"]["DocumentRow"];
export type DocumentFilter = "all" | "drafts" | "not_found" | "copy" | "proposals" | "no_place";
export const FILTERS: DocumentFilter[] = ["all", "drafts", "not_found", "copy", "proposals", "no_place"];
type Rows = components["schemas"]["DocumentRows"];
/** The most rows «Все» of the selection bar chooses: «Верно», «Убрать» and «В сети» take 500 cards at a time. */
export const CHOICE = 500;

const page = async (filter: DocumentFilter, q: string, cursor: string, limit?: number) =>
  data(
    await api.GET("/documents", {
      params: {
        query: {
          ...(filter !== "all" ? { filter } : {}),
          ...(q ? { q } : {}),
          ...(cursor ? { cursor } : {}),
          ...(limit ? { limit } : {}),
        },
      },
    }),
  ) as Rows;

/** The rows of a filter and a search from the first one, also those not shown yet, at most CHOICE; cut — there are
 * more of them. */
export async function allRows(filter: DocumentFilter, q: string) {
  const rows: DocumentRowData[] = [];
  let cursor = "";
  do {
    const next = await page(filter, q, cursor, 100);
    rows.push(...next.items);
    cursor = next.cursor ?? "";
  } while (cursor && rows.length < CHOICE);
  return { rows: rows.slice(0, CHOICE), cut: !!cursor || rows.length > CHOICE };
}

/** The rows after a document was added. A first answer still on its way was asked before that: marking the list as old
 * does not ask again while it has no rows, so the one on its way is given up first. */
export async function askRowsAgain(client: QueryClient) {
  await client.cancelQueries({ queryKey: ["documents"] });
  await client.invalidateQueries({ queryKey: ["documents"] });
}

export function useDocuments(owner: string | undefined, filter: DocumentFilter, q: string) {
  const query = useInfiniteQuery({
    queryKey: ["documents", owner, filter, q],
    enabled: !!owner,
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }) => {
      const first = await page(filter, q, pageParam);
      let got = first;
      // «Не найдены» looks at the place of each file: a step may find nothing and only say where to go on from
      while (!got.items.length && got.cursor && !signal.aborted) got = await page(filter, q, got.cursor);
      return { ...got, no_card: first.no_card };
    },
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
