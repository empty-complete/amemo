// «Кратко» (net-9): every call is a person's click; nothing here runs in the background.
import { api, data } from "../../../api/client";

const crystal = (id: string) => ({ params: { path: { id } } });

export const farApi = {
  records: async (
    id: string,
    topic: { tag?: string | null; folder?: string | null },
    cursor?: string | null,
  ) =>
    data(
      await api.GET("/crystals/{id}/far/records", {
        params: {
          path: { id },
          query: {
            ...(topic.folder ? { folder: topic.folder } : { tag: topic.tag ?? undefined }),
            ...(cursor ? { cursor } : {}),
          },
        },
      }),
    ),
  record: async (id: string, wire: string, kept = false) =>
    data(
      await api.GET("/crystals/{id}/far/records/{wire}", {
        params: { path: { id, wire }, query: kept ? { kept: "1" } : {} },
      }),
    ),
  recent: async (id: string) => data(await api.GET("/crystals/{id}/far/recent", crystal(id))),
  own: async (id: string, wire: string, sure: boolean) =>
    data(
      await api.POST("/crystals/{id}/far/records/{wire}/own", {
        params: { path: { id, wire } },
        body: { sure },
      }),
    ),
  names: async () => data(await api.GET("/search/far")),
  search: async (q: string, crystals: string[]) =>
    data(await api.POST("/search/far", { body: { q, crystals } })),
};
