import { type QueryClient, useQuery } from "@tanstack/react-query";
import { api, data } from "../../api/client";

export const consentKey = ["catalyst-consent"] as const;
export const memoryKey = ["catalyst-personal-memory"] as const;

export function refreshMemory(client: QueryClient) {
  for (const key of [memoryKey, ["owner-chat"], ["chat-starters"], ["thought-suggestions"]]) {
    void client.resetQueries({ queryKey: key });
  }
  // a talk loses the name a forgotten answer gave it
  void client.invalidateQueries({ queryKey: ["chat-threads"] });
  void client.invalidateQueries({ queryKey: ["catalyst-policy"] });
}

export function useProfileConsent(enabled = true) {
  return useQuery({
    queryKey: consentKey,
    queryFn: async () => data(await api.GET("/catalyst/consent")),
    enabled,
    retry: false,
  });
}
