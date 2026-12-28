import { queryOptions } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";
import type { narrow } from "../find/chips";

type Status = components["schemas"]["Status"];
/** Records that are put away are not looked for, as in the search window. */
const IN_USE: readonly Status[] = ["draft", "needs_review", "auto_verified", "verified"];

export interface Ask {
  q: string;
  limit: number;
  /** Of an older address; none — the records in use. */
  status: readonly string[];
  by: ReturnType<typeof narrow>;
}

/** The page of results: GET /search. */
export const results = (ask: Ask) =>
  queryOptions({
    queryKey: ["search", "page", ask] as const,
    queryFn: async ({ signal }) => {
      const status = (ask.status.length ? ask.status : IN_USE) as Status[];
      const query = { q: ask.q, limit: ask.limit, status, ...ask.by };
      return data(await api.GET("/search", { params: { query }, signal }));
    },
  });
