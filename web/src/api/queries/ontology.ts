import { api, data } from "../client";
import type { components } from "../schema";
import { migrationApi } from "./migrations";

export type Proposal = components["schemas"]["OntologyProposal"];
export type Preview = components["schemas"]["OntologyPreview"];

export const ontology = {
  /** A template or full copy archive through POST /bundles/inspect, unpacked there with its checks. */
  upload: migrationApi.upload,
  fullCopy: async (id: string) =>
    data(await api.POST("/bundles/export", { body: { selection: {}, crystal: id } })),
  state: async (id: string) => data(await api.GET("/crystals/{id}/ontology", { params: { path: { id } } })),
  preview: async (id: string, proposal: Proposal) =>
    data(
      await api.POST("/crystals/{id}/ontology/preview", {
        params: { path: { id } },
        body: proposal,
      }),
    ),
  apply: async (id: string, preview: string) =>
    data(
      await api.POST("/crystals/{id}/ontology/apply", {
        params: { path: { id } },
        body: { preview },
      }),
    ),
};
