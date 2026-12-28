import { queryOptions } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import { LIVE } from "../../api/queries";
import type { components } from "../../api/schema";
import type { narrow } from "../find/chips";

type Status = components["schemas"]["Status"];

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
      const status = (ask.status.length ? ask.status : LIVE) as Status[];
      const query = { q: ask.q, limit: ask.limit, status, ...ask.by };
      return data(await api.GET("/search", { params: { query }, signal }));
    },
  });
