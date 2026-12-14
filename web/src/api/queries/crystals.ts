// Changes of crystals (spec 2026-12-13-amemo-crystals-design, «API»): create, rename, move records, merge. Reading is
// q.crystals(); after a change, refreshCrystals() re-reads everything a crystal can change.
import type { QueryClient } from "@tanstack/react-query";
import { api, data } from "../client";

export const crystalApi = {
  create: async (name: string) => data(await api.POST("/crystals", { body: { name } })),
  rename: async (id: string, name: string) =>
    data(await api.PATCH("/crystals/{id}", { params: { path: { id } }, body: { name } })),
  /** Records into this crystal, one transaction; the answer says which ones actually moved. */
  move: async (id: string, refs: string[]) =>
    data(await api.POST("/crystals/{id}/atoms", { params: { path: { id } }, body: { refs } })),
  merge: async (id: string, into: string) =>
    data(await api.POST("/crystals/{id}/merge", { params: { path: { id } }, body: { into } })),
};

/** Lists, counts, labels and the map show crystals: read them again after a change. */
export function refreshCrystals(qc: QueryClient) {
  for (const key of [
    "crystals",
    "records",
    "record",
    "search",
    "graph",
    "thought-suggestions",
    "base",
    "changes",
  ])
    void qc.invalidateQueries({ queryKey: [key] });
}
