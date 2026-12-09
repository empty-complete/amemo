// Провайдеры агентов Хранителя: GET /chat/providers и GET /chat/providers/{provider}/models
// (amemo/agents/providers.py). Модели берутся у подключённого провайдера; своего списка моделей здесь нет.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";

export type Provider = components["schemas"]["AgentProvider"];
export type ProviderModels = components["schemas"]["ProviderModels"];
export const PROVIDERS_KEY = ["chat-providers"] as const;
const modelsKey = (provider: string) => ["chat-models", provider] as const;

/** Провайдер готов отдать модели: установлен и вход выполнен (или задан ключ). */
export const ready = (p: Provider | undefined) =>
  !!p &&
  p.installed &&
  (p.account.state === "signed_in" || p.account.state === "api_key" || p.account.state === "unknown");

export function useProviders(enabled: boolean) {
  return useQuery({
    queryKey: PROVIDERS_KEY,
    enabled,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => data(await api.GET("/chat/providers")),
  });
}

export function useModels(provider: Provider | undefined) {
  return useQuery({
    queryKey: modelsKey(provider?.id ?? ""),
    enabled: ready(provider),
    staleTime: 600_000,
    retry: false,
    queryFn: async () =>
      data(
        await api.GET("/chat/providers/{provider}/models", {
          params: { path: { provider: provider?.id ?? "" } },
        }),
      ),
  });
}

/** «Обновить»: служба перечитывает провайдера мимо своего кэша. */
export function useRefresh() {
  const qc = useQueryClient();
  return {
    models: async (provider: string) =>
      qc.setQueryData(
        modelsKey(provider),
        data(
          await api.GET("/chat/providers/{provider}/models", {
            params: { path: { provider }, query: { refresh: true } },
          }),
        ),
      ),
    providers: async () =>
      qc.setQueryData(
        PROVIDERS_KEY,
        data(await api.GET("/chat/providers", { params: { query: { refresh: true } } })),
      ),
  };
}

export const providerOf = (providers: Provider[] | undefined, client: string) =>
  providers?.find((p) => p.client === client);
