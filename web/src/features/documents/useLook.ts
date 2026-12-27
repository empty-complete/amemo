import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../api/auth";
import { contentUrl } from "../../api/queries";

/** Asks for the bytes of a version that is not found (6.5): the service first looks for the file nearby and reads anew
 * one that was changed at its place, so what the page says about the file is said after the answer. The object is read
 * again before that: its versions and states are already the present ones. Two places on one page ask once. `partly`: a
 * limit stopped that search (the header, for HEAD has no body). */
export function useLook(id: string, n: number, ask: boolean) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ["object", id, "look", n],
    enabled: ask,
    queryFn: async () => {
      const { ok, headers } = await apiFetch(contentUrl(id, n), { method: "HEAD" });
      await client.invalidateQueries({ queryKey: ["object", id], exact: true });
      return { here: ok, partly: headers.has("X-Amemo-Cut") };
    },
  });
}
