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
  /** The default names of the own crystals follow the language of the screen; a changed name stays. */
  defaults: async (lang: "ru" | "en") =>
    data(await api.POST("/crystals/defaults", { body: { lang } })).renamed,
};

export type ProjectDecision = "trust" | "decline" | "withdraw";

/** Trust of a repository's binding: only the person signed in to the app decides (the service checks the session). */
export const projectApi = {
  decide: async (body: { root: string; crystal: string; decision: ProjectDecision }) =>
    data(await api.POST("/projects/decide", { body })),
  /** Bind a folder of this computer to a crystal (.amemo.toml at the git root, trusted at once). */
  bind: async (body: { path: string; crystal: string; force?: boolean }) =>
    data(await api.POST("/projects/bind", { body })),
  /** Drop the trust and remove the file of this crystal. */
  unbind: async (body: { root: string; crystal: string }) =>
    data(await api.POST("/projects/unbind", { body })),
};

/** Lists, counts, labels and the map show crystals: read them again after a change. */
export function refreshCrystals(qc: QueryClient) {
  for (const key of [
    "crystals",
    // «Запрос увидят: …» names the crystals kept in brief: a crystal made brief or full changes it (far-7)
    "far-names",
    "records",
    "record",
    // a published record leaves its own folder, one brought home lies in it again: the tree and a line of the history
    "folders",
    "history",
    "search",
    "graph",
    "thought-suggestions",
    "base",
    "changes",
    "tags",
  ])
    void qc.invalidateQueries({ queryKey: [key] });
}
