import { type QueryClient, useQuery } from "@tanstack/react-query";
import { api, data } from "../../api/client";

export const consentKey = ["catalyst-consent"] as const;
export const memoryKey = ["catalyst-personal-memory"] as const;

/** What was forgotten is not shown for a moment longer: the places that quote the memory are read anew from nothing.
 * The memory itself is only read again, its page stands meanwhile: the promise is for that. */
export function refreshMemory(client: QueryClient) {
  for (const key of [["owner-chat"], ["chat-starters"], ["thought-suggestions"]]) {
    void client.resetQueries({ queryKey: key });
  }
  // a talk loses the name a forgotten answer gave it
  void client.invalidateQueries({ queryKey: ["chat-threads"] });
  void client.invalidateQueries({ queryKey: ["catalyst-policy"] });
  return client.invalidateQueries({ queryKey: memoryKey });
}

export function useProfileConsent(enabled = true) {
  return useQuery({
    queryKey: consentKey,
    queryFn: async () => data(await api.GET("/catalyst/consent")),
    enabled,
    retry: false,
  });
}
