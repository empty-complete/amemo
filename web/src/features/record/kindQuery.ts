import { api, data } from "../../api/client";

/** The kind of a record: who may change it, whether it is pinned, how it changed. */
export const kindQuery = (ref: string) => ({
  queryKey: ["kind", ref],
  queryFn: async () => data(await api.GET("/records/{ref}/kind", { params: { path: { ref } } })),
});
