// What the service says of a document beyond its record (GET /documents/{id}): the pages and the size of its files, the
// records that quote it, its place in Zotero; and the types of a bibliography. The addresses are the person's own: on a
// page of a server and in a shared service nothing is asked.
import { useQuery } from "@tanstack/react-query";
import { api, data } from "../../../api/client";
import type { components } from "../../../api/schema";
import type { CardType } from "./bib";

export type DocumentCard = components["schemas"]["DocumentCard"];

export const cardId = (ref: string) => ref.replace(/^(atm|ent):/, "");
export const cardKey = (id: string) => ["document-card", id] as const;

export function useDocument(ref: string, on: boolean) {
  const id = cardId(ref);
  return useQuery({
    queryKey: cardKey(id),
    enabled: on,
    queryFn: async () =>
      data(await api.GET("/documents/{id}", { params: { path: { id } } })) as DocumentCard,
  });
}

export function useTypes(on: boolean) {
  return useQuery({
    queryKey: ["document-types"],
    staleTime: Number.POSITIVE_INFINITY,
    enabled: on,
    queryFn: async () => data(await api.GET("/documents/types")).items as CardType[],
  });
}
